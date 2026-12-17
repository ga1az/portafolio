/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { APIContext } from "astro";
import {
  DAILY_HLL_TTL_SECONDS,
  LocalMetricsStore,
  MAX_BODY_BYTES,
  MAX_PATH_LENGTH,
  MAX_SESSIONS_PER_IP,
  MAX_VISIBLE_PEERS,
  PRESENCE_STALE_MS,
  UpstashMetricsStore,
  WINDOWS_CACHE_TTL_SECONDS,
  checkAndTrackIpSession,
  extractClientIp,
  extractCountry,
  getMetricsStore,
  hashVisitorIp,
  isAllowedOrigin,
  isBotUserAgent,
  parseMetricsPostBody,
  parseSeedOffset,
  releaseIpSession,
  resetIpSessionGuardForTests,
  resetMetricsStoreForTests,
  resolveUpstashConfig,
  sanitizePath,
  setMetricsStoreForTests,
  type MetricsSnapshot,
  type MetricsStore,
  type UpstashPipelineLike,
  type UpstashRedisLike,
} from "../src/libs/metrics";
import { GET, POST } from "../src/pages/api/metrics";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const BASE_TIME = Date.UTC(2026, 5, 15, 12, 0, 0); // 2026-06-15T12:00:00Z
const REAL_BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * Faithful in-memory Upstash Redis mock supporting HyperLogLogs, Sorted Sets,
 * Hashes, String keys with EX TTL, Lua eval, automatic JSON deserialization
 * (matching `@upstash/redis@1.41.1` behavior, including `hmget` returning
 * `(string | null)[]` when `autoDeserialize === false`), and pipelines.
 */
class MockUpstashRedis implements UpstashRedisLike {
  readonly hlls = new Map<string, Set<string>>();
  readonly zsets = new Map<string, Map<string, number>>();
  readonly hashes = new Map<string, Map<string, string>>();
  readonly strings = new Map<string, { value: string; expiresAt: number | null }>();
  readonly ttls = new Map<string, number>();

  /** Optional hooks for latency, variance, write-tracking, and error injection. */
  delayMs = 0;
  autoDeserialize = true;
  failSet = false;
  pfcountOverride?: (keys: string[], exact: number) => number;
  pfcountCalls: string[][] = [];
  writeOps: string[] = [];
  currentClockMs = BASE_TIME;

  private async maybeDelay(): Promise<void> {
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
  }

  private maybeDeserialize(raw: string): unknown {
    if (!this.autoDeserialize) return raw;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }

  private isExpired(key: string): boolean {
    const entry = this.strings.get(key);
    if (!entry) return false;
    if (entry.expiresAt !== null && this.currentClockMs >= entry.expiresAt) {
      this.strings.delete(key);
      return true;
    }
    return false;
  }

  private parseScoreBound(bound: number | string): {
    value: number;
    exclusive: boolean;
  } {
    if (typeof bound === "number") {
      return { value: bound, exclusive: false };
    }
    if (bound === "-inf") return { value: -Infinity, exclusive: false };
    if (bound === "+inf") return { value: Infinity, exclusive: false };
    if (bound.startsWith("(")) {
      return { value: Number(bound.slice(1)), exclusive: true };
    }
    return { value: Number(bound), exclusive: false };
  }

  private matchesScoreRange(
    score: number,
    low: { value: number; exclusive: boolean },
    high: { value: number; exclusive: boolean },
  ): boolean {
    const aboveLow = low.exclusive ? score > low.value : score >= low.value;
    const belowHigh = high.exclusive ? score < high.value : score <= high.value;
    return aboveLow && belowHigh;
  }

  async pfadd(key: string, ...elements: string[]): Promise<number> {
    await this.maybeDelay();
    this.writeOps.push(`PFADD ${key}`);
    let set = this.hlls.get(key);
    if (!set) {
      set = new Set<string>();
      this.hlls.set(key, set);
    }
    let changed = 0;
    for (const el of elements) {
      if (!set.has(el)) {
        set.add(el);
        changed = 1;
      }
    }
    return changed;
  }

  async pfcount(key: string, ...keys: string[]): Promise<number> {
    await this.maybeDelay();
    const allKeys = [key, ...keys];
    this.pfcountCalls.push(allKeys);
    const union = new Set<string>();
    for (const k of allKeys) {
      const set = this.hlls.get(k);
      if (!set) continue;
      for (const el of set) union.add(el);
    }
    const exact = union.size;
    return this.pfcountOverride ? this.pfcountOverride(allKeys, exact) : exact;
  }

  async expire(key: string, seconds: number): Promise<0 | 1> {
    await this.maybeDelay();
    this.writeOps.push(`EXPIRE ${key}`);
    this.ttls.set(key, seconds);
    return 1;
  }

  async zadd(
    key: string,
    scoreMember: { score: number; member: string },
  ): Promise<number> {
    await this.maybeDelay();
    this.writeOps.push(`ZADD ${key}`);
    let zset = this.zsets.get(key);
    if (!zset) {
      zset = new Map<string, number>();
      this.zsets.set(key, zset);
    }
    const existed = zset.has(scoreMember.member);
    zset.set(scoreMember.member, scoreMember.score);
    return existed ? 0 : 1;
  }

  async zrem(key: string, ...members: string[]): Promise<number> {
    await this.maybeDelay();
    this.writeOps.push(`ZREM ${key}`);
    const zset = this.zsets.get(key);
    if (!zset) return 0;
    let removed = 0;
    for (const m of members) {
      if (zset.delete(m)) removed++;
    }
    return removed;
  }

  async zcount(
    key: string,
    min: number | string,
    max: number | string,
  ): Promise<number> {
    await this.maybeDelay();
    const zset = this.zsets.get(key);
    if (!zset) return 0;
    const low = this.parseScoreBound(min);
    const high = this.parseScoreBound(max);
    let count = 0;
    for (const score of zset.values()) {
      if (this.matchesScoreRange(score, low, high)) count++;
    }
    return count;
  }

  async zrange<TData extends unknown[] = unknown[]>(
    key: string,
    min: number | string,
    max: number | string,
    opts?: { rev?: boolean; byScore?: true; offset?: number; count?: number },
  ): Promise<TData> {
    await this.maybeDelay();
    const zset = this.zsets.get(key);
    if (!zset) return [] as unknown as TData;

    const entries = Array.from(zset.entries()).sort((a, b) => {
      if (a[1] !== b[1]) return a[1] - b[1];
      return a[0].localeCompare(b[0]);
    });

    if (opts?.byScore) {
      // Redis ZRANGE with BYSCORE + REV takes (max, min) order.
      const low = this.parseScoreBound(opts.rev ? max : min);
      const high = this.parseScoreBound(opts.rev ? min : max);
      const filtered = entries.filter(([, score]) =>
        this.matchesScoreRange(score, low, high),
      );
      if (opts.rev) filtered.reverse();
      const offset = opts.offset ?? 0;
      const count = opts.count ?? filtered.length;
      const sliced = filtered.slice(offset, offset + count).map(([m]) => m);
      return sliced as unknown as TData;
    }

    if (opts?.rev) {
      entries.reverse();
    }

    const numMin = Number(min);
    const numMax = Number(max);
    const start = numMin < 0 ? Math.max(0, entries.length + numMin) : numMin;
    const stop = numMax < 0 ? entries.length + numMax : numMax;
    if (start > stop || start >= entries.length) {
      return [] as unknown as TData;
    }
    return entries.slice(start, stop + 1).map(([m]) => m) as unknown as TData;
  }

  async zscore(key: string, member: string): Promise<number | null> {
    await this.maybeDelay();
    const score = this.zsets.get(key)?.get(member);
    return score === undefined ? null : score;
  }

