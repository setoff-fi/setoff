// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NettingStarkV5} from "../src/NettingStarkV5.sol";

/// @dev The STARK alone (NettingVerifierV5 has no such entry point, for the code-size limit): placed by the tests at the
///      vectors' verifier address, so the seed's address(this) is the one the vectors were proved for.
contract NettingStarkV5Harness {
    function verify(NettingStarkV5.Public calldata pub, uint256[] calldata proof) external view returns (bool) {
        return NettingStarkV5.verify(pub, proof);
    }
}
