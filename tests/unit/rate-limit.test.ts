import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkRateLimit, getClientKey, resetRateLimits } from '@/server/security/rate-limit';

const T0 = new Date('2026-12-12T10:00:00.000Z');

describe('checkRateLimit (sliding window)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    resetRateLimits();
  });

  afterEach(() => {
    resetRateLimits();
    vi.useRealTimers();
  });

  it('allows requests under the limit and decrements remaining', () => {
    const r1 = checkRateLimit('votes:abc', 3, 60_000);
    const r2 = checkRateLimit('votes:abc', 3, 60_000);
    expect(r1).toMatchObject({ allowed: true, limit: 3, remaining: 2, retryAfterMs: 0 });
    expect(r2).toMatchObject({ allowed: true, remaining: 1 });
    expect(r1.resetAt).toBe(T0.getTime() + 60_000);
  });

  it('blocks once the window is exhausted and reports retryAfterMs', () => {
    for (let i = 0; i < 3; i += 1) expect(checkRateLimit('k', 3, 60_000).allowed).toBe(true);
    vi.advanceTimersByTime(10_000);
    const blocked = checkRateLimit('k', 3, 60_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterMs).toBe(50_000);
    expect(blocked.resetAt).toBe(T0.getTime() + 60_000);
  });

  it('blocked attempts are not counted as hits', () => {
    for (let i = 0; i < 2; i += 1) checkRateLimit('k', 2, 1_000);
    for (let i = 0; i < 5; i += 1) expect(checkRateLimit('k', 2, 1_000).allowed).toBe(false);
    vi.advanceTimersByTime(1_001);
    expect(checkRateLimit('k', 2, 1_000).allowed).toBe(true);
  });

  it('slides: old hits expire and capacity returns', () => {
    checkRateLimit('k', 2, 1_000);
    vi.advanceTimersByTime(600);
    checkRateLimit('k', 2, 1_000);
    expect(checkRateLimit('k', 2, 1_000).allowed).toBe(false);
    vi.advanceTimersByTime(401);
    const r = checkRateLimit('k', 2, 1_000);
    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(0);
  });

  it('keeps buckets independent', () => {
    checkRateLimit('votes:ip1', 1, 60_000);
    expect(checkRateLimit('votes:ip1', 1, 60_000).allowed).toBe(false);
    expect(checkRateLimit('votes:ip2', 1, 60_000).allowed).toBe(true);
    expect(checkRateLimit('uploads:ip1', 1, 60_000).allowed).toBe(true);
  });

  it('resetRateLimits() clears every bucket', () => {
    checkRateLimit('a', 1, 60_000);
    checkRateLimit('b', 1, 60_000);
    expect(checkRateLimit('a', 1, 60_000).allowed).toBe(false);
    resetRateLimits();
    expect(checkRateLimit('a', 1, 60_000).allowed).toBe(true);
    expect(checkRateLimit('b', 1, 60_000).allowed).toBe(true);
  });
});

describe('getClientKey', () => {
  const carrier = (headers: Record<string, string>) => ({ headers: new Headers(headers) });

  it('never embeds the raw IP and namespaces by bucket', () => {
    const key = getClientKey(carrier({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }), 'votes');
    expect(key.startsWith('votes:')).toBe(true);
    expect(key).not.toContain('203.0.113.7');
    expect(key.split(':')[1]).toMatch(/^[a-f0-9]{32}$/);
  });

  it('uses the first forwarded hop; different IPs map to different keys', () => {
    const a = getClientKey(carrier({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }), 'votes');
    const b = getClientKey(carrier({ 'x-forwarded-for': '203.0.113.7' }), 'votes');
    const c = getClientKey(carrier({ 'x-forwarded-for': '198.51.100.9' }), 'votes');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
