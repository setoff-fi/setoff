// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title RevertProbe
/// @notice Records on chain WHY a call was refused. A reverted QoreChain EVM transaction keeps no revert data and the
///         public RPC caps eth_call at 5M gas, so a refusal sent as a plain transaction shows only "reverted". The probe
///         makes the call (any target, any calldata) and emits the outcome in a successful transaction: `CallRefused`
///         with the revert data (a custom error's selector and arguments, which anyone decodes against the target's
///         ABI), or `CallAccepted`. Used for court v10's refusal of a lock before the proof (NettingNotProven) and for
///         NettingVerifierV5's refusals of forged, missing or rotated-out debtor signatures.
///         A probe of a call that succeeds is NOT a dry run: the call takes effect, with the probe as msg.sender.
/// @dev Out-of-gas inside the target would also land in the refusal, so the caller states the gas the call must get
///      (`minGas`) and the probe refuses to run with less, and records the gas it had (audit L-3).
contract RevertProbe {
    event CallRefused(address indexed target, bytes4 indexed selector, bytes4 indexed reason, bytes revertData, uint256 gasBefore);
    event CallAccepted(address indexed target, bytes4 indexed selector, bytes32 returnHash);

    error NotEnoughGas(uint256 left, uint256 needed);

    function probe(address target, bytes calldata data, uint256 minGas) external returns (bool ok, bytes memory ret) {
        uint256 before = gasleft();
        if (before < minGas) revert NotEnoughGas(before, minGas);
        (ok, ret) = target.call(data);
        bytes4 sel = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        if (ok) {
            emit CallAccepted(target, sel, keccak256(ret));
        } else {
            bytes4 reason;
            if (ret.length >= 4) reason = bytes4(ret);
            emit CallRefused(target, sel, reason, ret, before);
        }
    }
}
