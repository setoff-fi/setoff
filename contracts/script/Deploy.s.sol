// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {INettingVerifierV2} from "../src/INettingVerifier.sol";

/// Deploys the ClearingCourt of one Setoff rollup.
///
/// Env: CHAIN_ID_STR (e.g. qorechain-diana), ROLLUP_ID, OPERATOR, WATCHTOWERS (comma-separated 0x addresses: the same
/// 20 bytes as their qor1 form, 1 to 8), QUORUM (attestations needed to disprove a claim), DISPUTE_WINDOW,
/// WITHDRAWAL_DELAY and CLAIM_WINDOW (seconds; the claim window must cover epochs past settleBy), FIRST_EPOCH, and
/// NETTING_VERIFIER (v6: the NettingVerifier whose proven record lock and claim require).
contract Deploy is Script {
    function run() external returns (ClearingCourt court) {
        string memory chainId = vm.envString("CHAIN_ID_STR");
        string memory rollupId = vm.envString("ROLLUP_ID");
        address operator = vm.envAddress("OPERATOR");
        address[] memory watchtowers = vm.envAddress("WATCHTOWERS", ",");
        uint8 quorum = uint8(vm.envUint("QUORUM"));
        uint64 disputeWindow = uint64(vm.envUint("DISPUTE_WINDOW"));
        uint64 withdrawalDelay = uint64(vm.envUint("WITHDRAWAL_DELAY"));
        uint64 claimWindow = uint64(vm.envUint("CLAIM_WINDOW"));

        vm.startBroadcast();
        court = new ClearingCourt(chainId, rollupId, operator, watchtowers, quorum, disputeWindow, withdrawalDelay, claimWindow, uint64(vm.envOr("FIRST_EPOCH", uint256(0))), INettingVerifierV2(vm.envAddress("NETTING_VERIFIER")));
        vm.stopBroadcast();

        console2.log("ClearingCourt", address(court));
    }
}
