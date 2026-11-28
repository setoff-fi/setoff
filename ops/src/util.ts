export function base64ToBytesSafe(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, "base64"));
}

export const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function hex(b: Uint8Array): string {
  return Buffer.from(b).toString("hex");
}
