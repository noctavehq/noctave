// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// NYSE regular sessions stored on-chain as [open, close) unix-second pairs, appended in order.
/// Holidays and half days are simply absent or shorter. The owner appends future sessions.
contract NyseCalendar {
    address public owner;
    struct Session { uint64 open; uint64 close; }
    Session[] internal _s;

    constructor() { owner = msg.sender; }

    function addSessions(uint64[] calldata opens, uint64[] calldata closes) external {
        require(msg.sender == owner, "owner");
        require(opens.length == closes.length, "len");
        for (uint256 i; i < opens.length; i++) {
            require(opens[i] < closes[i], "order");
            if (_s.length > 0) require(opens[i] >= _s[_s.length - 1].close, "overlap");
            _s.push(Session(opens[i], closes[i]));
        }
    }

    function count() external view returns (uint256) { return _s.length; }

    function session(uint256 i) external view returns (uint64 open, uint64 close) {
        require(i < _s.length, "calendar exhausted");
        Session memory s = _s[i];
        return (s.open, s.close);
    }

    function isOpen(uint256 t) public view returns (bool) {
        (bool found, uint256 i) = _firstClosingAfter(t);
        return found && _s[i].open <= t;
    }

    /// The session in progress at t, if any.
    function sessionAt(uint256 t) public view returns (bool inSession, uint256 index) {
        (bool found, uint256 i) = _firstClosingAfter(t);
        return (found && _s[i].open <= t, i);
    }

    /// Index of the first session that opens strictly after t (the next full session).
    function nextSession(uint256 t) public view returns (uint256) {
        uint256 lo; uint256 hi = _s.length;
        while (lo < hi) { uint256 m = (lo + hi) / 2; if (_s[m].open > t) hi = m; else lo = m + 1; }
        require(lo < _s.length, "calendar exhausted");
        return lo;
    }

    function _firstClosingAfter(uint256 t) internal view returns (bool, uint256) {
        uint256 lo; uint256 hi = _s.length;
        while (lo < hi) { uint256 m = (lo + hi) / 2; if (_s[m].close > t) hi = m; else lo = m + 1; }
        return (lo < _s.length, lo);
    }
}
