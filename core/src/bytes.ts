// Byte helpers for the Setoff wire format (docs/PROTOCOL.md §2): big-endian integers, str8, 20-byte addresses.
import { sha256 as nobleSha256 } from "@noble/hashes/sha2";
import { bech32ToHex, hexToBech32 } from "@qorechain/sdk";

export const enc = new TextEncoder();
export const dec = new TextDecoder("utf-8", { fatal: true });

export function sha256(data: Uint8Array): Uint8Array {
  return nobleSha256(data);
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function u8(v: number): Uint8Array {
  if (!Number.isInteger(v) || v < 0 || v > 0xff) throw new RangeError(`u8 out of range: ${v}`);
  return Uint8Array.of(v);
}

export function u32(v: number): Uint8Array {
  if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new RangeError(`u32 out of range: ${v}`);
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v);
  return b;
}

export function u64(v: bigint | number): Uint8Array {
  const n = BigInt(v);
  if (n < 0n || n > 0xffffffffffffffffn) throw new RangeError(`u64 out of range: ${v}`);
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n);
  return b;
}

export function str8(s: string): Uint8Array {
  const b = enc.encode(s);
  if (b.length > 0xff) throw new RangeError("string longer than 255 bytes");
  return concat(u8(b.length), b);
}

/** A `qor1…` (or `0x…`) address as its 20 bytes. */
export function addr(a: string): Uint8Array {
  const hex = a.startsWith("0x") ? a.slice(2) : bech32ToHex(a).replace(/^0x/, "");
  const b = hexToBytes(hex);
  if (b.length !== 20) throw new Error(`not a 20-byte address: ${a}`);
  return b;
}

export function qorAddress(b: Uint8Array): string {
  return hexToBech32(bytesToHex(b), "qor");
}

export function evmAddress(a: string): `0x${string}` {
  return `0x${bytesToHex(addr(a))}`;
}

export function bytesToHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function hexToBytes(h: string): Uint8Array {
  const s = h.startsWith("0x") ? h.slice(2) : h;
  if (s.length % 2 !== 0 || /[^0-9a-fA-F]/.test(s)) throw new Error("bad hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/** Sequential reader that throws on any short read; `done()` asserts nothing is left. */
export class Reader {
  private o = 0;
  constructor(private readonly b: Uint8Array) {}
  get offset(): number {
    return this.o;
  }
  get remaining(): number {
    return this.b.length - this.o;
  }
  bytes(n: number): Uint8Array {
    if (n < 0 || this.o + n > this.b.length) throw new Error("short read");
    const out = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  rest(): Uint8Array {
    return this.bytes(this.remaining);
  }
  u8(): number {
    return this.bytes(1)[0];
  }
  u32(): number {
    const b = this.bytes(4);
    return new DataView(b.buffer, b.byteOffset, 4).getUint32(0);
  }
  u64(): bigint {
    const b = this.bytes(8);
    return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0);
  }
  str8(): string {
    return dec.decode(this.bytes(this.u8()));
  }
  addr(): string {
    return qorAddress(this.bytes(20));
  }
  expect(prefix: Uint8Array, what: string): void {
    if (!equalBytes(this.bytes(prefix.length), prefix)) throw new Error(`not a ${what}`);
  }
  done(what: string): void {
    if (this.remaining !== 0) throw new Error(`trailing bytes after ${what}`);
  }
}
