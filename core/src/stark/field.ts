// The STARK field: p = 2^251 + 17·2^192 + 1 (the Stark252 prime, also Starknet's Poseidon field). p − 1 = 2^192·(2^59 + 17),
// so it has multiplicative subgroups of every power-of-two order up to 2^192, and 3 generates F_p^*.
// Arithmetic on bigint, values always reduced to [0, p).

export const P = (1n << 251n) + 17n * (1n << 192n) + 1n;
export const GENERATOR = 3n;
export const TWO_ADICITY = 192;

export const add = (a: bigint, b: bigint): bigint => {
  const c = a + b;
  return c >= P ? c - P : c;
};
export const sub = (a: bigint, b: bigint): bigint => {
  const c = a - b;
  return c < 0n ? c + P : c;
};
export const mul = (a: bigint, b: bigint): bigint => (a * b) % P;
export const neg = (a: bigint): bigint => (a === 0n ? 0n : P - a);

/** Reduces any integer (negative ones too) into the field. */
export function fe(v: bigint | number): bigint {
  const x = BigInt(v) % P;
  return x < 0n ? x + P : x;
}

export function pow(base: bigint, e: bigint): bigint {
  let r = 1n, b = base % P, x = e;
  while (x > 0n) {
    if (x & 1n) r = (r * b) % P;
    b = (b * b) % P;
    x >>= 1n;
  }
  return r;
}

export function inv(a: bigint): bigint {
  if (a === 0n) throw new RangeError("inverse of zero");
  return pow(a, P - 2n);
}

/** Montgomery batch inversion; throws on a zero. */
export function batchInv(xs: bigint[]): bigint[] {
  const n = xs.length;
  const pre = new Array<bigint>(n);
  let acc = 1n;
  for (let i = 0; i < n; i++) {
    if (xs[i] === 0n) throw new RangeError("inverse of zero");
    pre[i] = acc;
    acc = (acc * xs[i]) % P;
  }
  let t = inv(acc);
  const out = new Array<bigint>(n);
  for (let i = n - 1; i >= 0; i--) {
    out[i] = (t * pre[i]) % P;
    t = (t * xs[i]) % P;
  }
  return out;
}

/** A primitive 2^k-th root of unity: 3^((p−1)/2^k). */
export function rootOfUnity(log2n: number): bigint {
  if (log2n < 0 || log2n > TWO_ADICITY) throw new RangeError("no such root of unity");
  return pow(GENERATOR, (P - 1n) >> BigInt(log2n));
}

const log2 = (n: number): number => {
  const k = Math.log2(n);
  if (!Number.isInteger(k)) throw new RangeError(`not a power of two: ${n}`);
  return k;
};

/** In-place iterative radix-2 NTT: a[i] ← Σ_j a[j]·w^(ij), w a primitive n-th root of unity. */
function ntt(a: bigint[], w: bigint): void {
  const n = a.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [a[i], a[j]] = [a[j], a[i]];
  }
  for (let len = 2; len <= n; len <<= 1) {
    const wl = pow(w, BigInt(n / len));
    const half = len >> 1;
    const tw = new Array<bigint>(half);
    tw[0] = 1n;
    for (let k = 1; k < half; k++) tw[k] = (tw[k - 1] * wl) % P;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const u = a[i + k];
        const v = (a[i + k + half] * tw[k]) % P;
        const s = u + v;
        a[i + k] = s >= P ? s - P : s;
        const d = u - v;
        a[i + k + half] = d < 0n ? d + P : d;
      }
    }
  }
}

/** Coefficients → evaluations on shift·⟨ω_n⟩ (n = coeffs padded to `n`). */
export function evaluateOnCoset(coeffs: bigint[], n: number, shift = 1n): bigint[] {
  if (coeffs.length > n) throw new RangeError("polynomial longer than the domain");
  const a = new Array<bigint>(n).fill(0n);
  let s = 1n;
  for (let i = 0; i < coeffs.length; i++) {
    a[i] = (coeffs[i] * s) % P;
    s = (s * shift) % P;
  }
  ntt(a, rootOfUnity(log2(n)));
  return a;
}

/** Evaluations on shift·⟨ω_n⟩ → coefficients (degree < n). */
export function interpolateOnCoset(evals: bigint[], shift = 1n): bigint[] {
  const n = evals.length;
  const a = evals.slice();
  ntt(a, inv(rootOfUnity(log2(n))));
  const nInv = inv(BigInt(n));
  const sInv = inv(shift);
  let s = nInv;
  for (let i = 0; i < n; i++) {
    a[i] = (a[i] * s) % P;
    s = (s * sInv) % P;
  }
  return a;
}

/** Horner evaluation of a coefficient vector at x. */
export function evalPoly(coeffs: bigint[], x: bigint): bigint {
  let r = 0n;
  for (let i = coeffs.length - 1; i >= 0; i--) r = (r * x + coeffs[i]) % P;
  return r;
}

/** 32-byte big-endian encoding of a field element. */
export function feBytes(x: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 31, v = x; i >= 0; i--, v >>= 8n) out[i] = Number(v & 0xffn);
  return out;
}

export function bytesToBig(b: Uint8Array): bigint {
  let v = 0n;
  for (const x of b) v = (v << 8n) | BigInt(x);
  return v;
}
