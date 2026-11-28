import { describe, expect, it } from "vitest";
import type { EpochView } from "@setoff/core";
import { latestReadableRange } from "../src/pages/Inbox.tsx";

const ep = (epoch: number, openingSeq: number | undefined, readable: boolean) =>
  [BigInt(epoch), { epoch: BigInt(epoch), openingSeq: openingSeq === undefined ? undefined : BigInt(openingSeq), readable } as EpochView] as const;

describe("the member view's first range", () => {
  it("is the newest epoch the key reads, up to the next opening", () => {
    const epochs = new Map([ep(1, 1, false), ep(2, 20, true), ep(3, 40, true), ep(4, 60, false)]);
    expect(latestReadableRange({ epochs })).toEqual({ epoch: 3n, from: 40n, to: 60n });
  });

  it("runs to the end when that epoch is the last, and is undefined without a readable epoch", () => {
    expect(latestReadableRange({ epochs: new Map([ep(1, 1, false), ep(2, 20, true)]) })).toEqual({ epoch: 2n, from: 20n, to: undefined });
    expect(latestReadableRange({ epochs: new Map([ep(1, 1, false)]) })).toBeUndefined();
    expect(latestReadableRange(undefined)).toBeUndefined();
  });
});
