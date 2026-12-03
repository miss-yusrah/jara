// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IClaimerFactory {
    function claimerOf(address owner) external view returns (address);
}

interface IClaimer {
    function claim() external returns (uint256);
}

/// @notice The one place a Jara user claims their own daily GoodDollar UBI from their own wallet.
/// The caller's existing JaraClaimer does the claim and forwards every G$ straight to its owner, the
/// caller. This contract never holds G$ and has no owner, settings or upgrade path.
contract JaraDailyClaim {
    IClaimerFactory public immutable factory;

    event SelfClaimed(address indexed owner, address indexed claimer, uint256 amount);

    error NoClaimer();

    constructor(IClaimerFactory factory_) {
        factory = factory_;
    }

    /// @notice Claim today's UBI through the caller's own claimer. Only the caller can claim for themselves here.
    function claim() external returns (uint256 amount) {
        address claimer = factory.claimerOf(msg.sender);
        if (claimer.code.length == 0) revert NoClaimer();
        amount = IClaimer(claimer).claim();
        emit SelfClaimed(msg.sender, claimer, amount);
    }
}
