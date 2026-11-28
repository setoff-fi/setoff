import { describe, expect, it } from "vitest";
import { isLoopback, redact, sameLocalOrigin } from "../scripts/demo-runner.ts";

describe("the live demo runner's guards", () => {
  it("keeps the demo's own lines intact", () => {
    const lines = [
      "15:53:43 operator posted EPOCH_OPEN 4 (4948 B) 8CB4A8EC62040610E5FAAA05AA187A32109DCE38B328AFB9CE8F183A22EFA846",
      "15:54:34 ── member-a recomputes the plan from the sealed obligations and co-signs",
      "15:55:08 an outsider replaying the same inbox sees 5 sealed posts and 0 readable obligations",
      "15:54:40 member-a posted COSIGN 4 (7e54f78ebac8…) (4684 B) BA9B60F306FAC95591D9930FD2A3BB812074F97BABDAADC1057027CC913395CF",
    ];
    for (const l of lines) expect(redact(l)).toBe(l);
  });

  it("removes anything shaped like a mnemonic or a raw key", () => {
    const words = "abandon ability able about above absent absorb abstract absurd abuse access accident";
    expect(redact(`seed: ${words}`)).toBe("seed: [redacted]");
    expect(redact(`key ${"ab".repeat(32)}`)).toBe("key [redacted]");
    expect(redact(`pk 0x${"Cd".repeat(32)}`)).toBe("pk [redacted]");
  });

  it("lets only a same-origin localhost page start a run", () => {
    expect(sameLocalOrigin("localhost:5199", "http://localhost:5199")).toBe(true);
    expect(sameLocalOrigin("127.0.0.1:5199", "http://127.0.0.1:5199")).toBe(true);
    expect(sameLocalOrigin("localhost:5199", "https://evil.example")).toBe(false);
    expect(sameLocalOrigin("localhost:5199", undefined)).toBe(false);
    expect(sameLocalOrigin("evil.example:5199", "http://evil.example:5199")).toBe(false);
    expect(sameLocalOrigin("localhost:5199", "http://localhost:5200")).toBe(false);
    expect(sameLocalOrigin("localhost:5199", "not a url")).toBe(false);
  });

  it("accepts loopback sockets only", () => {
    expect(isLoopback("127.0.0.1")).toBe(true);
    expect(isLoopback("::1")).toBe(true);
    expect(isLoopback("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopback("192.168.1.20")).toBe(false);
    expect(isLoopback(undefined)).toBe(false);
  });
});