  async hmget<TData extends Record<string, unknown> = Record<string, unknown>>(
    key: string,
    ...fields: string[]
  ): Promise<TData | (string | null)[] | null> {
    await this.maybeDelay();
    const hash = this.hashes.get(key);

    if (!this.autoDeserialize) {
      return fields.map((field) => hash?.get(field) ?? null);
    }

    if (!hash) return null;
    const out: Record<string, unknown> = {};
    let anyFound = false;
    for (const field of fields) {
      const val = hash.get(field);
      if (val !== undefined) {
        out[field] = this.maybeDeserialize(val);
        anyFound = true;
      } else {
        out[field] = null;
      }
    }
    return anyFound ? (out as TData) : null;
  }

  async hdel(key: string, ...fields: string[]): Promise<number> {
    await this.maybeDelay();
    this.writeOps.push(`HDEL ${key}`);
    const hash = this.hashes.get(key);
    if (!hash) return 0;
    let deleted = 0;
    for (const field of fields) {
      if (hash.delete(field)) deleted++;
    }
    return deleted;
  }

  async get<TData = unknown>(key: string): Promise<TData | null> {
    await this.maybeDelay();
    if (this.isExpired(key)) return null;
    const entry = this.strings.get(key);
    if (!entry) return null;
    return this.maybeDeserialize(entry.value) as TData;
  }

  async set(key: string, value: string, opts?: { ex: number }): Promise<"OK"> {
    await this.maybeDelay();
    this.writeOps.push(`SET ${key}`);
    if (this.failSet) {
      throw new Error("Simulated Redis SET timeout");
    }
    const expiresAt = opts?.ex ? this.currentClockMs + opts.ex * 1000 : null;
    this.strings.set(key, { value, expiresAt });
    if (opts?.ex) {
      this.ttls.set(key, opts.ex);
    }
    return "OK";
  }

  async eval<TArgs extends unknown[] = unknown[], TData = unknown>(
    _script: string,
    keys: string[],
    args: TArgs,
  ): Promise<TData> {
    await this.maybeDelay();
    this.writeOps.push(`EVAL ${keys.join(",")}`);

    const [onlineKey, metaKey] = keys;
    const sessionId = String(args[0]);
    const now = Number(args[1]);
    const cutoff = Number(args[2]);
    const path = String(args[3]);
    const countryRaw = String(args[4]);
    const ttlSec = Number(args[5]);
    const maxPrune = Number(args[6]);
    const maxPeers = Number(args[7]);

    let zset = this.zsets.get(onlineKey!);
    if (!zset) {
      zset = new Map<string, number>();
      this.zsets.set(onlineKey!, zset);
    }
    let hash = this.hashes.get(metaKey!);
    if (!hash) {
      hash = new Map<string, string>();
      this.hashes.set(metaKey!, hash);
    }

    // 1. Prune up to maxPrune stale IDs (score <= cutoff) from BOTH zset and hash
    const staleEntries = Array.from(zset.entries())
      .filter(([, score]) => score <= cutoff)
      .sort((a, b) => (a[1] !== b[1] ? a[1] - b[1] : a[0].localeCompare(b[0])))
      .slice(0, maxPrune);

    for (const [staleId] of staleEntries) {
      zset.delete(staleId);
      hash.delete(staleId);
    }

    // 2. Preserve joinedAt if sessionId is still active (score > cutoff)
    let joinedAt = now;
    const existingScore = zset.get(sessionId);
    if (existingScore !== undefined && existingScore > cutoff) {
      const existingRaw = hash.get(sessionId);
      if (existingRaw) {
        try {
          const decoded = JSON.parse(existingRaw) as { j?: unknown };
          if (typeof decoded.j === "number" && Number.isFinite(decoded.j)) {
            joinedAt = decoded.j;
          }
        } catch {
          // ignore malformed stored meta
        }
      }
    }

    // 3. Upsert ZSET + HASH
    const metaJson = JSON.stringify({
      p: path,
      c: countryRaw === "" ? null : countryRaw,
      j: joinedAt,
    });
    zset.set(sessionId, now);
    hash.set(sessionId, metaJson);

    // 4. Refresh TTLs on both presence keys
    this.ttls.set(onlineKey!, ttlSec);
    this.ttls.set(metaKey!, ttlSec);

    // 5. Compute live active count & top active peer IDs (score > cutoff)
    const activeEntries = Array.from(zset.entries())
      .filter(([, score]) => score > cutoff)
      .sort((a, b) => (a[1] !== b[1] ? b[1] - a[1] : b[0].localeCompare(a[0])));

    const onlineCount = activeEntries.length;
    const topPeers = activeEntries.slice(0, maxPeers).map(([id]) => id);

    return [onlineCount, joinedAt, ...topPeers] as unknown as TData;
  }

  pipeline(): UpstashPipelineLike {
    const ops: Array<() => Promise<unknown>> = [];
    const self = this;

    const pipe: UpstashPipelineLike = {
      pfadd(key, ...elements) {
        ops.push(() => self.pfadd(key, ...elements));
        return pipe;
      },
      pfcount(key, ...keys) {
        ops.push(() => self.pfcount(key, ...keys));
        return pipe;
      },
      expire(key, seconds) {
        ops.push(() => self.expire(key, seconds));
        return pipe;
      },
      zrem(key, ...members) {
        ops.push(() => self.zrem(key, ...members));
        return pipe;
      },
      zrange(key, min, max, opts) {
        ops.push(() => self.zrange(key, min, max, opts));
        return pipe;
      },
      zcount(key, min, max) {
        ops.push(() => self.zcount(key, min, max));
        return pipe;
      },
      zscore(key, member) {
        ops.push(() => self.zscore(key, member));
        return pipe;
      },
      hdel(key, ...fields) {
        ops.push(() => self.hdel(key, ...fields));
        return pipe;
      },
      get(key) {
        ops.push(() => self.get(key));
        return pipe;
      },
      eval(script, keys, args) {
        ops.push(() => self.eval(script, keys, args));
        return pipe;
      },
      async exec() {
        const results: unknown[] = [];
        for (const op of ops) {
          results.push(await op());
        }
        return results;
      },
    };

    return pipe;
  }
}

function makeApiContext(request: Request, clientAddress = "198.51.100.42"): APIContext {
  return {
    request,
    url: new URL(request.url),
    clientAddress,
  } as unknown as APIContext;
}

