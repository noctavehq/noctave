// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "./IERC20.sol";
import {NyseCalendar} from "./NyseCalendar.sol";

/// Opening print of a NYSE session, reported by anyone who posts a bond and open to challenge for
/// 30 minutes. A challenge is resolved by the arbiter (MVP: a single address; production: a
/// dispute module). The loser's bond goes to the winner.
contract OpeningPrintOracle {
    uint256 public constant WINDOW = 30 minutes;
    IERC20 public immutable bondToken;
    NyseCalendar public immutable calendar;
    uint256 public immutable bond;
    address public arbiter;

    struct Report {
        address reporter; uint256 price; uint64 at;
        address challenger; uint256 challengePrice;
        bool resolved; bool final_;
    }
    mapping(address => mapping(uint256 => Report)) public reports; // asset => session => report

    event Reported(address indexed asset, uint256 indexed session, uint256 price, address reporter);
    event Challenged(address indexed asset, uint256 indexed session, uint256 price, address challenger);
    event Finalized(address indexed asset, uint256 indexed session, uint256 price);

    constructor(IERC20 t, NyseCalendar c, uint256 b) { bondToken = t; calendar = c; bond = b; arbiter = msg.sender; }

    function report(address asset, uint256 s, uint256 price) external {
        (uint64 open,) = calendar.session(s);
        require(block.timestamp >= open, "session not open yet");
        require(price > 0, "zero");
        Report storage r = reports[asset][s];
        require(r.reporter == address(0), "reported");
        require(bondToken.transferFrom(msg.sender, address(this), bond), "bond");
        reports[asset][s] = Report(msg.sender, price, uint64(block.timestamp), address(0), 0, false, false);
        emit Reported(asset, s, price, msg.sender);
    }

    function challenge(address asset, uint256 s, uint256 price) external {
        Report storage r = reports[asset][s];
        require(r.reporter != address(0), "no report");
        require(r.challenger == address(0), "challenged");
        require(block.timestamp < r.at + WINDOW, "window over");
        require(price > 0 && price != r.price, "price");
        require(bondToken.transferFrom(msg.sender, address(this), bond), "bond");
        r.challenger = msg.sender; r.challengePrice = price;
        emit Challenged(asset, s, price, msg.sender);
    }

    /// Arbiter rules on a challenged report: true means the reporter was right.
    function resolve(address asset, uint256 s, bool reporterRight) external {
        require(msg.sender == arbiter, "arbiter");
        Report storage r = reports[asset][s];
        require(r.challenger != address(0) && !r.resolved, "nothing to resolve");
        r.resolved = true; r.final_ = true;
        address winner = reporterRight ? r.reporter : r.challenger;
        if (!reporterRight) r.price = r.challengePrice;
        require(bondToken.transfer(winner, bond * 2), "pay");
        emit Finalized(asset, s, r.price);
    }

    function finalize(address asset, uint256 s) external {
        Report storage r = reports[asset][s];
        require(r.reporter != address(0) && !r.final_, "not finalizable");
        require(r.challenger == address(0), "under challenge");
        require(block.timestamp >= r.at + WINDOW, "window open");
        r.final_ = true;
        require(bondToken.transfer(r.reporter, bond), "refund");
        emit Finalized(asset, s, r.price);
    }

    function finalPrice(address asset, uint256 s) external view returns (uint256 price, bool isFinal) {
        Report memory r = reports[asset][s];
        return (r.price, r.final_);
    }
}
