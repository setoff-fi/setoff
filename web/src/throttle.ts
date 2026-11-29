// A polite queue for the public testnet endpoints: calls start one after another, at most `perSecond` a second, and a
// call that fails for a reason worth retrying (HTTP 429, a 5xx, a dropped connection) is retried with exponential
// back-off before the next call in the queue starts.

export interface LimiterOptions {
  perSecond: number;
  /** Retries after the first attempt. */
  retries?: number;
  /** First back-off, doubled at every retry. */
  backoffMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  retryable?: (e: unknown) => boolean;
}

export type Limited = <T>(fn: () => Promise<T>) => Promise<T>;

/** 429, 5xx, timeouts and dropped connections are worth another try; a revert or a 4xx answer is not. */
export function isTransient(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  return /\b429\b|\b5\d\d\b|too many requests|rate limit|fetch failed|network|timed? ?out|ECONNRESET|socket hang up/i.test(m);
}

export function createLimiter(o: LimiterOptions): Limited {
  const gap = 1000 / o.perSecond;
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = o.retries ?? 5;
  const backoff = o.backoffMs ?? 1000;
  const retryable = o.retryable ?? isTransient;
  let next = 0; // earliest start of the next attempt
  let chain: Promise<unknown> = Promise.resolve();

  const slot = async () => {
    const wait = next - now();
    if (wait > 0) await sleep(wait);
    next = Math.max(now(), next) + gap;
  };

  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(async () => {
      for (let attempt = 0; ; attempt++) {
        await slot();
        try {
          return await fn();
        } catch (e) {
          if (attempt >= retries || !retryable(e)) throw e;
          await sleep(backoff * 2 ** attempt);
        }
      }
    });
    chain = run.catch(() => undefined);
    return run;
  };
}

/** A small key-value cache kept in memory and, in a browser, in localStorage under one key. */
export class VerdictCache<V> {
  private map = new Map<string, V>();
  constructor(private readonly storageKey?: string) {
    const s = this.storage();
    if (!s || !storageKey) return;
    try {
      const raw = s.getItem(storageKey);
      if (raw) for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, V>)) this.map.set(k, v);
    } catch {
      // a corrupt entry is dropped
    }
  }
  private storage(): Storage | undefined {
    try {
      return typeof localStorage === "undefined" ? undefined : localStorage;
    } catch {
      return undefined;
    }
  }
  get(k: string): V | undefined {
    return this.map.get(k);
  }
  has(k: string): boolean {
    return this.map.has(k);
  }
  set(k: string, v: V): void {
    this.map.set(k, v);
    const s = this.storage();
    if (!s || !this.storageKey) return;
    try {
      s.setItem(this.storageKey, JSON.stringify(Object.fromEntries(this.map)));
    } catch {
      // storage full or disabled: the memory copy still serves this visit
    }
  }
  get size(): number {
    return this.map.size;
  }
}
