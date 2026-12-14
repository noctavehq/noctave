// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../common/IERC20.sol";
import {MarkOracle} from "../common/MarkOracle.sol";
import {NyseCalendar} from "../common/NyseCalendar.sol";

/// Recall Relay (idea 1): per-loan stock lending where a recall opens a reverse rate auction among
/// standby lenders instead of forcing the short closed.
///  - recall -> auction until the close of the next full NYSE session
///  - bids must be <= capRate = max(rate * 1.5, rate + 300 bps); lowest wins
///  - winner's shares go atomically to the recalling lender; loan moves to the winner; the short stays open
///  - no valid bid -> buy-in window of 2 more sessions; then collateral pays the lender 1.05x mark
/// MVP note: the buy-in pays USDG worth 1.05x mark instead of buying shares on the open.
contract RecallRelay {
    uint256 constant BPS = 10_000;
    uint256 public constant YEAR = 365 days;
    uint256 public constant INIT_COLLATERAL_BPS = 15_000;   // 150 %
    uint256 public constant MAINT_COLLATERAL_BPS = 12_000;  // 120 %
    uint256 public constant BUYIN_BPS = 10_500;             // 105 %
    uint256 public constant EARLY_RECALL_FEE_BPS = 20;      // 0.2 % within 7 days, paid to the borrower
    uint256 public constant EARLY_WINDOW = 7 days;
    uint256 public constant MARK_MAX_AGE = 4 days;          // weekend-safe; the mark reporter updates off-hours too

    IERC20 public immutable stock;
    IERC20 public immutable usdg;
    MarkOracle public immutable mark;
    NyseCalendar public immutable calendar;

    struct Offer { address lender; uint256 qty; uint256 rateBps; bool active; }
    struct Standby { address owner; uint256 qty; uint256 locked; uint256 minRateBps; }
    enum State { None, Active, Auction, BuyIn, Closed }
    struct Loan {
        address lender; address borrower; uint256 qty; uint256 rateBps;
        uint256 collateral; uint64 start; uint64 lastAccrual; uint256 owed; // interest owed to current lender (USDG)
        State state; address recaller; uint64 auctionEnd; uint64 buyInDeadline;
        uint256 bestStandby; uint256 bestRate; bool hasBid;
    }
    Offer[] public offers;
    Standby[] public standbys;
    Loan[] public loans;

    event OfferPosted(uint256 indexed id, address lender, uint256 qty, uint256 rateBps);
    event Borrowed(uint256 indexed loanId, uint256 offerId, address borrower, uint256 qty, uint256 collateral);
    event StandbyPosted(uint256 indexed id, address owner, uint256 qty, uint256 minRateBps);
    event Recalled(uint256 indexed loanId, address lender, uint64 auctionEnd, uint256 capRate, uint256 fee);
    event Bid(uint256 indexed loanId, uint256 standbyId, uint256 rateBps);
    event Relayed(uint256 indexed loanId, address oldLender, address newLender, uint256 newRateBps);
    event BuyInOpened(uint256 indexed loanId, uint64 deadline);
    event Repaid(uint256 indexed loanId, uint256 interest);
    event BoughtIn(uint256 indexed loanId, uint256 paidToLender, uint256 toBorrower, bool maintenance);

    constructor(IERC20 s, IERC20 u, MarkOracle m, NyseCalendar c) { stock = s; usdg = u; mark = m; calendar = c; }

    // ---------- lenders ----------
    function postOffer(uint256 qty, uint256 rateBps) external returns (uint256 id) {
        require(qty > 0, "qty");
        require(stock.transferFrom(msg.sender, address(this), qty), "deposit");
        offers.push(Offer(msg.sender, qty, rateBps, true));
        id = offers.length - 1;
        emit OfferPosted(id, msg.sender, qty, rateBps);
    }

    function cancelOffer(uint256 id) external {
        Offer storage o = offers[id];
        require(o.lender == msg.sender && o.active, "offer");
        o.active = false;
        require(stock.transfer(msg.sender, o.qty), "return");
    }

    function postStandby(uint256 qty, uint256 minRateBps) external returns (uint256 id) {
        require(qty > 0, "qty");
        require(stock.transferFrom(msg.sender, address(this), qty), "deposit");
        standbys.push(Standby(msg.sender, qty, 0, minRateBps));
        id = standbys.length - 1;
        emit StandbyPosted(id, msg.sender, qty, minRateBps);
    }

    function withdrawStandby(uint256 id, uint256 qty) external {
        Standby storage s = standbys[id];
        require(s.owner == msg.sender, "owner");
        require(qty <= s.qty - s.locked, "locked by a live bid");
        s.qty -= qty;
        require(stock.transfer(msg.sender, qty), "return");
    }

    // ---------- borrowers ----------
    function borrow(uint256 offerId, uint256 collateral) external returns (uint256 loanId) {
        Offer storage o = offers[offerId];
        require(o.active, "offer closed");
        uint256 m = mark.price(address(stock), MARK_MAX_AGE);
        require(collateral * BPS >= o.qty * m / 1e18 * INIT_COLLATERAL_BPS, "collateral < 150%");
        o.active = false;
        require(usdg.transferFrom(msg.sender, address(this), collateral), "collateral");
        require(stock.transfer(msg.sender, o.qty), "lend");
        loans.push(Loan(o.lender, msg.sender, o.qty, o.rateBps, collateral, uint64(block.timestamp), uint64(block.timestamp), 0,
                        State.Active, address(0), 0, 0, 0, 0, false));
        loanId = loans.length - 1;
        emit Borrowed(loanId, offerId, msg.sender, o.qty, collateral);
    }

    function addCollateral(uint256 loanId, uint256 amt) external {
        Loan storage l = loans[loanId];
        require(l.state == State.Active || l.state == State.Auction || l.state == State.BuyIn, "closed");
        require(usdg.transferFrom(msg.sender, address(this), amt), "collateral");
        l.collateral += amt;
    }

    /// Interest accrues on the current mark value at the loan's rate, owed to the current lender.
    function _accrue(Loan storage l) internal {
        uint256 dt = block.timestamp - l.lastAccrual;
        if (dt == 0) return;
        uint256 m = mark.price(address(stock), MARK_MAX_AGE);
        l.owed += l.qty * m / 1e18 * l.rateBps * dt / (BPS * YEAR);
        l.lastAccrual = uint64(block.timestamp);
    }

    /// Pay owed interest out of collateral to the current lender.
    function _payInterest(Loan storage l) internal returns (uint256 paid) {
        paid = l.owed > l.collateral ? l.collateral : l.owed;
        l.collateral -= paid; l.owed = 0;
        if (paid > 0) require(usdg.transfer(l.lender, paid), "interest");
    }

    function repay(uint256 loanId) external {
        Loan storage l = loans[loanId];
        require(l.borrower == msg.sender, "borrower");
        require(l.state == State.Active || l.state == State.Auction || l.state == State.BuyIn, "closed");
        _accrue(l);
        if (l.state == State.Auction && l.hasBid) standbys[l.bestStandby].locked -= l.qty;
        require(stock.transferFrom(msg.sender, l.lender, l.qty), "return shares");
        uint256 interest = _payInterest(l);
        uint256 back = l.collateral; l.collateral = 0; l.state = State.Closed;
        require(usdg.transfer(l.borrower, back), "collateral back");
        emit Repaid(loanId, interest);
    }

    // ---------- recall and auction ----------
    function capRate(uint256 rateBps) public pure returns (uint256) {
        uint256 a = rateBps * 15_000 / BPS; uint256 b = rateBps + 300;
        return a > b ? a : b;
    }

    function recall(uint256 loanId) external {
        Loan storage l = loans[loanId];
        require(l.lender == msg.sender, "lender");
        require(l.state == State.Active, "not active");
        uint256 fee;
        if (block.timestamp < l.start + EARLY_WINDOW) {
            fee = l.qty * mark.price(address(stock), MARK_MAX_AGE) / 1e18 * EARLY_RECALL_FEE_BPS / BPS;
            require(usdg.transferFrom(msg.sender, l.borrower, fee), "early recall fee");
        }
        uint256 s = calendar.nextSession(block.timestamp);
        (, uint64 close) = calendar.session(s);
        l.state = State.Auction; l.recaller = msg.sender; l.auctionEnd = close;
        l.hasBid = false; l.bestRate = 0;
        emit Recalled(loanId, msg.sender, close, capRate(l.rateBps), fee);
    }

    function bid(uint256 loanId, uint256 standbyId, uint256 rateBps) external {
        Loan storage l = loans[loanId];
        require(l.state == State.Auction && block.timestamp < l.auctionEnd, "no auction");
        Standby storage s = standbys[standbyId];
        require(s.owner == msg.sender, "standby owner");
        require(msg.sender != l.recaller, "recaller cannot bid");
        require(rateBps <= capRate(l.rateBps), "above cap");
        require(rateBps >= s.minRateBps, "below standby minimum");
        require(!l.hasBid || rateBps < l.bestRate, "not better");
        require(s.qty - s.locked >= l.qty, "standby too small");
        if (l.hasBid) standbys[l.bestStandby].locked -= l.qty;
        s.locked += l.qty;
        l.bestStandby = standbyId; l.bestRate = rateBps; l.hasBid = true;
        emit Bid(loanId, standbyId, rateBps);
    }

    function finalizeAuction(uint256 loanId) external {
        Loan storage l = loans[loanId];
        require(l.state == State.Auction && block.timestamp >= l.auctionEnd, "auction running");
        _accrue(l);
        _payInterest(l); // the recalling lender is paid up to now
        if (l.hasBid) {
            Standby storage s = standbys[l.bestStandby];
            s.locked -= l.qty; s.qty -= l.qty;
            address old = l.lender;
            require(stock.transfer(old, l.qty), "return shares to recaller");
            l.lender = s.owner; l.rateBps = l.bestRate; l.state = State.Active;
            l.start = uint64(block.timestamp); l.recaller = address(0); l.hasBid = false;
            emit Relayed(loanId, old, s.owner, l.bestRate);
        } else {
            uint256 s2 = calendar.nextSession(l.auctionEnd);
            (, uint64 close) = calendar.session(s2 + 1); // two full sessions after the auction
            l.state = State.BuyIn; l.buyInDeadline = close;
            emit BuyInOpened(loanId, close);
        }
    }

    /// After the buy-in deadline, or any time collateral falls under 120 % of mark + owed interest.
    function buyIn(uint256 loanId) external {
        Loan storage l = loans[loanId];
        require(l.state == State.Active || l.state == State.Auction || l.state == State.BuyIn, "closed");
        _accrue(l);
        uint256 value = l.qty * mark.price(address(stock), MARK_MAX_AGE) / 1e18;
        bool maint = l.collateral < value * MAINT_COLLATERAL_BPS / BPS + l.owed;
        require((l.state == State.BuyIn && block.timestamp >= l.buyInDeadline) || maint, "not due");
        if (l.state == State.Auction && l.hasBid) standbys[l.bestStandby].locked -= l.qty;
        _payInterest(l);
        uint256 due = value * BUYIN_BPS / BPS;
        uint256 pay = due > l.collateral ? l.collateral : due;
        uint256 rest = l.collateral - pay;
        l.collateral = 0; l.state = State.Closed;
        require(usdg.transfer(l.lender, pay), "pay lender");
        if (rest > 0) require(usdg.transfer(l.borrower, rest), "rest");
        emit BoughtIn(loanId, pay, rest, maint);
    }

    function loanCount() external view returns (uint256) { return loans.length; }
    function standbyCount() external view returns (uint256) { return standbys.length; }
}
