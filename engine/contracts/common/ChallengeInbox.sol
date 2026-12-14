// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "./IERC20.sol";

/// Cross-chain message inbox for the MVP. A bonded relayer posts a message it saw on the other
/// chain; anyone may challenge it during the dispute window by posting the same bond; the arbiter
/// rules. A message can be consumed once, only by its target, only after it is final.
/// Production replaces this with a light client or storage proof of the other chain's state root.
contract ChallengeInbox {
    IERC20 public immutable bondToken;
    uint256 public immutable bond;
    uint256 public immutable window;
    address public arbiter;
    mapping(address => bool) public relayer;

    struct Msg {
        address target; uint8 kind; uint256 id; address who; uint256 a; uint256 b;
        address poster; uint64 at; address challenger; bool rejected; bool consumed;
    }
    Msg[] internal _m;

    event Posted(uint256 indexed msgId, address indexed target, uint8 kind, uint256 id, address who, uint256 a, uint256 b);
    event Challenged(uint256 indexed msgId, address challenger);
    event Resolved(uint256 indexed msgId, bool valid);

    constructor(IERC20 t, uint256 b, uint256 w) { bondToken = t; bond = b; window = w; arbiter = msg.sender; }

    function setRelayer(address r, bool ok) external { require(msg.sender == arbiter, "arbiter"); relayer[r] = ok; }

    function post(address target, uint8 kind, uint256 id, address who, uint256 a, uint256 b) external returns (uint256 msgId) {
        require(relayer[msg.sender], "relayer");
        require(bondToken.transferFrom(msg.sender, address(this), bond), "bond");
        _m.push(Msg(target, kind, id, who, a, b, msg.sender, uint64(block.timestamp), address(0), false, false));
        msgId = _m.length - 1;
        emit Posted(msgId, target, kind, id, who, a, b);
    }

    function challenge(uint256 msgId) external {
        Msg storage m = _m[msgId];
        require(m.challenger == address(0) && !m.consumed, "closed");
        require(block.timestamp < m.at + window, "window over");
        require(bondToken.transferFrom(msg.sender, address(this), bond), "bond");
        m.challenger = msg.sender;
        emit Challenged(msgId, msg.sender);
    }

    function resolve(uint256 msgId, bool valid) external {
        require(msg.sender == arbiter, "arbiter");
        Msg storage m = _m[msgId];
        require(m.challenger != address(0) && !m.rejected, "nothing to resolve");
        if (valid) { m.challenger = address(0); require(bondToken.transfer(m.poster, bond), "pay"); } // poster keeps own bond + wins challenger's
        else { m.rejected = true; require(bondToken.transfer(m.challenger, bond * 2), "pay"); }
        emit Resolved(msgId, valid);
    }

    /// Called by the target contract. Returns the message fields once it is final.
    function consume(uint256 msgId) external returns (uint8 kind, uint256 id, address who, uint256 a, uint256 b) {
        Msg storage m = _m[msgId];
        require(msg.sender == m.target, "target");
        require(!m.consumed && !m.rejected, "used or rejected");
        require(m.challenger == address(0), "under challenge");
        require(block.timestamp >= m.at + window, "window open");
        m.consumed = true;
        require(bondToken.transfer(m.poster, bond), "refund");
        return (m.kind, m.id, m.who, m.a, m.b);
    }

    function get(uint256 msgId) external view returns (Msg memory) { return _m[msgId]; }
}