describe("security.ts", () => {
  test("isBotUserAgent distinguishes real browsers from bots, clients, and empty UAs", () => {
    const realBrowsers = [
      REAL_BROWSER_UA,
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
    ];

    for (const ua of realBrowsers) {
      expect(isBotUserAgent(ua)).toBe(false);
    }

    const bots = [
      null,
      "",
      "   ",
      "short",
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.0)",
      "ClaudeBot/1.0; +claudebot@anthropic.com",
      "anthropic-ai/1.0",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/129.0.0.0 Safari/537.36",
      "Puppeteer/22.0.0",
      "Playwright/1.48.0",
      "Mozilla/5.0 (Linux; Android 11; moto g power) AppleWebKit/537.36 Chrome-Lighthouse",
      "curl/8.7.1",
      "Wget/1.21.4",
      "python-requests/2.32.3",
      "Go-http-client/2.0",
      "axios/1.7.7",
      "undici",
      "node-fetch/3.3.2",
      "facebookexternalhit/1.1",
      "Twitterbot/1.0",
      "LinkedInBot/1.0",
      "Slackbot-LinkExpanding 1.0",
      "WhatsApp/2.24.1",
      "TelegramBot (like TwitterBot)",
      "Discordbot/2.0",
      "Vercel-Screenshot/1.0",
      "UptimeRobot/2.0",
      "SemrushBot/7~bl",
      "AhrefsBot/7.0",
      "Bytespider",
    ];

    for (const ua of bots) {
      expect(isBotUserAgent(ua)).toBe(true);
    }
  });

  test("extractClientIp trusts x-real-ip/first x-forwarded-for token on Vercel and prefers clientAddress otherwise", () => {
    const prevVercel = process.env.VERCEL;
    try {
      // Non-Vercel: prefers clientAddress first
      delete process.env.VERCEL;
      const reqHeaders = new Request("https://ga1az.dev/api/metrics", {
        headers: {
          "x-forwarded-for": "203.0.113.10, 10.0.0.1",
          "x-real-ip": "198.51.100.7",
        },
      });
      expect(extractClientIp(reqHeaders, "192.0.2.9")).toBe("192.0.2.9");
      expect(extractClientIp(reqHeaders)).toBe("198.51.100.7");

      // Vercel edge: prefers x-real-ip -> first comma token of x-forwarded-for -> clientAddress
      process.env.VERCEL = "1";
      expect(extractClientIp(reqHeaders, "192.0.2.9")).toBe("198.51.100.7");

      const reqXffOnly = new Request("https://ga1az.dev/api/metrics", {
        headers: {
          "x-forwarded-for": "203.0.113.10, 10.0.0.1",
        },
      });
      expect(extractClientIp(reqXffOnly, "192.0.2.9")).toBe("203.0.113.10");

      const reqXffPort = new Request("https://ga1az.dev/api/metrics", {
        headers: {
          "x-forwarded-for": "203.0.113.55:54321, 10.0.0.1",
        },
      });
      expect(extractClientIp(reqXffPort)).toBe("203.0.113.55");

      const reqXffBracketedIpv6 = new Request("https://ga1az.dev/api/metrics", {
        headers: {
          "x-forwarded-for": "[2001:db8::1]:443, 10.0.0.1",
        },
      });
      expect(extractClientIp(reqXffBracketedIpv6)).toBe("2001:db8::1");

      // Oversized x-forwarded-for first token is capped at 256 chars and rejected safely
      const reqHugeXff = new Request("https://ga1az.dev/api/metrics", {
        headers: {
          "x-forwarded-for": `${"a".repeat(300)}, 203.0.113.99`,
        },
      });
      expect(extractClientIp(reqHugeXff, "192.0.2.44")).toBe("192.0.2.44");

      const reqAdapter = new Request("https://ga1az.dev/api/metrics");
      expect(extractClientIp(reqAdapter, "not-an-ip")).toBe("127.0.0.1");
      expect(extractClientIp(reqAdapter)).toBe("127.0.0.1");
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }
  });

  test("extractCountry reads and validates x-vercel-ip-country", () => {
    expect(
      extractCountry(
        new Request("https://ga1az.dev/api/metrics", {
          headers: { "x-vercel-ip-country": "ar" },
        }),
      ),
    ).toBe("AR");

    expect(
      extractCountry(
        new Request("https://ga1az.dev/api/metrics", {
          headers: { "x-vercel-ip-country": "US" },
        }),
      ),
    ).toBe("US");

    expect(
      extractCountry(
        new Request("https://ga1az.dev/api/metrics", {
          headers: { "x-vercel-ip-country": "USA" },
        }),
      ),
    ).toBeNull();

    expect(
      extractCountry(
        new Request("https://ga1az.dev/api/metrics", {
          headers: { "x-vercel-ip-country": "12" },
        }),
      ),
    ).toBeNull();

    expect(extractCountry(new Request("https://ga1az.dev/api/metrics"))).toBeNull();
  });

  test("hashVisitorIp is deterministic, canonicalizes IPv6 & IPv4-mapped IPv6, and returns 32 hex chars", () => {
    const h1 = hashVisitorIp("203.0.113.10", "salt-a");
    const h2 = hashVisitorIp("203.0.113.10", "salt-a");
    const h3 = hashVisitorIp("203.0.113.10", "salt-b");
    const h4 = hashVisitorIp("203.0.113.11", "salt-a");

    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).not.toBe(h4);
    expect(h1).toMatch(/^[a-f0-9]{32}$/);
    expect(h1).not.toContain("203.0.113.10");

    // IPv4-mapped IPv6 canonicalizes to the same hash as bare IPv4
    expect(hashVisitorIp("::ffff:203.0.113.10", "salt-a")).toBe(h1);
    expect(hashVisitorIp("::FFFF:203.0.113.10", "salt-a")).toBe(h1);

    // IPv6 hex casing canonicalizes to the same hash
    expect(hashVisitorIp("2001:DB8::1A", "salt-a")).toBe(
      hashVisitorIp("2001:db8::1a", "salt-a"),
    );
  });

  test("checkAndTrackIpSession caps distinct active sessions per IP within the 60s window", () => {
    resetIpSessionGuardForTests();
    const ip = "203.0.113.77";

    for (let i = 1; i <= MAX_SESSIONS_PER_IP; i++) {
      expect(checkAndTrackIpSession(ip, `sess_cap_${i}`, BASE_TIME)).toBe(true);
    }

    // Re-heartbeating an already-tracked session still succeeds
    expect(checkAndTrackIpSession(ip, "sess_cap_1", BASE_TIME + 5_000)).toBe(true);

    // 6th distinct session from same IP within window is rejected (including IPv4-mapped form)
    expect(
      checkAndTrackIpSession(`::ffff:${ip}`, "sess_cap_6", BASE_TIME + 5_000),
    ).toBe(false);

    // Releasing one session frees a slot immediately
    releaseIpSession(ip, "sess_cap_2");
    expect(checkAndTrackIpSession(ip, "sess_cap_6", BASE_TIME + 6_000)).toBe(true);
    expect(checkAndTrackIpSession(ip, "sess_cap_7", BASE_TIME + 6_000)).toBe(false);

    // After 60s sliding window expires, new sessions are allowed again
    expect(
      checkAndTrackIpSession(ip, "sess_cap_7", BASE_TIME + 70_000),
    ).toBe(true);

    resetIpSessionGuardForTests();
  });

  test("isAllowedOrigin enforces same-origin rules in prod and localhost allowance in dev", () => {
    // Same-origin header in prod -> allow
    expect(
      isAllowedOrigin(
        new Request("https://ga1az.dev/api/metrics", {
          method: "POST",
          headers: { origin: "https://ga1az.dev" },
        }),
        false,
      ),
    ).toBe(true);

    // Cross-origin Origin -> reject in both prod and dev
    const crossOriginReq = new Request("https://ga1az.dev/api/metrics", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(isAllowedOrigin(crossOriginReq, false)).toBe(false);
    expect(isAllowedOrigin(crossOriginReq, true)).toBe(false);

    // Sec-Fetch-Site: cross-site -> always reject even if Origin matches
    expect(
      isAllowedOrigin(
        new Request("https://ga1az.dev/api/metrics", {
          method: "POST",
          headers: {
            origin: "https://ga1az.dev",
            "sec-fetch-site": "cross-site",
          },
        }),
        false,
      ),
    ).toBe(false);

    // Missing Origin in prod -> allow ONLY if Sec-Fetch-Site === same-origin
    expect(
      isAllowedOrigin(
        new Request("https://ga1az.dev/api/metrics", {
          method: "POST",
          headers: { "sec-fetch-site": "same-origin" },
        }),
        false,
      ),
    ).toBe(true);
    expect(
      isAllowedOrigin(
        new Request("https://ga1az.dev/api/metrics", { method: "POST" }),
        false,
      ),
    ).toBe(false);

    // Dev allows localhost / 127.0.0.1 without Origin
    expect(
      isAllowedOrigin(
        new Request("http://localhost:4321/api/metrics", { method: "POST" }),
        true,
      ),
    ).toBe(true);
    expect(
      isAllowedOrigin(
        new Request("http://127.0.0.1:4321/api/metrics", { method: "POST" }),
        true,
      ),
    ).toBe(true);
  });

  test("sanitizePath strips query/hash, caps length, allows non-traversal dots, and rejects malformed paths", () => {
    expect(sanitizePath("/")).toBe("/");
    expect(sanitizePath("  /blog/hello?ref=hn#comments  ")).toBe("/blog/hello");
    expect(sanitizePath("/es/works#top")).toBe("/es/works");
    expect(sanitizePath("/blog/wait...")).toBe("/blog/wait...");
    expect(sanitizePath("/blog/v1..v2")).toBe("/blog/v1..v2");

    const longPath = `/${"a".repeat(MAX_PATH_LENGTH + 50)}`;
    expect(sanitizePath(longPath)).toHaveLength(MAX_PATH_LENGTH);

    expect(sanitizePath("")).toBeNull();
    expect(sanitizePath("blog")).toBeNull();
    expect(sanitizePath("//evil.com/path")).toBeNull();
    expect(sanitizePath("/blog/../secret")).toBeNull();
    expect(sanitizePath("/..")).toBeNull();
    expect(sanitizePath("/blog/..")).toBeNull();
    expect(sanitizePath("/blog\\secret")).toBeNull();
    expect(sanitizePath("/blog\nheader")).toBeNull();
    expect(sanitizePath("/blog\u0000null")).toBeNull();
    expect(sanitizePath(123)).toBeNull();
    expect(sanitizePath(null)).toBeNull();
  });

  test("parseMetricsPostBody strictly validates size, JSON, action, sessionId, and path", () => {
    const hb = parseMetricsPostBody(
      JSON.stringify({
        action: "heartbeat",
        sessionId: "sess_12345678",
        path: "/blog?x=1",
      }),
    );
    expect(hb).toEqual({
      ok: true,
      value: { action: "heartbeat", sessionId: "sess_12345678", path: "/blog" },
    });

    const lv = parseMetricsPostBody(
      JSON.stringify({ action: "leave", sessionId: "sess_12345678" }),
    );
    expect(lv).toEqual({
      ok: true,
      value: { action: "leave", sessionId: "sess_12345678" },
    });

    // Oversized body
    const huge = JSON.stringify({
      action: "heartbeat",
      sessionId: "sess_12345678",
      path: `/${"a".repeat(MAX_BODY_BYTES)}`,
    });
    expect(parseMetricsPostBody(huge).ok).toBe(false);

    // Invalid JSON / structure / fields
    expect(parseMetricsPostBody("{bad json").ok).toBe(false);
    expect(parseMetricsPostBody("[]").ok).toBe(false);
    expect(
      parseMetricsPostBody(
        JSON.stringify({ action: "ping", sessionId: "sess_12345678", path: "/" }),
      ).ok,
    ).toBe(false);
    expect(
      parseMetricsPostBody(
        JSON.stringify({ action: "heartbeat", sessionId: "short", path: "/" }),
      ).ok,
    ).toBe(false);
    expect(
      parseMetricsPostBody(
        JSON.stringify({
          action: "heartbeat",
          sessionId: "bad$session!id",
          path: "/",
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseMetricsPostBody(
        JSON.stringify({
          action: "heartbeat",
          sessionId: "sess_12345678",
          path: "relative/no-slash",
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseMetricsPostBody(
        JSON.stringify({
          action: "heartbeat",
          sessionId: "sess_12345678",
        }),
      ).ok,
    ).toBe(false);
  });
});

describe("LocalMetricsStore", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "metrics-local-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  test("deduplicates unique visitors across reloads and rolling 7d/30d windows", async () => {
    const store = new LocalMetricsStore({ seedOffset: 100 });

    // Day -25: visitor A (inside 30d, outside 7d)
    await store.heartbeat({
      visitorHash: "visitor-A",
      sessionId: "sess_A_0001",
      path: "/",
      country: "AR",
      now: BASE_TIME - 25 * MS_PER_DAY,
    });

    // Day -5: visitor A revisits + visitor B arrives (both inside 7d and 30d)
    await store.heartbeat({
      visitorHash: "visitor-A",
      sessionId: "sess_A_0002",
      path: "/blog",
      country: "AR",
      now: BASE_TIME - 5 * MS_PER_DAY,
    });
    await store.heartbeat({
      visitorHash: "visitor-B",
      sessionId: "sess_B_0001",
      path: "/",
      country: "US",
      now: BASE_TIME - 5 * MS_PER_DAY,
    });

    // Day 0: visitor B reloads multiple times + visitor C arrives
    await store.heartbeat({
      visitorHash: "visitor-B",
      sessionId: "sess_B_0002",
      path: "/works",
      country: "US",
      now: BASE_TIME,
    });
    await store.heartbeat({
      visitorHash: "visitor-B",
      sessionId: "sess_B_0003",
      path: "/works",
      country: "US",
      now: BASE_TIME + 1000,
    });
    const snap = await store.heartbeat({
      visitorHash: "visitor-C",
      sessionId: "sess_C_0001",
      path: "/",
      country: "ES",
      now: BASE_TIME + 2000,
    });

    // 3 unique visitors total (A, B, C) + seedOffset 100
    expect(snap.mode).toBe("local");
    expect(snap.unique.all).toBe(103);
    // All 3 appeared within last 7d (A on day -5, B on -5 and 0, C on 0) — no double-counting!
    expect(snap.unique.last7d).toBe(3);
    expect(snap.unique.last30d).toBe(3);

    // Advance 4 days so day -5 is now 9 days ago (outside 7d, still in 30d)
    const laterSnap = await store.snapshot(null, BASE_TIME + 4 * MS_PER_DAY);
    expect(laterSnap.unique.all).toBe(103);
    expect(laterSnap.unique.last7d).toBe(2); // B and C from BASE_TIME
    expect(laterSnap.unique.last30d).toBe(3); // A (-29d & -9d), B, C
  });

  test("preserves joinedAt while active, prunes stale peers, and removes on leave()", async () => {
    const store = new LocalMetricsStore({ staleMs: PRESENCE_STALE_MS });

    const first = await store.heartbeat({
      visitorHash: "v1",
      sessionId: "sess_alpha1",
      path: "/",
      country: "AR",
      now: BASE_TIME,
    });
    expect(first.peers[0]?.joinedAt).toBe(BASE_TIME);

    // Heartbeat 20s later -> joinedAt preserved, path updated
    const second = await store.heartbeat({
      visitorHash: "v1",
      sessionId: "sess_alpha1",
      path: "/blog",
      country: "AR",
      now: BASE_TIME + 20_000,
    });
    expect(second.onlineCount).toBe(1);
    expect(second.peers[0]?.joinedAt).toBe(BASE_TIME);
    expect(second.peers[0]?.path).toBe("/blog");

    // Second peer joins at +25s
    await store.heartbeat({
      visitorHash: "v2",
      sessionId: "sess_beta02",
      path: "/works",
      country: "US",
      now: BASE_TIME + 25_000,
    });

    // Leave removes beta immediately
    await store.leave("sess_beta02", BASE_TIME + 30_000);
    const afterLeave = await store.snapshot("sess_alpha1", BASE_TIME + 30_000);
    expect(afterLeave.onlineCount).toBe(1);
    expect(afterLeave.peers.map((p) => p.id)).toEqual(["sess_alpha1"]);

    // Advance past staleMs from alpha's lastSeen (+20_000 + 60_001 = +80_001)
    const afterStale = await store.snapshot(null, BASE_TIME + 80_001);
    expect(afterStale.onlineCount).toBe(0);
    expect(afterStale.peers).toEqual([]);

    // Rejoining after going stale gets a fresh joinedAt
    const rejoined = await store.heartbeat({
      visitorHash: "v1",
      sessionId: "sess_alpha1",
      path: "/",
      country: "AR",
      now: BASE_TIME + 90_000,
    });
    expect(rejoined.peers[0]?.joinedAt).toBe(BASE_TIME + 90_000);
  });

  test("caps peers at MAX_VISIBLE_PEERS while always keeping self included", async () => {
    const store = new LocalMetricsStore({ maxPeers: MAX_VISIBLE_PEERS });

    // Self heartbeats earliest (oldest lastSeen among active peers)
    await store.heartbeat({
      visitorHash: "v-self",
      sessionId: "sess_self000",
      path: "/",
      country: "AR",
      now: BASE_TIME,
    });

    // 25 newer peers arrive
    for (let i = 1; i <= 25; i++) {
      await store.heartbeat({
        visitorHash: `v-peer-${i}`,
        sessionId: `sess_peer_${String(i).padStart(3, "0")}`,
        path: "/blog",
        country: "US",
        now: BASE_TIME + i * 100,
      });
    }

    const snap = await store.snapshot("sess_self000", BASE_TIME + 5_000);
    expect(snap.onlineCount).toBe(26);
    expect(snap.peers).toHaveLength(MAX_VISIBLE_PEERS);
    const selfPeer = snap.peers.find((p) => p.id === "sess_self000");
    expect(selfPeer).toBeDefined();
    expect(selfPeer?.isSelf).toBe(true);
    expect(snap.peers.filter((p) => p.isSelf)).toHaveLength(1);
  });

  test("persists asynchronously to disk via flush(), reloads across instances, bounds caps, and recovers from corrupt/unwritable files", async () => {
    const persistPath = join(tempDir, "nested", "metrics.json");

    const store1 = new LocalMetricsStore({ persistPath });
    await store1.heartbeat({
      visitorHash: "v-persist-1",
      sessionId: "sess_pers01",
      path: "/works",
      country: "AR",
      now: BASE_TIME,
    });
    await store1.flush();

    // Reload into a fresh store instance
    const store2 = new LocalMetricsStore({ persistPath });
    const reloaded = await store2.snapshot("sess_pers01", BASE_TIME + 1_000);
    expect(reloaded.unique.all).toBe(1);
    expect(reloaded.unique.last7d).toBe(1);
    expect(reloaded.onlineCount).toBe(1);
    expect(reloaded.peers[0]?.path).toBe("/works");

    // Corrupt file should not crash constructor
    writeFileSync(persistPath, "{not valid json!!!", "utf8");
    const store3 = new LocalMetricsStore({ persistPath });
    const clean = await store3.snapshot(null, BASE_TIME + 2_000);
    expect(clean.unique.all).toBe(0);
    expect(clean.onlineCount).toBe(0);

    // Memory caps: presence evicts oldest, visitors stay bounded
    const bounded = new LocalMetricsStore({ maxPresence: 3, maxVisitors: 4 });
    for (let i = 1; i <= 6; i++) {
      await bounded.heartbeat({
        visitorHash: `v-cap-${i}`,
        sessionId: `sess_cap_${i}`,
        path: "/",
        country: null,
        now: BASE_TIME + i * 100,
      });
    }
    const boundedSnap = await bounded.snapshot(null, BASE_TIME + 1_000);
    expect(boundedSnap.onlineCount).toBe(3);
    expect(boundedSnap.peers.map((p) => p.id)).toEqual([
      "sess_cap_6",
      "sess_cap_5",
      "sess_cap_4",
    ]);
    expect(boundedSnap.unique.all).toBe(4);

    // Read-only directory disables disk persistence cleanly on EACCES
    const roDir = join(tempDir, "readonly-dir");
    const roStore = new LocalMetricsStore({
      persistPath: join(roDir, "metrics.json"),
      persistDebounceMs: 0,
    });
    // Create the directory and remove write permission
    const roSetupPath = join(roDir, "init.json");
    const setupStore = new LocalMetricsStore({ persistPath: roSetupPath });
    await setupStore.heartbeat({
      visitorHash: "init",
      sessionId: "sess_init01",
      path: "/",
      country: null,
      now: BASE_TIME,
    });
    await setupStore.flush();
    chmodSync(roDir, 0o555);
    try {
      await roStore.heartbeat({
        visitorHash: "v-ro-1",
        sessionId: "sess_ro0001",
        path: "/",
        country: null,
        now: BASE_TIME,
      });
      await roStore.flush();
      // Subsequent heartbeats succeed in memory without throwing
      const snapAfterRo = await roStore.heartbeat({
        visitorHash: "v-ro-2",
        sessionId: "sess_ro0002",
        path: "/blog",
        country: null,
        now: BASE_TIME + 1_000,
      });
      await roStore.flush();
      expect(snapAfterRo.onlineCount).toBe(2);
    } finally {
      chmodSync(roDir, 0o755);
    }
  });
});

describe("UpstashMetricsStore", () => {
  test("deduplicates visitors, sets daily HLL TTL, preserves joinedAt, and cleans orphaned meta on stale prune & leave", async () => {
    const redis = new MockUpstashRedis();
    const store = new UpstashMetricsStore(redis, {
      prefix: "test:v1",
      staleMs: PRESENCE_STALE_MS,
      seedOffset: 50,
    });

    // Peer 1 joins at BASE_TIME
    const s1 = await store.heartbeat({
      visitorHash: "hash-1",
      sessionId: "sess_u_0001",
      path: "/",
      country: "AR",
      now: BASE_TIME,
    });
    expect(s1.mode).toBe("upstash");
    expect(s1.unique).toEqual({ all: 51, last7d: 1, last30d: 1 });
    expect(s1.onlineCount).toBe(1);
    expect(s1.peers[0]).toEqual({
      id: "sess_u_0001",
      path: "/",
      country: "AR",
      joinedAt: BASE_TIME,
      isSelf: true,
    });

    // Verify daily HLL expiry AND self-cleaning presence key TTLs were set
    expect(redis.ttls.get("test:v1:visitors:day:2026-06-15")).toBe(
      DAILY_HLL_TTL_SECONDS,
    );
    expect(redis.ttls.get("test:v1:presence:online")).toBe(120);
    expect(redis.ttls.get("test:v1:presence:meta")).toBe(120);

    // Same visitor reloads 15s later -> unique stays 51, joinedAt preserved!
    const s2 = await store.heartbeat({
      visitorHash: "hash-1",
      sessionId: "sess_u_0001",
      path: "/blog",
      country: "AR",
      now: BASE_TIME + 15_000,
    });
    expect(s2.unique.all).toBe(51);
    expect(s2.peers[0]?.joinedAt).toBe(BASE_TIME);
    expect(s2.peers[0]?.path).toBe("/blog");

    // Peer 2 joins at +20s, then leaves at +25s -> removed from BOTH online ZSET and meta HASH
    await store.heartbeat({
      visitorHash: "hash-2",
      sessionId: "sess_u_0002",
      path: "/works",
      country: "US",
      now: BASE_TIME + 20_000,
    });
    expect(redis.hashes.get("test:v1:presence:meta")?.has("sess_u_0002")).toBe(true);

    await store.leave("sess_u_0002", BASE_TIME + 25_000);
    expect(redis.zsets.get("test:v1:presence:online")?.has("sess_u_0002")).toBe(
      false,
    );
    expect(redis.hashes.get("test:v1:presence:meta")?.has("sess_u_0002")).toBe(
      false,
    );

    // Advance past staleMs so sess_u_0001 becomes stale; Peer 3 heartbeats
    const afterStaleTime = BASE_TIME + 15_000 + PRESENCE_STALE_MS + 1;
    const s3 = await store.heartbeat({
      visitorHash: "hash-3",
      sessionId: "sess_u_0003",
      path: "/es",
      country: "CL",
      now: afterStaleTime,
    });

    expect(s3.onlineCount).toBe(1);
    expect(s3.peers.map((p) => p.id)).toEqual(["sess_u_0003"]);
    // CRITICAL hygiene check: stale sess_u_0001 was HDEL'd from presence:meta!
    expect(redis.hashes.get("test:v1:presence:meta")?.has("sess_u_0001")).toBe(
      false,
    );
    expect(redis.hashes.get("test:v1:presence:meta")?.size).toBe(1);
  });

  test("caps peers at MAX_VISIBLE_PEERS and always includes self even when not in top N", async () => {
    const redis = new MockUpstashRedis();
    const store = new UpstashMetricsStore(redis, {
      prefix: "cap:v1",
      maxPeers: MAX_VISIBLE_PEERS,
    });

    await store.heartbeat({
      visitorHash: "v-self",
      sessionId: "sess_self_id",
      path: "/",
      country: "AR",
      now: BASE_TIME,
    });

    for (let i = 1; i <= 24; i++) {
      await store.heartbeat({
        visitorHash: `v-${i}`,
        sessionId: `sess_p_${String(i).padStart(4, "0")}`,
        path: "/blog",
        country: "DE",
        now: BASE_TIME + i * 100,
      });
    }

    const snap = await store.snapshot("sess_self_id", BASE_TIME + 5_000);
    expect(snap.onlineCount).toBe(25);
    expect(snap.peers).toHaveLength(MAX_VISIBLE_PEERS);
    const self = snap.peers.find((p) => p.id === "sess_self_id");
    expect(self).toBeDefined();
    expect(self?.isSelf).toBe(true);
  });

  test("snapshot() is 100% read-only (zero writes) while excluding stale sessions", async () => {
    const redis = new MockUpstashRedis();
    redis.currentClockMs = BASE_TIME;
    const store = new UpstashMetricsStore(redis, {
      prefix: "ro:v1",
      staleMs: PRESENCE_STALE_MS,
    });

    await store.heartbeat({
      visitorHash: "v-stale",
      sessionId: "sess_stale1",
      path: "/",
      country: "AR",
      now: BASE_TIME,
    });
    await store.heartbeat({
      visitorHash: "v-fresh",
      sessionId: "sess_fresh1",
      path: "/blog",
      country: "US",
      now: BASE_TIME + 40_000,
    });

    // Clear write log and expire windows cache to prove snapshot() performs ZERO writes
    // even when stale sessions exist AND cache:windows misses!
    redis.writeOps = [];
    redis.currentClockMs = BASE_TIME + PRESENCE_STALE_MS + 10_000;

    const snap = await store.snapshot("sess_stale1", redis.currentClockMs);
    expect(redis.writeOps).toEqual([]);
    expect(snap.onlineCount).toBe(1);
    expect(snap.peers.map((p) => p.id)).toEqual(["sess_fresh1"]);
    expect(snap.unique).toEqual({ all: 2, last7d: 2, last30d: 2 });
  });

  test("caches 7d/30d rolling windows for repeat heartbeats and refreshes immediately on new daily visitors", async () => {
    const redis = new MockUpstashRedis();
    redis.currentClockMs = BASE_TIME;
    const store = new UpstashMetricsStore(redis, { prefix: "cache:v1" });

    // First heartbeat: new daily visitor -> computes 7d & 30d via multi-key PFCOUNT and writes cache
    const first = await store.heartbeat({
      visitorHash: "h1",
      sessionId: "sess_c_0001",
      path: "/",
      country: null,
      now: BASE_TIME,
    });
    expect(first.unique).toEqual({ all: 1, last7d: 1, last30d: 1 });
    expect(redis.ttls.get("cache:v1:cache:windows")).toBe(
      WINDOWS_CACHE_TTL_SECONDS,
    );

    const multiKeyCallsAfterFirst = redis.pfcountCalls.filter((c) => c.length > 1).length;
    expect(multiKeyCallsAfterFirst).toBe(2); // 7d + 30d

    // Repeat heartbeat from SAME visitor 10s later -> pfadd returns 0 -> cache HIT (0 new multi-key PFCOUNT)!
    redis.currentClockMs = BASE_TIME + 10_000;
    const repeat = await store.heartbeat({
      visitorHash: "h1",
      sessionId: "sess_c_0001",
      path: "/blog",
      country: null,
      now: BASE_TIME + 10_000,
    });
    expect(repeat.unique).toEqual({ all: 1, last7d: 1, last30d: 1 });
    expect(redis.pfcountCalls.filter((c) => c.length > 1).length).toBe(2);

    // Distinct new visitor arrives 15s later -> todayHllChanged=true -> refreshes 7d/30d immediately!
    redis.currentClockMs = BASE_TIME + 15_000;
    const second = await store.heartbeat({
      visitorHash: "h2",
      sessionId: "sess_c_0002",
      path: "/",
      country: null,
      now: BASE_TIME + 15_000,
    });
    expect(second.unique).toEqual({ all: 2, last7d: 2, last30d: 2 });
    expect(redis.pfcountCalls.filter((c) => c.length > 1).length).toBe(4);

    // Advance past WINDOWS_CACHE_TTL_SECONDS -> cache expires -> read-only snapshot recomputes 7d & 30d
    redis.currentClockMs = BASE_TIME + 15_000 + (WINDOWS_CACHE_TTL_SECONDS + 5) * 1000;
    redis.writeOps = [];
    const third = await store.snapshot(null, redis.currentClockMs);
    expect(third.unique).toEqual({ all: 2, last7d: 2, last30d: 2 });
    expect(redis.writeOps).toEqual([]);
    expect(redis.pfcountCalls.filter((c) => c.length > 1).length).toBe(6);
  });

  test("ignores best-effort cache:windows SET errors without failing heartbeat()", async () => {
    const redis = new MockUpstashRedis();
    redis.failSet = true;
    const store = new UpstashMetricsStore(redis, { prefix: "besteffort:v1" });

    const snap = await store.heartbeat({
      visitorHash: "h-err",
      sessionId: "sess_be_001",
      path: "/",
      country: "AR",
      now: BASE_TIME,
    });
    expect(snap.unique).toEqual({ all: 1, last7d: 1, last30d: 1 });
    expect(snap.onlineCount).toBe(1);
  });

  test("smooths HyperLogLog estimation variance so all >= last30d >= last7d always holds", async () => {
    const redis = new MockUpstashRedis();
    redis.pfcountOverride = (keys) => {
      if (keys.length === 1) return 98; // noisy all-time estimate lower than 30d
      if (keys.length === 7) return 105; // noisy 7d estimate higher than 30d
      if (keys.length === 30) return 101;
      return 0;
    };

    const store = new UpstashMetricsStore(redis, { prefix: "hll:v1", seedOffset: 10 });
    const snap = await store.snapshot(null, BASE_TIME);

    expect(snap.unique.last7d).toBe(105);
    expect(snap.unique.last30d).toBe(105);
    expect(snap.unique.all).toBe(115); // max(105, 98) + 10
    expect(snap.unique.all).toBeGreaterThanOrEqual(snap.unique.last30d);
    expect(snap.unique.last30d).toBeGreaterThanOrEqual(snap.unique.last7d);
  });

  test("works identically when Redis returns raw JSON strings & array hmget (autoDeserialize=false)", async () => {
    const redis = new MockUpstashRedis();
    redis.autoDeserialize = false;
    const store = new UpstashMetricsStore(redis, { prefix: "raw:v1" });

    const snap1 = await store.heartbeat({
      visitorHash: "v-raw-1",
      sessionId: "sess_raw001",
      path: "/blog",
      country: "MX",
      now: BASE_TIME,
    });
    expect(snap1.peers[0]).toEqual({
      id: "sess_raw001",
      path: "/blog",
      country: "MX",
      joinedAt: BASE_TIME,
      isSelf: true,
    });

    await store.heartbeat({
      visitorHash: "v-raw-2",
      sessionId: "sess_raw002",
      path: "/works",
      country: "ES",
      now: BASE_TIME + 5_000,
    });

    // Verify snapshot() parses array hmget output across 2+ peers cleanly
    const multiSnap = await store.snapshot("sess_raw001", BASE_TIME + 10_000);
    expect(multiSnap.onlineCount).toBe(2);
    expect(multiSnap.peers).toEqual([
      {
        id: "sess_raw002",
        path: "/works",
        country: "ES",
        joinedAt: BASE_TIME + 5_000,
        isSelf: false,
      },
      {
        id: "sess_raw001",
        path: "/blog",
        country: "MX",
        joinedAt: BASE_TIME,
        isSelf: true,
      },
    ]);
  });

  test("rejects cleanly when Redis exceeds timeoutMs", async () => {
    const redis = new MockUpstashRedis();
    redis.delayMs = 150;
    const store = new UpstashMetricsStore(redis, {
      prefix: "slow:v1",
      timeoutMs: 30,
    });

    await expect(store.snapshot(null, BASE_TIME)).rejects.toThrow(/timed out/i);
  });
});

describe("index.ts config & factory", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    "NODE_ENV",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "KV_REST_API_URL",
    "KV_REST_API_TOKEN",
    "METRICS_LOCAL_FALLBACK",
    "METRICS_SEED_OFFSET",
    "METRICS_SALT",
  ];

  beforeEach(() => {
    for (const k of envKeys) savedEnv[k] = process.env[k];
    resetMetricsStoreForTests();
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = savedEnv[k];
      }
    }
    resetMetricsStoreForTests();
  });

  test("parseSeedOffset handles valid and invalid values", () => {
    expect(parseSeedOffset(undefined)).toBe(0);
    expect(parseSeedOffset("")).toBe(0);
    expect(parseSeedOffset("-5")).toBe(0);
    expect(parseSeedOffset("12.5")).toBe(0);
    expect(parseSeedOffset("abc")).toBe(0);
    expect(parseSeedOffset("0")).toBe(0);
    expect(parseSeedOffset(" 420 ")).toBe(420);
  });

  test("resolveUpstashConfig prefers UPSTASH_REDIS_REST_* and falls back to KV_REST_API_*", () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.KV_REST_API_URL = "https://kv.upstash.io";
    process.env.KV_REST_API_TOKEN = "kv-token";

    expect(resolveUpstashConfig()).toEqual({
      url: "https://kv.upstash.io",
      token: "kv-token",
    });

    process.env.UPSTASH_REDIS_REST_URL = "https://direct.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "direct-token";

    expect(resolveUpstashConfig()).toEqual({
      url: "https://direct.upstash.io",
      token: "direct-token",
    });
  });

  test("getMetricsStore fails closed (null) in production without Upstash credentials or strong METRICS_SALT", () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.METRICS_LOCAL_FALLBACK;
    delete process.env.METRICS_SALT;
    process.env.NODE_ENV = "production";

    resetMetricsStoreForTests();
    expect(getMetricsStore()).toBeNull();

    // Production with Upstash credentials but missing or short METRICS_SALT -> fail closed
    process.env.UPSTASH_REDIS_REST_URL = "https://prod.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "prod-token";
    resetMetricsStoreForTests();
    expect(getMetricsStore()).toBeNull();

    process.env.METRICS_SALT = "too-short-15chr";
    resetMetricsStoreForTests();
    expect(getMetricsStore()).toBeNull();

    // Production with >= 16-char METRICS_SALT -> enables UpstashMetricsStore
    process.env.METRICS_SALT = "a-strong-production-metrics-salt-32";
    resetMetricsStoreForTests();
    const store = getMetricsStore();
    expect(store).not.toBeNull();
    expect(store?.mode).toBe("upstash");
  });
});

