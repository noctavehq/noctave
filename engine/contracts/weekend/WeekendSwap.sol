// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../common/IERC20.sol";
import {MarkOracle} from "../common/MarkOracle.sol";
import {NyseCalendar} from "../common/NyseCalendar.sol";
import {OpeningPrintOracle} from "../common/OpeningPrintOracle.sol";

/// Retroactive weekend receipt (idea 3).
/// While NYSE is closed, a maker quote is filled at once around the provisional price P0 (perp mark).
/// Both sides lock correction margin = alpha * collar * notional. When the next session's opening
/// print P1 is final, the side the gap favoured pays the other
///     alpha * clamp((P1 - P0) / P0, -collar, +collar) * notional
/// out of its own margin. Tokens delivered at P0 are never pulled back; only USDG in escrow moves.
contract WeekendSwap {
    uint256 constant BPS = 10_000;
    uint256 public constant MARK_MAX_AGE = 10 minutes;
    uint256 public constant PRINT_TIMEOUT = 3 days; // no final print by then: margins are refunded

    IERC20 public immutable usdg;
    MarkOracle public immutable mark;
    NyseCalendar public immutable calendar;
    OpeningPrintOracle public immutable print;
    address public owner;

    /// Menu set by the pool: allowed alpha (bps) => collar (bps). 0 = not allowed.
    mapping(uint256 => uint256) public collarFor;

    struct Quote {
        address maker; address asset; bool makerSells; uint256 qty; // remaining
        uint256 spreadBps; uint256 alphaBps; uint64 expiry; bool active;
    }
    struct Trade {
        address buyer; address seller; address asset; uint256 qty;
        uint256 p0; uint256 px; uint256 alphaBps; uint256 collarBps;
        uint256 margin; uint256 session; uint64 at; bool settled;
    }
    Quote[] public quotes;
    Trade[] public trades;

    event QuotePosted(uint256 indexed id, address indexed maker, address asset, bool makerSells, uint256 qty, uint256 spreadBps, uint256 alphaBps);
    event QuoteCancelled(uint256 indexed id);
    event Filled(uint256 indexed tradeId, uint256 indexed quoteId, address buyer, address seller, uint256 qty, uint256 p0, uint256 px, uint256 margin, uint256 session);
    event Settled(uint256 indexed tradeId, uint256 p1, address payer, address payee, uint256 correction);
    event Refunded(uint256 indexed tradeId);

    constructor(IERC20 u, MarkOracle m, NyseCalendar c, OpeningPrintOracle p) { usdg = u; mark = m; calendar = c; print = p; owner = msg.sender; }

    function setMenu(uint256 alphaBps, uint256 collarBps) external {
        require(msg.sender == owner, "owner");
        require(alphaBps <= BPS && collarBps <= 5_000, "range");
        collarFor[alphaBps] = collarBps;
    }

    function postQuote(address asset, bool makerSells, uint256 qty, uint256 spreadBps, uint256 alphaBps, uint64 expiry) external returns (uint256 id) {
        require(qty > 0 && spreadBps < BPS && expiry > block.timestamp, "params");
        require(alphaBps == 0 || collarFor[alphaBps] > 0, "alpha not on menu");
        quotes.push(Quote(msg.sender, asset, makerSells, qty, spreadBps, alphaBps, expiry, true));
        id = quotes.length - 1;
        emit QuotePosted(id, msg.sender, asset, makerSells, qty, spreadBps, alphaBps);
    }

    function cancelQuote(uint256 id) external {
        require(quotes[id].maker == msg.sender, "maker");
        quotes[id].active = false;
        emit QuoteCancelled(id);
    }

    /// Fill a quote while the market is closed. maxPx / minPx protect the taker from a moved mark.
    function fill(uint256 quoteId, uint256 qty, uint256 limitPx) external returns (uint256 tradeId) {
        require(!calendar.isOpen(block.timestamp), "market open: use the spot venue");
        Quote storage q = quotes[quoteId];
        require(q.active && block.timestamp < q.expiry, "quote closed");
        require(qty > 0 && qty <= q.qty, "qty");
        require(msg.sender != q.maker, "self");

        uint256 p0 = mark.price(q.asset, MARK_MAX_AGE);
        uint256 px = q.makerSells ? p0 * (BPS + q.spreadBps) / BPS : p0 * (BPS - q.spreadBps) / BPS;
        if (q.makerSells) require(px <= limitPx, "price above limit"); else require(px >= limitPx, "price below limit");

        (address buyer, address seller) = q.makerSells ? (msg.sender, q.maker) : (q.maker, msg.sender);
        uint256 collar = q.alphaBps == 0 ? 0 : collarFor[q.alphaBps];
        uint256 notional0 = qty * p0 / 1e18;
        uint256 margin = notional0 * q.alphaBps * collar / (BPS * BPS);
        uint256 session = calendar.nextSession(block.timestamp);

        q.qty -= qty;
        if (q.qty == 0) q.active = false;

        require(IERC20(q.asset).transferFrom(seller, buyer, qty), "deliver");
        require(usdg.transferFrom(buyer, seller, qty * px / 1e18), "pay");
        if (margin > 0) {
            require(usdg.transferFrom(buyer, address(this), margin), "buyer margin");
            require(usdg.transferFrom(seller, address(this), margin), "seller margin");
        }
        trades.push(Trade(buyer, seller, q.asset, qty, p0, px, q.alphaBps, collar, margin, session, uint64(block.timestamp), margin == 0));
        tradeId = trades.length - 1;
        emit Filled(tradeId, quoteId, buyer, seller, qty, p0, px, margin, session);
    }

    /// Correction for a trade, signed: positive = buyer pays seller (P1 above P0).
    function correction(uint256 tradeId, uint256 p1) public view returns (int256) {
        Trade memory t = trades[tradeId];
        int256 move = (int256(p1) - int256(t.p0)) * int256(BPS) / int256(t.p0); // bps
        int256 c = int256(t.collarBps);
        if (move > c) move = c;
        if (move < -c) move = -c;
        return int256(t.qty * t.p0 / 1e18) * int256(t.alphaBps) * move / int256(BPS * BPS);
    }

    function settle(uint256 tradeId) external {
        Trade storage t = trades[tradeId];
        require(!t.settled, "settled");
        (uint256 p1, bool fin) = print.finalPrice(t.asset, t.session);
        require(fin, "opening print not final");
        t.settled = true;
        int256 c = correction(tradeId, p1);
        (address payer, address payee) = c >= 0 ? (t.buyer, t.seller) : (t.seller, t.buyer);
        uint256 amt = uint256(c >= 0 ? c : -c);
        // invariant: |correction| <= margin, because |move| <= collar
        require(usdg.transfer(payee, t.margin + amt), "pay payee");
        require(usdg.transfer(payer, t.margin - amt), "refund payer");
        emit Settled(tradeId, p1, payer, payee, amt);
    }

    /// If no opening print becomes final within PRINT_TIMEOUT of the session open, both margins go back.
    function refund(uint256 tradeId) external {
        Trade storage t = trades[tradeId];
        require(!t.settled, "settled");
        (uint64 open,) = calendar.session(t.session);
        require(block.timestamp > open + PRINT_TIMEOUT, "wait for print");
        (, bool fin) = print.finalPrice(t.asset, t.session);
        require(!fin, "print is final: settle");
        t.settled = true;
        require(usdg.transfer(t.buyer, t.margin), "refund");
        require(usdg.transfer(t.seller, t.margin), "refund");
        emit Refunded(tradeId);
    }

    function quoteCount() external view returns (uint256) { return quotes.length; }
    function tradeCount() external view returns (uint256) { return trades.length; }
}
