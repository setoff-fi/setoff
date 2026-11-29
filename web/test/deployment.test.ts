// The app's view of the deployment comes from deployments/qorechain-diana.json, and the co-signature verdict of the epochs
// page is checked against real chain data: two cosign3 posts of member-a (epochs 37 and 38, core/test/vectors).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KIND, bytesToHex, cosign3Message, hexToBytes, parseCosign3Body, parsePost, verify, type Cosign } from "@setoff/core";
import { COSIGN_COURT, EARLIER_COURTS } from "../src/config.ts";
import { COURTS, courtSummary } from "../src/court.ts";
import { cosignVerdict } from "../src/cosign.ts";
import { DEPLOYED_COURTS, LIVE_COURT, LIVE_VERIFIER, courtOfEpoch, cosignFormOf, verifierByVersion } from "../src/deployment.ts";

const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
const vec = JSON.parse(readFileSync(new URL("../../core/test/vectors/cosign3-chain.json", import.meta.url), "utf8")) as {
  posts: { epoch: number; signedCourt: string; seq: string; poster: string; payload: string; memberKey: string }[];
};
const courtKeys = Object.keys(dep).filter((k) => /^clearingCourtV\d+$/.test(k));

describe("the deployment the app reads", () => {
  it("takes the live court from `clearingCourt` and lists every other court as history", () => {
    expect(LIVE_COURT.address).toBe(dep.clearingCourt.toLowerCase());
    const key = courtKeys.find((k) => dep[k].address.toLowerCase() === dep.clearingCourt.toLowerCase())!;
    expect(LIVE_COURT.name).toBe(`v${key.slice("clearingCourtV".length)}`);
    expect(DEPLOYED_COURTS.length).toBe(courtKeys.length);
    expect(COURTS.filter((c) => c.live).map((c) => c.address)).toEqual([LIVE_COURT.address]);
    expect(COURTS[0].live).toBe(true); // newest first
  });

  it("pairs the live court with the verifier that names it", () => {
    const key = Object.keys(dep).find((k) => /^nettingVerifier(V\d+)?$/.test(k) && dep[k].court?.toLowerCase() === dep.clearingCourt.toLowerCase())!;
    expect(LIVE_VERIFIER?.address).toBe(dep[key].address.toLowerCase());
    expect(LIVE_VERIFIER?.queries).toBe(dep[key].starkParams.queries);
  });

  it("co-signatures name the live court and are read for every earlier court", () => {
    expect(COSIGN_COURT).toBe(dep.clearingCourt.toLowerCase());
    expect(new Set([COSIGN_COURT, ...EARLIER_COURTS])).toEqual(new Set(courtKeys.map((k) => dep[k].address.toLowerCase())));
  });

  it("knows each verifier's co-signature form: none for v1, cosign2 for four slots, cosign3 for eight", () => {
    expect(cosignFormOf(1)).toBeUndefined();
    expect(cosignFormOf(2)).toBe("cosign2");
    expect(cosignFormOf(3)).toBe("cosign3");
    expect(cosignFormOf(4)).toBe("cosign3");
    expect(verifierByVersion(4)?.queries).toBe(dep.nettingVerifierV4.starkParams.queries);
    expect(verifierByVersion(4)?.saltedLeaves).toBe(true);
  });

  it("finds the court settling an epoch from the firstEpoch fields", () => {
    expect(courtOfEpoch(dep.clearingCourtV9.firstEpoch)?.address).toBe(dep.clearingCourtV9.address.toLowerCase());
    expect(courtOfEpoch(dep.clearingCourtV9.firstEpoch - 1)?.address).toBe(dep.clearingCourtV8.address.toLowerCase());
    expect(courtOfEpoch(dep.clearingCourtV7.firstEpoch)?.address).toBe(dep.clearingCourtV7.address.toLowerCase());
  });

  it("summarises a proof-gated court from its verifier's parameters", () => {
    const s = courtSummary(LIVE_COURT);
    expect(s).toContain(`Settles epochs from ${LIVE_COURT.firstEpoch}`);
    expect(s).toContain(LIVE_VERIFIER!.name);
    expect(s).toContain(`${LIVE_VERIFIER!.queries}`);
    const v7 = DEPLOYED_COURTS.find((c) => c.name === "v7")!;
    expect(courtSummary(v7)).toContain(`Settled epochs ${dep.clearingCourtV7.firstEpoch}–${dep.clearingCourtV7.lastEpoch}`);
  });
});

describe("co-signatures from the chain (epochs 37 and 38)", () => {
  // What core's replay does for a kind-12 post: verify it under each court the app passes it.
  const asReplay = (p: (typeof vec.posts)[number]): Cosign => {
    const c = parseCosign3Body(parsePost(hexToBytes(p.payload))!.body);
    const slots = Array.from({ length: 8 }, (_, i) => c.members.slice(20 * i, 20 * i + 20));
    const C = BigInt(`0x${bytesToHex(c.commitment)}`);
    const court = [COSIGN_COURT, ...EARLIER_COURTS].find((ct) => verify(hexToBytes(p.memberKey), cosign3Message(c.statementHash, ct, C, slots, c.imageId), c.sig));
    return { seq: BigInt(p.seq), valid: !!court, statementHash: bytesToHex(c.statementHash), sig: c.sig, form: "cosign3", court, imageId: bytesToHex(c.imageId) };
  };

  it("both are kind-12 posts", () => {
    for (const p of vec.posts) expect(parsePost(hexToBytes(p.payload))?.kind).toBe(KIND.cosign3);
  });

  it("epoch 37's co-signature is valid for court v9, the court settling it", () => {
    const p = vec.posts.find((x) => x.epoch === 37)!;
    const c = asReplay(p);
    expect(c.valid).toBe(true);
    expect(c.court).toBe(p.signedCourt);
    const v = cosignVerdict(c, 37);
    expect(v.ok).toBe(true);
    expect(v.label).toBe("ML-DSA-87 valid cosign3 for court v9");
  });

  it("epoch 38's is a valid signature for court v8, not court v9: labelled as such, not 'Invalid signature'", () => {
    const p = vec.posts.find((x) => x.epoch === 38)!;
    const c = asReplay(p);
    expect(c.valid).toBe(true);
    expect(c.court).toBe(p.signedCourt);
    expect(c.imageId).toBe(dep.nettingVerifierV4.imageId.replace(/^0x/, "")); // the image ID is the pinned one
    const v = cosignVerdict(c, 38);
    expect(v.ok).toBe(false);
    expect(v.label).toBe("Co-signed for court v8, not court v9: proof refused");
    expect(v.detail).toContain("NettingVerifierV4");
  });

  it("a co-signature over another image ID is named as such", () => {
    const c = asReplay(vec.posts.find((x) => x.epoch === 37)!);
    expect(cosignVerdict({ ...c, imageId: "2c".repeat(32) }, 37).label).toBe("Co-signed another image ID: proof refused");
  });

  it("a signature no court verifies stays an invalid signature", () => {
    const c = asReplay(vec.posts.find((x) => x.epoch === 37)!);
    expect(cosignVerdict({ ...c, valid: false, court: undefined }, 37)).toMatchObject({ ok: false, label: "Invalid signature" });
  });
});
