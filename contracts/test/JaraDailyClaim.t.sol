// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {JaraClaimerFactory, IUBIScheme, IERC20} from "../src/JaraClaimer.sol";
import {JaraDailyClaim, IClaimerFactory} from "../src/JaraDailyClaim.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
}

contract Token {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract UBI {
    Token public immutable token;
    constructor(Token token_) { token = token_; }

    function claim() external returns (bool) {
        token.mint(msg.sender, 100 ether);
        return true;
    }
}

contract JaraDailyClaimTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Token token;
    JaraClaimerFactory factory;
    JaraDailyClaim daily;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setUp() public {
        token = new Token();
        factory = new JaraClaimerFactory(IUBIScheme(address(new UBI(token))), IERC20(address(token)));
        daily = new JaraDailyClaim(IClaimerFactory(address(factory)));
        factory.create(alice);
    }

    function test_theCallerClaimsTheirOwnUbiAndIsPaid() public {
        vm.prank(alice);
        uint256 amount = daily.claim();
        require(amount == 100 ether, "amount");
        require(token.balanceOf(alice) == 100 ether, "alice paid");
        require(token.balanceOf(address(daily)) == 0, "holds nothing");
    }

    function test_someoneWithoutAClaimerCannotClaim() public {
        vm.prank(bob);
        vm.expectRevert(JaraDailyClaim.NoClaimer.selector);
        daily.claim();
        require(token.balanceOf(alice) == 0, "nothing claimed for alice");
    }
}
