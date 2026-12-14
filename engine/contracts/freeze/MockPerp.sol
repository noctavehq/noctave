// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../common/IERC20.sol";
import {MarkOracle} from "../common/MarkOracle.sol";

/// Stand-in for a HyperCore stock perp: shorts only, filled at the oracle mark, with an open-interest
/// cap so the "perp unavailable" fallback can be tested. Fills are recorded on-chain so the vault can
/// prove an entry price. Not a real venue: no funding market, no order book.
contract MockPerp {
    IERC20 public immutable usdc;
    MarkOracle public immutable mark;
    address public immutable asset;
    uint256 public maxOI;      // shares
    uint256 public openInterest;
    address public owner;

    struct Fill { address trader; uint256 qty; uint256 entry; uint256 margin; bool open; }
    Fill[] public fills;

    event Opened(uint256 indexed fillId, address trader, uint256 qty, uint256 entry);
    event Closed(uint256 indexed fillId, uint256 exit, int256 pnl);

    constructor(IERC20 u, MarkOracle m, address a, uint256 cap) { usdc = u; mark = m; asset = a; maxOI = cap; owner = msg.sender; }

    function setMaxOI(uint256 cap) external { require(msg.sender == owner, "owner"); maxOI = cap; }

    function openShort(uint256 qty, uint256 margin) external returns (uint256 id) {
        require(openInterest + qty <= maxOI, "OI full");
        uint256 entry = mark.price(asset, 1 hours);
        require(margin * 2 >= qty * entry / 1e18, "max 2x leverage");
        require(usdc.transferFrom(msg.sender, address(this), margin), "margin");
        openInterest += qty;
        fills.push(Fill(msg.sender, qty, entry, margin, true));
        id = fills.length - 1;
        emit Opened(id, msg.sender, qty, entry);
    }

    /// Closes at the mark. pnl = (entry - exit) * qty, paid from / to the venue's liquidity.
    function close(uint256 id) external returns (int256 pnl) {
        Fill storage f = fills[id];
        require(f.trader == msg.sender && f.open, "fill");
        uint256 exit = mark.price(asset, 1 hours);
        pnl = (int256(f.entry) - int256(exit)) * int256(f.qty) / 1e18;
        f.open = false; openInterest -= f.qty;
        int256 out = int256(f.margin) + pnl;
        if (out > 0) require(usdc.transfer(msg.sender, uint256(out)), "payout");
        emit Closed(id, exit, pnl);
    }

    function fill(uint256 id) external view returns (Fill memory) { return fills[id]; }
}
