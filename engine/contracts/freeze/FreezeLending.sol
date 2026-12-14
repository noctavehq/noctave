// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../common/IERC20.sol";
import {MarkOracle} from "../common/MarkOracle.sol";
import {NyseCalendar} from "../common/NyseCalendar.sol";

/// Robinhood Chain side of the frozen liquidation (idea 2): a single sNVDA / USDG lending market.
///  - HF < 1 while NYSE is open: ordinary liquidation (repay debt, take collateral + 5 %).
///  - HF < 1 while NYSE is closed: FROZEN. Collateral is locked, no new debt, and the relayer is asked
///    to open a short perp hedge on Elysium. Its entry price fixes the frozen value V = qty * entry.
///  - At the next open + 15 min: Dutch auction of the collateral that never goes below
///    perp mark - 1 % (hedged) or - 5 % (no hedge). The hedge P&L is netted in, so the lender's
///    recovery is about V no matter what the opening gap was.
///  - The borrower can repay at any time while frozen; the hedge is then closed.
/// MVP trust: the relayer carrying hedge results between chains is permissioned. Watchers can check
/// each entry against FreezeVault.hedgeOf on Elysium.
contract FreezeLending {
    uint256 constant BPS = 10_000;
    uint256 public constant MAX_LTV_BPS = 7_000;
    uint256 public constant LIQ_THRESHOLD_BPS = 8_000;
    uint256 public constant PENALTY_BPS = 500;
    uint256 public constant FREEZE_FEE_BPS = 10;           // 0.1 % of V
    uint256 public constant FLOOR_HEDGED_BPS = 100;        // mark - 1 %
    uint256 public constant FLOOR_UNHEDGED_BPS = 500;      // mark - 5 %
    uint256 public constant AUCTION_DELAY = 15 minutes;
    uint256 public constant AUCTION_DECAY = 30 minutes;
    uint256 public constant AUCTION_START_PREMIUM_BPS = 200;
    uint256 public constant MARK_MAX_AGE = 10 minutes;

    IERC20 public immutable stock;
    IERC20 public immutable usdg;
    MarkOracle public immutable mark;
    NyseCalendar public immutable calendar;
    address public owner;
    mapping(address => bool) public relayer;

    enum S { None, Open, Frozen, Auction, AwaitHedge, Closed }
    struct Pos {
        address owner; uint256 qty; uint256 debt; S state;
        uint256 frozenValue; bool hedged; uint64 auctionStart; uint256 floor; uint256 startPx;
        uint256 proceeds; uint256 lenderTake;
    }
    Pos[] public positions;
    uint256 public badDebt;

    event Opened(uint256 indexed id, address owner);
    event Liquidated(uint256 indexed id, address liquidator, uint256 repaid, uint256 seized);
    event FreezeRequested(uint256 indexed id, uint256 qty, uint256 mark);
    event FreezeConfirmed(uint256 indexed id, uint256 entry, uint256 frozenValue);
    event Thawed(uint256 indexed id);
    event AuctionStarted(uint256 indexed id, uint256 startPx, uint256 floor, bool hedged);
    event Sold(uint256 indexed id, address buyer, uint256 px, uint256 proceeds);
    event Settled(uint256 indexed id, int256 hedgePnl, uint256 toLender, uint256 toBorrower, uint256 shortfall);
    event CloseHedge(uint256 indexed id);

    constructor(IERC20 s, IERC20 u, MarkOracle m, NyseCalendar c) { stock = s; usdg = u; mark = m; calendar = c; owner = msg.sender; relayer[msg.sender] = true; }

    function setRelayer(address r, bool ok) external { require(msg.sender == owner, "owner"); relayer[r] = ok; }

    // ---------- borrowing ----------
    function open() external returns (uint256 id) {
        positions.push(); id = positions.length - 1;
        positions[id].owner = msg.sender; positions[id].state = S.Open;
        emit Opened(id, msg.sender);
    }

    function deposit(uint256 id, uint256 qty) external {
        Pos storage p = positions[id];
        require(p.owner == msg.sender && p.state == S.Open, "pos");
        require(stock.transferFrom(msg.sender, address(this), qty), "deposit");
        p.qty += qty;
    }

    function borrow(uint256 id, uint256 amt) external {
        Pos storage p = positions[id];
        require(p.owner == msg.sender && p.state == S.Open, "pos");
        p.debt += amt;
        require(p.debt * BPS <= _value(p) * MAX_LTV_BPS, "LTV");
        require(usdg.transfer(msg.sender, amt), "lend");
    }

    function _value(Pos storage p) internal view returns (uint256) { return p.qty * mark.price(address(stock), MARK_MAX_AGE) / 1e18; }

    function healthBps(uint256 id) public view returns (uint256) {
        Pos storage p = positions[id];
        if (p.debt == 0) return type(uint256).max;
        return _value(p) * LIQ_THRESHOLD_BPS / p.debt; // 10_000 = HF 1.0
    }

    // ---------- market open: ordinary liquidation ----------
    function liquidate(uint256 id) external {
        Pos storage p = positions[id];
        require(p.state == S.Open, "state");
        require(calendar.isOpen(block.timestamp), "market closed: freeze instead");
        require(healthBps(id) < BPS, "healthy");
        uint256 m = mark.price(address(stock), MARK_MAX_AGE);
        uint256 seize = p.debt * (BPS + PENALTY_BPS) / BPS * 1e18 / m;
        if (seize > p.qty) seize = p.qty;
        require(usdg.transferFrom(msg.sender, address(this), p.debt), "repay");
        uint256 repaid = p.debt;
        p.debt = 0; p.qty -= seize;
        require(stock.transfer(msg.sender, seize), "seize");
        emit Liquidated(id, msg.sender, repaid, seize);
    }

    // ---------- market closed: freeze ----------
    function freeze(uint256 id) external {
        Pos storage p = positions[id];
        require(p.state == S.Open, "state");
        require(!calendar.isOpen(block.timestamp), "market open: liquidate");
        require(healthBps(id) < BPS, "healthy");
        p.state = S.Frozen;
        emit FreezeRequested(id, p.qty, mark.price(address(stock), MARK_MAX_AGE));
    }

    /// Relayer brings back the hedge fill from Elysium.
    function confirmFreeze(uint256 id, uint256 entry) external {
        require(relayer[msg.sender], "relayer");
        Pos storage p = positions[id];
        require(p.state == S.Frozen && !p.hedged, "state");
        p.hedged = true;
        p.frozenValue = p.qty * entry / 1e18;
        p.debt += p.frozenValue * FREEZE_FEE_BPS / BPS;
        emit FreezeConfirmed(id, entry, p.frozenValue);
    }

    /// Funding paid by the hedge while frozen is charged to the borrower.
    function chargeFunding(uint256 id, uint256 amt) external {
        require(relayer[msg.sender], "relayer");
        Pos storage p = positions[id];
        require(p.state == S.Frozen, "state");
        p.debt += amt;
    }

    /// The borrower may pay the whole debt at any time while frozen.
    function thaw(uint256 id) external {
        Pos storage p = positions[id];
        require(p.state == S.Frozen, "state");
        require(usdg.transferFrom(msg.sender, address(this), p.debt), "repay");
        p.debt = 0; p.state = S.Open;
        if (p.hedged) { p.hedged = false; emit CloseHedge(id); }
        emit Thawed(id);
    }

    // ---------- next open: Dutch auction ----------
    function startAuction(uint256 id) external {
        Pos storage p = positions[id];
        require(p.state == S.Frozen, "state");
        (bool inSession, uint256 s) = calendar.sessionAt(block.timestamp);
        require(inSession, "wait for open + 15 min");
        (uint64 openT,) = calendar.session(s);
        require(block.timestamp >= openT + AUCTION_DELAY, "wait for open + 15 min");
        uint256 m = mark.price(address(stock), MARK_MAX_AGE);
        p.floor = m * (BPS - (p.hedged ? FLOOR_HEDGED_BPS : FLOOR_UNHEDGED_BPS)) / BPS;
        p.startPx = m * (BPS + AUCTION_START_PREMIUM_BPS) / BPS;
        p.auctionStart = uint64(block.timestamp);
        p.state = S.Auction;
        emit AuctionStarted(id, p.startPx, p.floor, p.hedged);
    }

    function auctionPrice(uint256 id) public view returns (uint256) {
        Pos storage p = positions[id];
        uint256 dt = block.timestamp - p.auctionStart;
        if (dt >= AUCTION_DECAY) return p.floor;
        return p.startPx - (p.startPx - p.floor) * dt / AUCTION_DECAY;
    }

    function buy(uint256 id, uint256 maxPx) external {
        Pos storage p = positions[id];
        require(p.state == S.Auction, "state");
        uint256 px = auctionPrice(id);
        require(px <= maxPx, "price");
        uint256 proceeds = p.qty * px / 1e18;
        require(usdg.transferFrom(msg.sender, address(this), proceeds), "pay");
        require(stock.transfer(msg.sender, p.qty), "deliver");
        p.qty = 0; p.proceeds = proceeds;
        emit Sold(id, msg.sender, px, proceeds);
        if (p.hedged) { p.state = S.AwaitHedge; emit CloseHedge(id); }
        else _settle(id, 0);
    }

    /// Relayer reports the closed hedge's P&L. A gain arrives as USDG from the Elysium side; a loss is
    /// sent back to the relayer for the insurance fund.
    function settleHedge(uint256 id, int256 pnl) external {
        require(relayer[msg.sender], "relayer");
        Pos storage p = positions[id];
        require(p.state == S.AwaitHedge, "state");
        if (pnl > 0) require(usdg.transferFrom(msg.sender, address(this), uint256(pnl)), "pnl in");
        _settle(id, pnl);
    }

    function _settle(uint256 id, int256 pnl) internal {
        Pos storage p = positions[id];
        int256 total = int256(p.proceeds) + pnl;
        if (pnl < 0) require(usdg.transfer(msg.sender, uint256(-pnl)), "pnl out");
        uint256 t = total > 0 ? uint256(total) : 0;
        uint256 claim = p.debt * (BPS + PENALTY_BPS) / BPS;
        uint256 toLender = t < claim ? t : claim;
        uint256 shortfall = p.debt > toLender ? p.debt - toLender : 0;
        uint256 toBorrower = t - toLender;
        badDebt += shortfall;
        p.lenderTake = toLender; p.debt = 0; p.state = S.Closed;
        if (toBorrower > 0) require(usdg.transfer(p.owner, toBorrower), "rest");
        emit Settled(id, pnl, toLender, toBorrower, shortfall);
    }

    function count() external view returns (uint256) { return positions.length; }
}
