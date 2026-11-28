# Selective disclosure: one obligation, nothing else

A member can show an auditor (a supervisor, a bank, a court) **one** obligation of an epoch, and the auditor can check,
with no key and against the chain, that it is part of the statement the members co-signed, without learning anything
about the other obligations. The statement commits to the epoch's valid obligations as
`obligationsHash = H(H(o1) | … | H(on))`; the bundle carries the one obligation, its position, and the other leaf hashes.
Each leaf hashes a signed obligation ending in a 4,627-byte ML-DSA-87 signature, so it reveals nothing and cannot be
guessed. (`core/src/disclosure.ts`, `ops/src/disclose.ts`, `docs/PROTOCOL.md` §3.10.)

Epoch 11 is a **confidential** epoch (no published reader). member-b discloses obligation 2 of 5:

```
$ npm run disclose -- check ../evidence/disclosure/epoch-11-obligation-2.json
  ✓ operatorSignature          the statement, signed ML-DSA-87 by the rollup's creator (key from the PQC registry)
  ✓ debtorSignature            the obligation, signed ML-DSA-87 by its debtor (key from the PQC registry)
  ✓ leafMatches                H(obligation) is leaf 2
  ✓ commitmentMatches          H(leaves) is the statement's obligationsHash, and there are `count` leaves
  ✓ sameEpoch
  ✓ statement bb44a2a65a72… posted on setoff-1 by the operator
  ✓ co-signed on chain by 1/1 debtors of the epoch
  disclosed: epoch 11, qor1rega5kee… owes qor1hzlg85ct… 0.3 QOR, "Interchange and scheme fees, cycle 11 (437 payments)";
  the other 4 obligations stay sealed
VALID disclosure
```

The tampered copy (`epoch-11-obligation-2.tampered.json`, one character of the obligation changed) fails the debtor
signature and the leaf check: `INVALID disclosure`. Disclosing this obligation is deliberate; the other four obligations
of epoch 11 remain readable only by its members.
