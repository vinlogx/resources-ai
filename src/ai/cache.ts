// In-memory response cache (per process) for prompts that opt in with `cache_ttl`.
// Same task + same input + same provider chain = same answer, served instantly instead of
// another 10-20s web-research call. Concurrent identical requests share one upstream call.
import { config } from "../config";

interface Entry<T> {
  value: T;
  expires: number;
}

const entries = new Map<string, Entry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();

/** "7d", "24h", "30m", "45s" or plain seconds -> milliseconds (undefined if invalid/empty). */
export function parseTtl(raw: string | undefined): number | undefined {
  const m = /^(\d+)\s*([dhms]?)$/i.exec((raw ?? "").trim());
  if (!m) return undefined;
  const unit = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, "": 1000 }[m[2].toLowerCase() as "d"];
  const ms = Number(m[1]) * unit;
  return ms > 0 ? ms : undefined;
}

function get<T>(key: string): T | undefined {
  const hit = entries.get(key);
  if (!hit) return undefined;
  if (hit.expires <= Date.now()) {
    entries.delete(key);
    return undefined;
  }
  // Refresh recency (Map keeps insertion order, oldest first)
  entries.delete(key);
  entries.set(key, hit);
  return hit.value as T;
}

function set<T>(key: string, value: T, ttlMs: number) {
  entries.set(key, { value, expires: Date.now() + ttlMs });
  while (entries.size > config.ai.cacheMaxEntries) {
    entries.delete(entries.keys().next().value!);
  }
}

/** Returns the cached value, or runs `produce` once (shared by concurrent callers) and caches success. */
export async function cached<T>(key: string, ttlMs: number | undefined, produce: () => Promise<T>): Promise<{ value: T; hit: boolean }> {
  if (!ttlMs || config.ai.cacheMaxEntries === 0) return { value: await produce(), hit: false };

  const hit = get<T>(key);
  if (hit !== undefined) return { value: hit, hit: true };

  const pending = inFlight.get(key) as Promise<T> | undefined;
  if (pending) return { value: await pending, hit: true };

  const p = produce();
  inFlight.set(key, p);
  try {
    const value = await p;
    set(key, value, ttlMs);
    return { value, hit: false };
  } finally {
    inFlight.delete(key);
  }
}
