import { ROLES } from "./config.ts";

/** uqor → "12.5" (trailing zeros trimmed, up to 6 decimals). */
export function qor(uqor: bigint | number | string): string {
  const v = BigInt(uqor);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / 1_000_000n;
  const frac = (a % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "−" : ""}${w}${frac ? "." + frac : ""}`;
}

export function shortHash(h: string, n = 6): string {
  const s = h.replace(/^0x/, "");
  return s.length <= n * 2 + 1 ? s : `${s.slice(0, n)}…${s.slice(-4)}`;
}

export function shortAddr(a: string): string {
  return a.length > 16 ? `${a.slice(0, 9)}…${a.slice(-4)}` : a;
}

/** A role name for known accounts, else a short address. */
export function who(a: string): string {
  if (a.startsWith("deposit:")) return `Deposit from ${who(a.slice(8))}`;
  return ROLES[a] ?? shortAddr(a);
}

export function bytesLabel(n: number): string {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}

export function hex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function timeLabel(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function relative(iso?: string, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function percent(part: bigint, whole: bigint): string {
  if (whole === 0n) return "0%";
  return `${((Number(part) / Number(whole)) * 100).toFixed(1)}%`;
}
