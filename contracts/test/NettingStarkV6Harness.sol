// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NettingStarkV6} from "../src/NettingStarkV6.sol";

/// @dev PROTOTYPE. The V6 STARK alone, placed by the tests at the vectors' verifier address.
contract NettingStarkV6Harness {
    function verify(NettingStarkV6.Public calldata pub, uint256[] calldata proof) external view returns (bool) {
        return NettingStarkV6.verify(pub, proof);
    }
}
