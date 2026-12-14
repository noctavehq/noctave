// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Mark price feed (USDG per share, 1e18). In production the reporter is the Elysium relay of the
/// HyperCore perp mark; here it is a single permissioned reporter.
contract MarkOracle {
    address public owner;
    mapping(address => bool) public reporter;
    struct P { uint256 price; uint64 updatedAt; }
    mapping(address => P) internal _p;

    event Mark(address indexed asset, uint256 price, uint64 at);

    constructor() { owner = msg.sender; reporter[msg.sender] = true; }

    function setReporter(address r, bool ok) external { require(msg.sender == owner, "owner"); reporter[r] = ok; }

    function set(address asset, uint256 price) external {
        require(reporter[msg.sender], "reporter");
        require(price > 0, "zero");
        _p[asset] = P(price, uint64(block.timestamp));
        emit Mark(asset, price, uint64(block.timestamp));
    }

    /// Reverts when the mark is older than maxAge seconds.
    function price(address asset, uint256 maxAge) external view returns (uint256) {
        P memory p = _p[asset];
        require(p.price > 0, "no mark");
        require(block.timestamp - p.updatedAt <= maxAge, "stale mark");
        return p.price;
    }
}
