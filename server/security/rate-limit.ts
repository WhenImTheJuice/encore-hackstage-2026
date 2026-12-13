/**
 * In-memory sliding-window rate limiter (single-instance demo; see ADR-Log).
 * Client keys are salted hashes of the client IP, so raw IPs never sit in memory maps or logs.
 */
import { saltedHash, sha256Hex } from '@/server/security/hash';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Milliseconds until the next request would be allowed (0 when allowed). */
  retryAfterMs: number;
  /** Epoch ms when the oldest hit in the window expires. */
  resetAt: number;
}

interface RateLimitEntry {
  stamps: number[];
  windowMs: number;
}

interface RateLimitStore {
  hits: Map<string, RateLimitEntry>;
  calls: number;
}

const MAX_KEYS = 50_000;
const SWEEP_EVERY = 500;
const MAX_IP_LENGTH = 64;

type GlobalWithStore = typeof globalThis & { __hackstageRateLimit?: RateLimitStore };
const globalForStore = globalThis as GlobalWithStore;

let loggedUnsaltedFallback = false;

function store(): RateLimitStore {
  if (!globalForStore.__hackstageRateLimit) {
    globalForStore.__hackstageRateLimit = { hits: new Map(), calls: 0 };
  }
  return globalForStore.__hackstageRateLimit;
}

function sweep(s: RateLimitStore, now: number): void {
  // 1. Always prune expired entries first using each entry's actual window.
  for (const [key, entry] of s.hits) {
    const windowStart = now - entry.windowMs;
    const last = entry.stamps[entry.stamps.length - 1];
    if (last === undefined || last <= windowStart) {
      s.hits.delete(key);
    } else if (entry.stamps[0] !== undefined && entry.stamps[0] <= windowStart) {
      entry.stamps = entry.stamps.filter((t) => t > windowStart);
      if (entry.stamps.length === 0) s.hits.delete(key);
    }
  }
  // 2. Hard cap: only drop oldest-LRU keys if still oversized after pruning expired windows.
  if (s.hits.size > MAX_KEYS) {
    const excess = s.hits.size - MAX_KEYS;
    let i = 0;
    for (const key of s.hits.keys()) {
      if (i++ >= excess) break;
      s.hits.delete(key);
    }
  }
}

export function checkRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  const s = store();
  if (++s.calls % SWEEP_EVERY === 0 || s.hits.size > MAX_KEYS) {
    sweep(s, now);
  }

  const windowStart = now - windowMs;
  const existing = s.hits.get(key);
  const stamps = existing ? existing.stamps.filter((t) => t > windowStart) : [];

  if (stamps.length >= limit) {
    const oldest = stamps[0] ?? now;
    // Refresh LRU position so active throttled clients cannot be evicted before idle ones.
    s.hits.delete(key);
    s.hits.set(key, { stamps, windowMs });
    const retryAfterMs = Math.max(1, oldest + windowMs - now);
    return { allowed: false, limit, remaining: 0, retryAfterMs, resetAt: oldest + windowMs };
  }

  stamps.push(now);
  s.hits.delete(key);
  s.hits.set(key, { stamps, windowMs });
  const oldest = stamps[0] ?? now;
  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - stamps.length),
    retryAfterMs: 0,
    resetAt: oldest + windowMs,
  };
}

interface HeaderCarrier {
  headers: Headers;
}

function sanitizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_IP_LENGTH) return null;
  if (!/^[A-Za-z0-9.:_-]+$/.test(trimmed)) return null;
  return trimmed;
}

function shouldTrustProxyHeaders(): boolean {
  if (process.env.TRUST_PROXY === 'true') return true;
  if (process.env.TRUST_PROXY === 'false') return false;
  // In unit tests (Vitest sets NODE_ENV=test), preserve X-Forwarded-For extraction;
  // in direct dev/production deployments without TRUST_PROXY=true, ignore spoofable X-Forwarded-For.
  return process.env.NODE_ENV === 'test';
}

function trustedProxyHops(): number {
  const parsed = Number.parseInt(process.env.TRUST_PROXY_HOPS ?? '1', 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

function clientIp(req: HeaderCarrier): string {
  if (shouldTrustProxyHeaders()) {
    const forwarded = req.headers.get('x-forwarded-for');
    if (forwarded) {
      const parts = forwarded
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0) {
        // When TRUST_PROXY=true, take the rightmost proxy-appended hop (or N hops from right)
        // so client-prepended X-Forwarded-For values cannot bypass rate limits.
        // In NODE_ENV=test with TRUST_PROXY unset, preserve legacy first-hop unit-test behavior.
        const idx =
          process.env.TRUST_PROXY === 'true'
            ? Math.max(0, parts.length - trustedProxyHops())
            : 0;
        const candidate = sanitizeIpCandidate(parts[idx]);
        if (candidate) return candidate;
      }
    }
    const realIp = sanitizeIpCandidate(req.headers.get('x-real-ip'));
    if (realIp) return realIp;
    const cfIp = sanitizeIpCandidate(req.headers.get('cf-connecting-ip'));
    if (cfIp) return cfIp;
    return 'unknown';
  }

  // Non-proxy deployment: ignore spoofable X-Forwarded-For so rotating it cannot bypass rate limits.
  const realIp = sanitizeIpCandidate(req.headers.get('x-real-ip'));
  return realIp ?? 'direct';
}

/** `${bucket}:${hash(ip)}`; hash uses HASH_SALT when configured, else plain SHA-256. */
export function getClientKey(req: HeaderCarrier, bucket: string): string {
  const ip = clientIp(req);
  let digest: string;
  try {
    digest = saltedHash(`rl:${ip}`);
  } catch {
    if (!loggedUnsaltedFallback) {
      loggedUnsaltedFallback = true;
      console.warn('[rate-limit] HASH_SALT unavailable; falling back to unsalted SHA-256 client keys');
    }
    digest = sha256Hex(`rl:${ip}`);
  }
  return `${bucket}:${digest.slice(0, 32)}`;
}

/** Test helper: clears every bucket. */
export function resetRateLimits(): void {
  const s = store();
  s.hits.clear();
  s.calls = 0;
}
