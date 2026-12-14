// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../common/IERC20.sol";
import {MockPerp} from "./MockPerp.sol";

/// Elysium side of the frozen liquidation (idea 2). Holds the protocol insurance fund as perp margin.
/// The relayer asks it to hedge a frozen position; the hedge's fill is recorded on the perp, and
/// hedgeOf() lets anyone check the entry price the relayer carries back to Robinhood Chain.
contract FreezeVault {
    IERC20 public immutable usdc;
    MockPerp public immutable perp;
    address public owner;
    mapping(address => bool) public relayer;

    struct Hedge { uint256 fillId; uint256 qty; uint256 entry; bool open; int256 pnl; bool exists; }
    mapping(uint256 => Hedge) public hedges; // position id on the lending side => hedge

    event HedgeOpened(uint256 indexed posId, uint256 fillId, uint256 qty, uint256 entry);
    event HedgeClosed(uint256 indexed posId, int256 pnl);

    constructor(IERC20 u, MockPerp p) { usdc = u; perp = p; owner = msg.sender; relayer[msg.sender] = true; }

    function setRelayer(address r, bool ok) external { require(msg.sender == owner, "owner"); relayer[r] = ok; }

    function openHedge(uint256 posId, uint256 qty, uint256 markNow) external returns (uint256 fillId) {
        require(relayer[msg.sender], "relayer");
        require(!hedges[posId].exists, "hedged");
        uint256 margin = qty * markNow / 1e18 / 2 + 1; // 2x
        usdc.approve(address(perp), margin);
        fillId = perp.openShort(qty, margin);
        uint256 entry = perp.fill(fillId).entry;
        hedges[posId] = Hedge(fillId, qty, entry, true, 0, true);
        emit HedgeOpened(posId, fillId, qty, entry);
    }

    function closeHedge(uint256 posId) external returns (int256 pnl) {
        require(relayer[msg.sender], "relayer");
        Hedge storage h = hedges[posId];
        require(h.open, "no hedge");
        pnl = perp.close(h.fillId);
        h.open = false; h.pnl = pnl;
        emit HedgeClosed(posId, pnl);
    }

    /// Proof check used by watchers: the entry the relayer reports must equal the venue fill.
    function hedgeOf(uint256 posId) external view returns (uint256 fillId, uint256 qty, uint256 entry, bool open, int256 pnl) {
        Hedge memory h = hedges[posId];
        require(h.exists, "no hedge");
        require(perp.fill(h.fillId).entry == h.entry, "fill mismatch");
        return (h.fillId, h.qty, h.entry, h.open, h.pnl);
    }
}