describe("/api/metrics route handler", () => {
  beforeEach(() => {
    resetMetricsStoreForTests();
    resetIpSessionGuardForTests();
    setMetricsStoreForTests(new LocalMetricsStore());
  });

  afterEach(() => {
    resetMetricsStoreForTests();
    resetIpSessionGuardForTests();
  });

  test("POST heartbeat records visitor, reload does not increment unique, distinct IP does, leave removes peer", async () => {
    // Visitor 1 heartbeat
    const req1 = new Request("https://ga1az.dev/api/metrics", {
      method: "POST",
      headers: {
        origin: "https://ga1az.dev",
        "content-type": "application/json",
        "user-agent": REAL_BROWSER_UA,
        "x-forwarded-for": "203.0.113.1",
        "x-vercel-ip-country": "AR",
      },
      body: JSON.stringify({
        action: "heartbeat",
        sessionId: "sess_visitor1",
        path: "/blog?ref=home",
      }),
    });

    const res1 = await POST(makeApiContext(req1, "203.0.113.1"));
    expect(res1.status).toBe(200);
    expect(res1.headers.get("cache-control")).toBe("no-store");
    const body1 = (await res1.json()) as MetricsSnapshot;
    expect(body1.enabled).toBe(true);
    expect(body1.unique.all).toBe(1);
    expect(body1.onlineCount).toBe(1);
    expect(body1.me).toBe("sess_visitor1");
    expect(body1.peers[0]).toMatchObject({
      id: "sess_visitor1",
      path: "/blog",
      country: "AR",
      isSelf: true,
    });

    // Visitor 1 reloads (same IP, sendBeacon text/plain content-type)
    const reqReload = new Request("https://ga1az.dev/api/metrics", {
      method: "POST",
      headers: {
        origin: "https://ga1az.dev",
        "content-type": "text/plain;charset=UTF-8",
        "user-agent": REAL_BROWSER_UA,
        "x-forwarded-for": "203.0.113.1",
      },
      body: JSON.stringify({
        action: "heartbeat",
        sessionId: "sess_visitor1",
        path: "/works",
      }),
    });
    const resReload = await POST(makeApiContext(reqReload, "203.0.113.1"));
    const bodyReload = (await resReload.json()) as MetricsSnapshot;
    expect(bodyReload.unique.all).toBe(1);
    expect(bodyReload.onlineCount).toBe(1);
    expect(bodyReload.peers[0]?.path).toBe("/works");

    // Visitor 2 from distinct IP increments unique count
    const req2 = new Request("https://ga1az.dev/api/metrics", {
      method: "POST",
      headers: {
        origin: "https://ga1az.dev",
        "content-type": "application/json",
        "user-agent": REAL_BROWSER_UA,
        "x-forwarded-for": "203.0.113.2",
        "x-vercel-ip-country": "US",
      },
      body: JSON.stringify({
        action: "heartbeat",
        sessionId: "sess_visitor2",
        path: "/",
      }),
    });
    const res2 = await POST(makeApiContext(req2, "203.0.113.2"));
    const body2 = (await res2.json()) as MetricsSnapshot;
    expect(body2.unique.all).toBe(2);
    expect(body2.onlineCount).toBe(2);

    // GET snapshot with ?sessionId marks self and sets private cache header
    const getReq = new Request(
      "https://ga1az.dev/api/metrics?sessionId=sess_visitor2",
    );
    const getRes = await GET(makeApiContext(getReq));
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("private, max-age=5");
    const getBody = (await getRes.json()) as MetricsSnapshot;
    expect(getBody.me).toBe("sess_visitor2");
    expect(getBody.peers.find((p) => p.id === "sess_visitor2")?.isSelf).toBe(true);
    expect(getBody.peers.find((p) => p.id === "sess_visitor1")?.isSelf).toBe(
      false,
    );

    // GET snapshot without ?sessionId uses CDN-cacheable public Cache-Control
    const publicGetRes = await GET(
      makeApiContext(new Request("https://ga1az.dev/api/metrics")),
    );
    expect(publicGetRes.status).toBe(200);
    expect(publicGetRes.headers.get("cache-control")).toBe(
      "public, max-age=5, s-maxage=5, stale-while-revalidate=10",
    );

    // Visitor 1 leaves via sendBeacon -> 204 and removed immediately
    const leaveReq = new Request("https://ga1az.dev/api/metrics", {
      method: "POST",
      headers: {
        origin: "https://ga1az.dev",
        "content-type": "text/plain",
        "user-agent": REAL_BROWSER_UA,
        "x-forwarded-for": "203.0.113.1",
      },
      body: JSON.stringify({
        action: "leave",
        sessionId: "sess_visitor1",
      }),
    });
    const leaveRes = await POST(makeApiContext(leaveReq, "203.0.113.1"));
    expect(leaveRes.status).toBe(204);

    const afterLeaveRes = await GET(
      makeApiContext(new Request("https://ga1az.dev/api/metrics")),
    );
    const afterLeaveBody = (await afterLeaveRes.json()) as MetricsSnapshot;
    expect(afterLeaveBody.onlineCount).toBe(1);
    expect(afterLeaveBody.peers.map((p) => p.id)).toEqual(["sess_visitor2"]);
  });

  test("rejects Sybil session flooding (6th distinct sessionId from same IP) with 429 without touching store", async () => {
    let heartbeatCalls = 0;
    const inner = new LocalMetricsStore();
    const spyStore: MetricsStore = {
      mode: "local",
      async heartbeat(input) {
        heartbeatCalls += 1;
        return inner.heartbeat(input);
      },
      async leave(sessionId, now) {
        return inner.leave(sessionId, now);
      },
      async snapshot(selfSessionId, now) {
        return inner.snapshot(selfSessionId, now);
      },
    };
    setMetricsStoreForTests(spyStore);

    const attackerIp = "198.51.100.99";
    for (let i = 1; i <= MAX_SESSIONS_PER_IP; i++) {
      const res = await POST(
        makeApiContext(
          new Request("https://ga1az.dev/api/metrics", {
            method: "POST",
            headers: {
              origin: "https://ga1az.dev",
              "user-agent": REAL_BROWSER_UA,
            },
            body: JSON.stringify({
              action: "heartbeat",
              sessionId: `sess_sybil_${i}`,
              path: "/",
            }),
          }),
          attackerIp,
        ),
      );
      expect(res.status).toBe(200);
    }
    expect(heartbeatCalls).toBe(MAX_SESSIONS_PER_IP);

    // 6th distinct sessionId from the same IP is rejected with 429 before touching store
    const blockedRes = await POST(
      makeApiContext(
        new Request("https://ga1az.dev/api/metrics", {
          method: "POST",
          headers: {
            origin: "https://ga1az.dev",
            "user-agent": REAL_BROWSER_UA,
          },
          body: JSON.stringify({
            action: "heartbeat",
            sessionId: "sess_sybil_6",
            path: "/",
          }),
        }),
        attackerIp,
      ),
    );
    expect(blockedRes.status).toBe(429);
    expect(blockedRes.headers.get("cache-control")).toBe("no-store");
    expect(await blockedRes.json()).toEqual({ error: "Too many active sessions" });
    expect(heartbeatCalls).toBe(MAX_SESSIONS_PER_IP);
  });

  test("bot UA on POST heartbeat returns read-only snapshot without inflating counts or joining presence", async () => {
    const botReq = new Request("https://ga1az.dev/api/metrics", {
      method: "POST",
      headers: {
        origin: "https://ga1az.dev",
        "user-agent":
          "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        "x-forwarded-for": "66.249.66.1",
      },
      body: JSON.stringify({
        action: "heartbeat",
        sessionId: "sess_googlebot",
        path: "/",
      }),
    });

    const res = await POST(makeApiContext(botReq));
    expect(res.status).toBe(200);
    const body = (await res.json()) as MetricsSnapshot;
    expect(body.enabled).toBe(true);
    expect(body.unique.all).toBe(0);
    expect(body.onlineCount).toBe(0);
    expect(body.peers).toEqual([]);
    expect(body.me).toBeNull();
  });

  test("rejects invalid payloads with 400 and cross-origin requests with 403", async () => {
    const badOriginReq = new Request("https://ga1az.dev/api/metrics", {
      method: "POST",
      headers: {
        origin: "https://attacker.evil",
        "user-agent": REAL_BROWSER_UA,
      },
      body: JSON.stringify({
        action: "heartbeat",
        sessionId: "sess_valid123",
        path: "/",
      }),
    });
    const res403 = await POST(makeApiContext(badOriginReq));
    expect(res403.status).toBe(403);

    const badBodyReq = new Request("https://ga1az.dev/api/metrics", {
      method: "POST",
      headers: {
        origin: "https://ga1az.dev",
        "user-agent": REAL_BROWSER_UA,
      },
      body: JSON.stringify({
        action: "heartbeat",
        sessionId: "bad",
        path: "/../etc/passwd",
      }),
    });
    const res400 = await POST(makeApiContext(badBodyReq));
    expect(res400.status).toBe(400);

    const oversizedReq = new Request("https://ga1az.dev/api/metrics", {
      method: "POST",
      headers: {
        origin: "https://ga1az.dev",
        "user-agent": REAL_BROWSER_UA,
      },
      body: JSON.stringify({
        action: "heartbeat",
        sessionId: "sess_valid123",
        path: `/${"x".repeat(MAX_BODY_BYTES + 10)}`,
      }),
    });
    const resOversized = await POST(makeApiContext(oversizedReq));
    expect(resOversized.status).toBe(400);
  });

  test("returns 503 on transient store errors and 200 { enabled: false } only when store is null", async () => {
    const failingStore: MetricsStore = {
      mode: "upstash",
      async heartbeat() {
        throw new Error("Redis connection refused");
      },
      async leave() {
        throw new Error("Redis connection refused");
      },
      async snapshot() {
        throw new Error("Redis connection refused");
      },
    };
    setMetricsStoreForTests(failingStore);

    const getRes = await GET(
      makeApiContext(new Request("https://ga1az.dev/api/metrics")),
    );
    expect(getRes.status).toBe(503);
    expect(getRes.headers.get("cache-control")).toBe("no-store");
    expect(await getRes.json()).toEqual({
      error: "Metrics temporarily unavailable",
    });

    const postRes = await POST(
      makeApiContext(
        new Request("https://ga1az.dev/api/metrics", {
          method: "POST",
          headers: {
            origin: "https://ga1az.dev",
            "user-agent": REAL_BROWSER_UA,
          },
          body: JSON.stringify({
            action: "heartbeat",
            sessionId: "sess_valid123",
            path: "/",
          }),
        }),
      ),
    );
    expect(postRes.status).toBe(503);
    expect(postRes.headers.get("cache-control")).toBe("no-store");
    expect(await postRes.json()).toEqual({
      error: "Metrics temporarily unavailable",
    });

    // Null store (fail-closed prod without Redis) -> 200 { enabled: false }
    setMetricsStoreForTests(null);
    const disabledGet = await GET(
      makeApiContext(new Request("https://ga1az.dev/api/metrics")),
    );
    expect(disabledGet.status).toBe(200);
    expect(disabledGet.headers.get("cache-control")).toBe("no-store");
    expect(await disabledGet.json()).toEqual({ enabled: false });

    const disabledPost = await POST(
      makeApiContext(
        new Request("https://ga1az.dev/api/metrics", {
          method: "POST",
          headers: {
            origin: "https://ga1az.dev",
            "user-agent": REAL_BROWSER_UA,
          },
          body: JSON.stringify({
            action: "heartbeat",
            sessionId: "sess_valid123",
            path: "/",
          }),
        }),
      ),
    );
    expect(disabledPost.status).toBe(200);
    expect(disabledPost.headers.get("cache-control")).toBe("no-store");
    expect(await disabledPost.json()).toEqual({ enabled: false });
  });
});
