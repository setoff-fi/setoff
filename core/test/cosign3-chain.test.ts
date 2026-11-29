// cosign3 read back from the chain: two of member-a's kind-12 posts from the setoff-1 inbox (epochs 37 and 38), checked
// against every court of deployments/qorechain-diana.json. Epoch 37's names court v9 (the live court, which settles from
// epoch 37); epoch 38's names court v8, which court v9 replaced, over the same image ID the verifiers pin. So epoch 38's
// co-signatures are valid ML-DSA-87 signatures for another court, not malformed ones: NettingVerifierV4 checks them over
// court v9 and refuses them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KIND, bytesToHex, cosign3Message, hexToBytes, parseCosign3Body, parsePost, verify } from "../src/index.ts";

const vec = JSON.parse(readFileSync(new URL("./vectors/cosign3-chain.json", import.meta.url), "utf8")) as {
  posts: { epoch: number; signedCourt: string; seq: string; poster: string; payload: string; memberKey: string }[];
};
const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
const courts: string[] = Object.keys(dep).filter((k) => /^clearingCourtV\d+$/.test(k)).map((k) => String(dep[k].address).toLowerCase());
const liveImage = String(dep.nettingVerifierV4.imageId).replace(/^0x/, "");

for (const p of vec.posts) {
  test(`cosign3 of epoch ${p.epoch} (inbox seq ${p.seq}) verifies under ${p.signedCourt} only`, () => {
    const post = parsePost(hexToBytes(p.payload));
    assert.equal(post?.kind, KIND.cosign3);
    const c = parseCosign3Body(post!.body);
    assert.equal(c.member, p.poster);
    const slots = Array.from({ length: 8 }, (_, i) => c.members.slice(20 * i, 20 * i + 20));
    const C = BigInt(`0x${bytesToHex(c.commitment)}`);
    const key = hexToBytes(p.memberKey);
    const verifiesFor = courts.filter((ct) => verify(key, cosign3Message(c.statementHash, ct, C, slots, c.imageId), c.sig));
    assert.deepEqual(verifiesFor, [p.signedCourt]);
    // The image ID the member signed is the one the deployed verifiers pin: not the reason for a refusal.
    assert.equal(bytesToHex(c.imageId), liveImage);
  });
}

test("epoch 38's co-signature names a court other than the one settling epoch 38", () => {
  const settling = Object.keys(dep)
    .filter((k) => /^clearingCourtV\d+$/.test(k) && typeof dep[k].firstEpoch === "number" && dep[k].firstEpoch <= 38)
    .sort((a, b) => dep[b].firstEpoch - dep[a].firstEpoch)[0];
  // court v9 settles epochs 37-42 (court v10, live since epoch 43, does not)
  assert.equal(settling, "clearingCourtV9");
  const p38 = vec.posts.find((p) => p.epoch === 38)!;
  assert.notEqual(p38.signedCourt, String(dep[settling].address).toLowerCase());
  assert.equal(p38.signedCourt, String(dep.clearingCourtV8.address).toLowerCase());
});
