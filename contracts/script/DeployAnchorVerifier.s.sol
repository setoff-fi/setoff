// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {AnchorVerifier} from "../src/AnchorVerifier.sol";

/// Deploys the AnchorVerifier of one rollup.
///
/// Env: CHAIN_ID_STR (e.g. qorechain-diana), ROLLUP_ID (the rollup's layer id), CREATOR (0x form of the rollup
/// creator's address, whose registered ML-DSA-87 key signs the anchors).
contract DeployAnchorVerifier is Script {
    function run() external returns (AnchorVerifier verifier) {
        string memory chainId = vm.envString("CHAIN_ID_STR");
        string memory rollupId = vm.envString("ROLLUP_ID");
        address creator = vm.envAddress("CREATOR");
        vm.startBroadcast();
        verifier = new AnchorVerifier(chainId, rollupId, creator);
        vm.stopBroadcast();
        console2.log("AnchorVerifier", address(verifier));
    }
}
