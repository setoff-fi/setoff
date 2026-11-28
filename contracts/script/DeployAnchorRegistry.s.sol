// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {AnchorRegistry} from "../src/AnchorRegistry.sol";

/// Deploys the AnchorRegistry of one QoreChain network.
///
/// Env: CHAIN_ID_STR (e.g. qorechain-diana), WATCHTOWERS (comma-separated 0x addresses, 1 to 8), QUORUM.
/// The constructor calls no precompile, so `forge script` can simulate it locally.
contract DeployAnchorRegistry is Script {
    function run() external returns (AnchorRegistry reg) {
        string memory chainId = vm.envString("CHAIN_ID_STR");
        address[] memory watchtowers = vm.envAddress("WATCHTOWERS", ",");
        uint8 quorum = uint8(vm.envUint("QUORUM"));
        vm.startBroadcast();
        reg = new AnchorRegistry(chainId, watchtowers, quorum);
        vm.stopBroadcast();
        console2.log("AnchorRegistry", address(reg));
    }
}
