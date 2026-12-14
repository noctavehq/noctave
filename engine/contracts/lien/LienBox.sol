// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../common/IERC20.sol";
import {ChallengeInbox} from "../common/ChallengeInbox.sol";

/// Robinhood Chain side of the bridgeless lien (idea 4). Shares stay here. A lien has exactly two
/// exits, both driven by a final message from the margin engine on Elysium:
///   RELEASE(lienId)                  -> all shares back to the owner
///   SEIZE(lienId, liquidator, shares) -> shares to the liquidator, the rest to the owner
/// The owner stays the economic owner while the lien is active (dividend forwarding is not built yet).
contract LienBox {
    uint8 public constant RELEASE = 2;
    uint8 public constant SEIZE = 3;

    IERC20 public immutable stock;
    ChallengeInbox public immutable inbox; // messages from Elysium

    struct Lien { address owner; uint256 qty; bool active; }
    Lien[] public liens;

    event Locked(uint256 indexed lienId, address indexed owner, uint256 qty);
    event Released(uint256 indexed lienId, address owner, uint256 qty);
    event Seized(uint256 indexed lienId, address liquidator, uint256 shares, uint256 toOwner);

    constructor(IERC20 s, ChallengeInbox i) { stock = s; inbox = i; }

    function lock(uint256 qty) external returns (uint256 lienId) {
        require(qty > 0, "qty");
        require(stock.transferFrom(msg.sender, address(this), qty), "lock");
        liens.push(Lien(msg.sender, qty, true));
        lienId = liens.length - 1;
        emit Locked(lienId, msg.sender, qty);
    }

    function execute(uint256 msgId) external {
        (uint8 kind, uint256 id, address who, uint256 a,) = inbox.consume(msgId);
        Lien storage l = liens[id];
        require(l.active, "lien closed");
        l.active = false;
        if (kind == RELEASE) {
            require(stock.transfer(l.owner, l.qty), "release");
            emit Released(id, l.owner, l.qty);
        } else if (kind == SEIZE) {
            uint256 shares = a > l.qty ? l.qty : a;
            require(stock.transfer(who, shares), "seize");
            if (l.qty > shares) require(stock.transfer(l.owner, l.qty - shares), "rest");
            emit Seized(id, who, shares, l.qty - shares);
        } else revert("kind");
    }

    function count() external view returns (uint256) { return liens.length; }
}
