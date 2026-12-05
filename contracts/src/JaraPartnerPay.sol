// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IPayToken {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice How people pay Jara from their own wallet for a purchase made through a partner app (first:
/// GoodBuild airtime). The payer approves G$, then calls pay() with the order's id; the G$ goes straight
/// to Jara's treasury and the Paid event ties that payment to that one order. This contract never holds
/// G$ and has no owner, settings or upgrade path.
contract JaraPartnerPay {
    IPayToken public immutable token;
    address public immutable treasury;

    /// keccak256(abi.encode(orderId, payer)) => paid. Keyed by payer too, so nobody else can mark
    /// someone's order as paid and block them.
    mapping(bytes32 => bool) public paid;

    event Paid(bytes32 indexed orderId, address indexed payer, uint256 amount);

    error AlreadyPaid();
    error ZeroAmount();
    error TransferFailed();

    constructor(IPayToken token_, address treasury_) {
        token = token_;
        treasury = treasury_;
    }

    function pay(bytes32 orderId, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        bytes32 key = keccak256(abi.encode(orderId, msg.sender));
        if (paid[key]) revert AlreadyPaid();
        paid[key] = true;
        if (!token.transferFrom(msg.sender, treasury, amount)) revert TransferFailed();
        emit Paid(orderId, msg.sender, amount);
    }
}
