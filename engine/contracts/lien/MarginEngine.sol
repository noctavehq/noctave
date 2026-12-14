// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../common/IERC20.sol";
import {MarkOracle} from "../common/MarkOracle.sol";
import {ChallengeInbox} from "../common/ChallengeInbox.sol";

/// Elysium side of the bridgeless lien (idea 4): a one-market perp margin engine that counts shares
/// locked in LienBox on Robinhood Chain as collateral, without the shares ever moving.
///  - credit = qty * mark * (1 - haircut), only after the LOCKED message is final
///  - haircut >= worst move expected during release latency (MVP: static 25 %)
///  - below maintenance: the position is closed; any deficit is bought by a liquidator for a
///    seize claim on the locked shares, which LienBox honours after its own dispute window
contract MarginEngine {
    uint256 constant BPS = 10_000;
    uint8 public constant LOCKED = 1;
    uint256 public constant IM_BPS = 2_000;   // initial margin 20 %
    uint256 public constant MM_BPS = 1_000;   // maintenance 10 %
    uint256 public constant SEIZE_BONUS_BPS = 500;
    uint256 public constant MARK_MAX_AGE = 10 minutes;

    IERC20 public immutable usdc;
    MarkOracle public immutable mark;
    ChallengeInbox public immutable inbox; // messages from Robinhood Chain
    address public immutable collateralAsset; // e.g. sAAPL
    address public immutable perpAsset;       // e.g. HYPE perp
    address public owner;
    uint256 public haircutBps = 2_500;

    struct Account {
        uint256 lienId; uint256 qty; bool active; bool closing;
        int256 cash; int256 size; uint256 entry; // size: signed perp units (1e18)
    }
    mapping(address => Account) public accounts;
    mapping(uint256 => bool) public lienUsed;

    event Credited(address indexed user, uint256 lienId, uint256 qty);
    event PositionOpened(address indexed user, int256 size, uint256 entry);
    event PositionClosed(address indexed user, int256 pnl);
    event SeizeClaim(uint256 indexed lienId, address indexed liquidator, uint256 shares, uint256 deficit);
    event ReleaseRequested(uint256 indexed lienId, address indexed user);

    constructor(IERC20 u, MarkOracle m, ChallengeInbox i, address coll, address perp) {
        usdc = u; mark = m; inbox = i; collateralAsset = coll; perpAsset = perp; owner = msg.sender;
    }

    function setHaircut(uint256 bps) external { require(msg.sender == owner && bps < BPS, "owner"); haircutBps = bps; }

    /// Consume a final LOCKED(lienId, owner, qty) message from Robinhood Chain.
    function registerLock(uint256 msgId) external {
        (uint8 kind, uint256 lienId, address who, uint256 qty,) = inbox.consume(msgId);
        require(kind == LOCKED, "kind");
        require(!lienUsed[lienId], "lien used");
        Account storage a = accounts[who];
        require(!a.active, "one lien per account in the MVP");
        lienUsed[lienId] = true;
        a.lienId = lienId; a.qty = qty; a.active = true; a.closing = false;
        emit Credited(who, lienId, qty);
    }

    function credit(address user) public view returns (uint256) {
        Account storage a = accounts[user];
        if (!a.active) return 0;
        return a.qty * mark.price(collateralAsset, MARK_MAX_AGE) / 1e18 * (BPS - haircutBps) / BPS;
    }

    function depositCash(uint256 amt) external {
        require(usdc.transferFrom(msg.sender, address(this), amt), "deposit");
        accounts[msg.sender].cash += int256(amt);
    }

    function _upnl(Account storage a) internal view returns (int256) {
        if (a.size == 0) return 0;
        int256 m = int256(mark.price(perpAsset, MARK_MAX_AGE));
        return (m - int256(a.entry)) * a.size / 1e18;
    }

    function _notional(Account storage a) internal view returns (uint256) {
        int256 s = a.size < 0 ? -a.size : a.size;
        return uint256(s) * mark.price(perpAsset, MARK_MAX_AGE) / 1e18;
    }

    function equity(address user) public view returns (int256) {
        Account storage a = accounts[user];
        return int256(credit(user)) + a.cash + _upnl(a);
    }

    function openPosition(int256 size) external {
        Account storage a = accounts[msg.sender];
        require(a.active && !a.closing, "no credit");
        require(a.size == 0 && size != 0, "flat first");
        a.size = size; a.entry = mark.price(perpAsset, MARK_MAX_AGE);
        require(equity(msg.sender) * int256(BPS) >= int256(_notional(a) * IM_BPS), "initial margin");
        emit PositionOpened(msg.sender, size, a.entry);
    }

    function _close(Account storage a, address user) internal {
        int256 p = _upnl(a);
        a.cash += p; a.size = 0; a.entry = 0;
        emit PositionClosed(user, p);
    }

    function closePosition() external {
        Account storage a = accounts[msg.sender];
        require(a.size != 0, "flat");
        _close(a, msg.sender);
    }

    /// Withdraw cash. Allowed only while flat or still above initial margin afterwards.
    function withdrawCash(uint256 amt) external {
        Account storage a = accounts[msg.sender];
        require(a.cash >= int256(amt), "cash");
        a.cash -= int256(amt);
        if (a.size != 0) require(equity(msg.sender) * int256(BPS) >= int256(_notional(a) * IM_BPS), "initial margin");
        require(usdc.transfer(msg.sender, amt), "pay");
    }

    function isLiquidatable(address user) public view returns (bool) {
        Account storage a = accounts[user];
        if (a.size == 0) return a.cash < 0 && a.active;
        return equity(user) * int256(BPS) < int256(_notional(a) * MM_BPS);
    }

    /// Close the position first. If cash is still negative, the liquidator covers the deficit in USDC
    /// and receives a seize claim on the locked shares (deficit * 1.05 at the collateral mark).
    function liquidate(address user) external {
        Account storage a = accounts[user];
        require(isLiquidatable(user), "healthy");
        if (a.size != 0) _close(a, user);
        if (a.cash >= 0) return; // closing was enough
        uint256 deficit = uint256(-a.cash);
        require(usdc.transferFrom(msg.sender, address(this), deficit), "cover deficit");
        a.cash = 0;
        uint256 shares = deficit * (BPS + SEIZE_BONUS_BPS) / BPS * 1e18 / mark.price(collateralAsset, MARK_MAX_AGE);
        if (shares > a.qty) shares = a.qty;
        a.active = false; a.closing = true;
        emit SeizeClaim(a.lienId, msg.sender, shares, deficit);
    }

    /// Flat and not in debt: ask Robinhood Chain to release the shares.
    function requestRelease() external {
        Account storage a = accounts[msg.sender];
        require(a.active && a.size == 0 && a.cash >= 0, "not releasable");
        a.active = false; a.closing = true;
        emit ReleaseRequested(a.lienId, msg.sender);
    }
}
