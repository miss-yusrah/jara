// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {JaraPartnerPay, IPayToken} from "../src/JaraPartnerPay.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert() external;
}

contract Token {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function approve(address spender, uint256 amount) external returns (bool) { allowance[msg.sender][spender] = amount; return true; }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract JaraPartnerPayTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Token token;
    JaraPartnerPay pay;
    address treasury = address(0x7EA5);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    bytes32 order = keccak256("pa_1");

    function setUp() public {
        token = new Token();
        pay = new JaraPartnerPay(IPayToken(address(token)), treasury);
        token.mint(alice, 100 ether);
        token.mint(bob, 100 ether);
        vm.prank(alice);
        token.approve(address(pay), 100 ether);
        vm.prank(bob);
        token.approve(address(pay), 100 ether);
    }

    function test_payerPaysTheTreasuryAndNothingStaysHere() public {
        vm.prank(alice);
        pay.pay(order, 40 ether);
        require(token.balanceOf(treasury) == 40 ether, "treasury paid");
        require(token.balanceOf(alice) == 60 ether, "alice charged");
        require(token.balanceOf(address(pay)) == 0, "holds nothing");
        require(pay.paid(keccak256(abi.encode(order, alice))), "marked paid");
    }

    function test_anOrderIsPaidOncePerPayer() public {
        vm.prank(alice);
        pay.pay(order, 1 ether);
        vm.prank(alice);
        vm.expectRevert(JaraPartnerPay.AlreadyPaid.selector);
        pay.pay(order, 1 ether);
    }

    function test_someoneElsePayingDoesNotBlockThePayer() public {
        vm.prank(bob);
        pay.pay(order, 1 ether);
        vm.prank(alice);
        pay.pay(order, 1 ether);
        require(token.balanceOf(treasury) == 2 ether, "both paid");
    }

    function test_zeroAndUnapprovedPaymentsRevert() public {
        vm.prank(alice);
        vm.expectRevert(JaraPartnerPay.ZeroAmount.selector);
        pay.pay(order, 0);
        vm.prank(address(0xC0FFEE));
        vm.expectRevert();
        pay.pay(order, 1 ether);
    }
}
