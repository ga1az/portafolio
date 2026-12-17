import { getRecentUtcDayKeys, toUtcDayKey } from "./security";
import {
  DAILY_HLL_TTL_SECONDS,
  MAX_VISIBLE_PEERS,
  PRESENCE_STALE_MS,
  WINDOWS_CACHE_TTL_SECONDS,
  type HeartbeatInput,
  type MetricsSnapshot,
  type MetricsStore,
  type PeerPresence,
} from "./types";

const STALE_PRUNE_BATCH_SIZE = 200;
const DEFAULT_TIMEOUT_MS = 3_000;
const MIN_PRESENCE_TTL_SECONDS = 120;

/**
 * Atomic Lua script for presence heartbeats:
 * 1. Prunes up to ARGV[7] stale IDs (score <= cutoff) from both online ZSET and meta HASH.
 * 2. Preserves existing `joinedAt` when sessionId is still active (score > cutoff).
 * 3. Upserts sessionId in ZSET and HASH with JSON metadata.
 * 4. Sets self-cleaning EXPIRE TTLs on both presence keys.
 * 5. Returns [onlineCount, joinedAt, ...topActivePeerIds].
 */
export const PRESENCE_HEARTBEAT_LUA = `
local onlineKey = KEYS[1]
local metaKey = KEYS[2]
local sessionId = ARGV[1]
local nowStr = ARGV[2]
local cutoffStr = ARGV[3]
local path = ARGV[4]
local country = ARGV[5]
local ttlSec = tonumber(ARGV[6])
local maxPrune = tonumber(ARGV[7])
local maxPeers = tonumber(ARGV[8])

local now = tonumber(nowStr)
local cutoff = tonumber(cutoffStr)

local staleIds = redis.call('ZRANGEBYSCORE', onlineKey, '-inf', cutoffStr, 'LIMIT', 0, maxPrune)
if #staleIds > 0 then
  for i = 1, #staleIds, 100 do
    local last = math.min(i + 99, #staleIds)
    redis.call('ZREM', onlineKey, unpack(staleIds, i, last))
    redis.call('HDEL', metaKey, unpack(staleIds, i, last))
  end
end

local joinedAt = now
local existingScore = redis.call('ZSCORE', onlineKey, sessionId)
if existingScore and tonumber(existingScore) > cutoff then
  local existingRaw = redis.call('HGET', metaKey, sessionId)
  if existingRaw then
    local ok, decoded = pcall(cjson.decode, existingRaw)
    if ok and type(decoded) == 'table' and type(decoded.j) == 'number' then
      joinedAt = decoded.j
    end
  end
end

local metaObj = { p = path, j = joinedAt }
if country ~= '' then
  metaObj.c = country
else
  metaObj.c = cjson.null
end
local metaJson = cjson.encode(metaObj)

redis.call('ZADD', onlineKey, nowStr, sessionId)
redis.call('HSET', metaKey, sessionId, metaJson)
redis.call('EXPIRE', onlineKey, ttlSec)
redis.call('EXPIRE', metaKey, ttlSec)

local minActive = '(' .. cutoffStr
local onlineCount = redis.call('ZCOUNT', onlineKey, minActive, '+inf')
local topPeers = redis.call('ZREVRANGEBYSCORE', onlineKey, '+inf', minActive, 'LIMIT', 0, maxPeers)

local result = { onlineCount, joinedAt }
for i = 1, #topPeers do
  result[i + 2] = topPeers[i]
end
return result
`.trim();

interface StoredPresenceMeta {
  p: string;
  c: string | null;
  j: number;
}

interface StoredWindowsCache {
  d: string;
  w7: number;
  w30: number;
}

type ZRangeScoreBound = number | `(${number}` | "-inf" | "+inf";

export interface UpstashPipelineLike {
  pfadd(key: string, ...elements: string[]): UpstashPipelineLike;
  pfcount(key: string, ...keys: string[]): UpstashPipelineLike;
  expire(key: string, seconds: number): UpstashPipelineLike;
  zrem(key: string, ...members: string[]): UpstashPipelineLike;
  zrange(
    key: string,
    min: ZRangeScoreBound,
    max: ZRangeScoreBound,
    opts: { byScore: true; rev?: boolean; offset: number; count: number },
  ): UpstashPipelineLike;
  zcount(
    key: string,
    min: number | string,
    max: number | string,
  ): UpstashPipelineLike;
  zscore(key: string, member: string): UpstashPipelineLike;
  hdel(key: string, ...fields: string[]): UpstashPipelineLike;
  get(key: string): UpstashPipelineLike;
  eval<TArgs extends unknown[] = unknown[]>(
    script: string,
    keys: string[],
    args: TArgs,
  ): UpstashPipelineLike;
  exec(): Promise<unknown[]>;
}

/**
 * Minimal Redis client contract compatible with `@upstash/redis`'s `Redis`
 * instance and injectable with an in-memory mock for deterministic tests.
 */
export interface UpstashRedisLike {
  eval<TArgs extends unknown[] = unknown[], TData = unknown>(
    script: string,
    keys: string[],
    args: TArgs,
  ): Promise<TData>;
  hmget<TData extends Record<string, unknown> = Record<string, unknown>>(
    key: string,
    ...fields: string[]
  ): Promise<TData | (string | null)[] | null>;
  set(key: string, value: string, opts?: { ex: number }): Promise<unknown>;
  pipeline(): UpstashPipelineLike;
}

export interface UpstashMetricsStoreOptions {
  prefix?: string;
  seedOffset?: number;
  staleMs?: number;
  maxPeers?: number;
  timeoutMs?: number;
}

function parseJsonOrObject(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
}

function parsePresenceMeta(raw: unknown): StoredPresenceMeta | null {
  const obj = parseJsonOrObject(raw);
  if (!obj) return null;
  if (
    typeof obj.p !== "string" ||
    (obj.c !== null && typeof obj.c !== "string") ||
    typeof obj.j !== "number" ||
    !Number.isFinite(obj.j)
  ) {
    return null;
  }
  return { p: obj.p, c: obj.c, j: obj.j };
}

function parseWindowsCache(raw: unknown): StoredWindowsCache | null {
  const obj = parseJsonOrObject(raw);
  if (!obj) return null;
  if (
    typeof obj.d !== "string" ||
    typeof obj.w7 !== "number" ||
    !Number.isFinite(obj.w7) ||
    typeof obj.w30 !== "number" ||
    !Number.isFinite(obj.w30)
  ) {
    return null;
  }
  return { d: obj.d, w7: obj.w7, w30: obj.w30 };
}

function toNumber(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => String(item));
}

/**
 * Production `MetricsStore` backed by Upstash Redis using HyperLogLogs for
 * unique visitors and an atomic Lua-managed Sorted Set + Hash for live presence.
 */
export class UpstashMetricsStore implements MetricsStore {
  readonly mode = "upstash" as const;

  private readonly redis: UpstashRedisLike;
  private readonly prefix: string;
  private readonly seedOffset: number;
  private readonly staleMs: number;
  private readonly maxPeers: number;
  private readonly timeoutMs: number;
  private readonly presenceTtlSec: number;

  private readonly allKey: string;
  private readonly onlineKey: string;
  private readonly metaKey: string;
  private readonly windowsCacheKey: string;

  constructor(
    redis: UpstashRedisLike,
    options: UpstashMetricsStoreOptions = {},
  ) {
    this.redis = redis;
    this.prefix = options.prefix || "portfolio:v1";
    this.seedOffset = Math.max(0, Math.floor(options.seedOffset ?? 0));
    this.staleMs = options.staleMs ?? PRESENCE_STALE_MS;
    this.maxPeers = Math.max(
      1,
      Math.floor(options.maxPeers ?? MAX_VISIBLE_PEERS),
    );
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.presenceTtlSec = Math.max(
      MIN_PRESENCE_TTL_SECONDS,
      Math.ceil(this.staleMs / 1000) * 2,
    );

    this.allKey = `${this.prefix}:visitors:all`;
    this.onlineKey = `${this.prefix}:presence:online`;
    this.metaKey = `${this.prefix}:presence:meta`;
    this.windowsCacheKey = `${this.prefix}:cache:windows`;
  }

  private dayKey(utcDate: string): string {
    return `${this.prefix}:visitors:day:${utcDate}`;
  }

  private async withDeadline<T>(
    promise: Promise<T>,
    deadlineMs: number,
  ): Promise<T> {
    if (this.timeoutMs <= 0) return promise;

    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      throw new Error(
        `Upstash Redis request timed out after ${this.timeoutMs}ms`,
      );
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new Error(`Upstash Redis request timed out after ${this.timeoutMs}ms`),
        );
      }, remainingMs);
    });

    try {
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  async heartbeat(input: HeartbeatInput): Promise<MetricsSnapshot> {
    const now = Math.floor(input.now ?? Date.now());
    const deadline = Date.now() + this.timeoutMs;
    const cutoff = now - this.staleMs;
    const todayDate = toUtcDayKey(now);
    const todayHllKey = this.dayKey(todayDate);

    // Single pipeline: update HLLs, read all-time + windows cache, and execute
    // atomic Lua presence prune + upsert + TTL + active count/top-N query.
    const writePipe = this.redis.pipeline();
    writePipe.pfadd(this.allKey, input.visitorHash);
    writePipe.pfadd(todayHllKey, input.visitorHash);
    writePipe.expire(todayHllKey, DAILY_HLL_TTL_SECONDS);
    writePipe.pfcount(this.allKey);
    writePipe.get(this.windowsCacheKey);
    writePipe.eval(
      PRESENCE_HEARTBEAT_LUA,
      [this.onlineKey, this.metaKey],
      [
        input.sessionId,
        String(now),
        String(cutoff),
        input.path,
        input.country ?? "",
        String(this.presenceTtlSec),
        String(STALE_PRUNE_BATCH_SIZE),
        String(this.maxPeers),
      ],
    );

    const writeResults = await this.withDeadline(writePipe.exec(), deadline);
    const todayHllChanged = toNumber(writeResults[1]) > 0;
    const allRaw = toNumber(writeResults[3]);
    const cachedWindows = parseWindowsCache(writeResults[4]);

    const evalResult = Array.isArray(writeResults[5]) ? writeResults[5] : [];
    const onlineCount = Math.max(0, Math.floor(toNumber(evalResult[0])));
    const joinedAt =
      evalResult.length >= 2 && Number.isFinite(Number(evalResult[1]))
        ? Number(evalResult[1])
        : now;
    const topPeerIds = evalResult.slice(2).map((item) => String(item));

    const knownSelfMeta: StoredPresenceMeta = {
      p: input.path,
      c: input.country,
      j: joinedAt,
    };

    return this.finalizeSnapshot({
      now,
      todayDate,
      deadline,
      allRaw,
      cachedWindows,
      forceWindowsRefresh: todayHllChanged,
      writeWindowsCache: true,
      onlineCount,
      topPeerIds,
      selfSessionId: input.sessionId,
      selfIsOnline: true,
      knownSelfMeta,
    });
  }

  async leave(sessionId: string, _now: number = Date.now()): Promise<void> {
    const deadline = Date.now() + this.timeoutMs;
    const pipe = this.redis.pipeline();
    pipe.zrem(this.onlineKey, sessionId);
    pipe.hdel(this.metaKey, sessionId);
    await this.withDeadline(pipe.exec(), deadline);
  }

  /**
   * 100% read-only snapshot (issues zero writes: no ZREM, no HDEL, no SET).
   */
  async snapshot(
    selfSessionId: string | null = null,
    now: number = Date.now(),
  ): Promise<MetricsSnapshot> {
    const nowInt = Math.floor(now);
    const deadline = Date.now() + this.timeoutMs;
    const cutoff = nowInt - this.staleMs;
    const todayDate = toUtcDayKey(nowInt);

    const pipe = this.redis.pipeline();
    pipe.pfcount(this.allKey);
    pipe.get(this.windowsCacheKey);
    pipe.zcount(this.onlineKey, cutoff + 1, "+inf");
    pipe.zrange(this.onlineKey, "+inf", cutoff + 1, {
      byScore: true,
      rev: true,
      offset: 0,
      count: this.maxPeers,
    });
    if (selfSessionId) {
      pipe.zscore(this.onlineKey, selfSessionId);
    }

    const results = await this.withDeadline(pipe.exec(), deadline);

    const allRaw = toNumber(results[0]);
    const cachedWindows = parseWindowsCache(results[1]);
    const onlineCount = Math.max(0, Math.floor(toNumber(results[2])));
    const topPeerIds = toStringArray(results[3]);

    let selfIsOnline = false;
    if (selfSessionId) {
      if (topPeerIds.includes(selfSessionId)) {
        selfIsOnline = true;
      } else {
        const scoreRaw = results[4];
        const score =
          scoreRaw === null || scoreRaw === undefined ? null : Number(scoreRaw);
        selfIsOnline =
          score !== null && Number.isFinite(score) && score > cutoff;
      }
    }

    return this.finalizeSnapshot({
      now: nowInt,
      todayDate,
      deadline,
      allRaw,
      cachedWindows,
      forceWindowsRefresh: false,
      writeWindowsCache: false,
      onlineCount,
      topPeerIds,
      selfSessionId,
      selfIsOnline,
    });
  }

  private async finalizeSnapshot(params: {
    now: number;
    todayDate: string;
    deadline: number;
    allRaw: number;
    cachedWindows: StoredWindowsCache | null;
    forceWindowsRefresh: boolean;
    writeWindowsCache: boolean;
    onlineCount: number;
    topPeerIds: string[];
    selfSessionId: string | null;
    selfIsOnline: boolean;
    knownSelfMeta?: StoredPresenceMeta;
  }): Promise<MetricsSnapshot> {
    const {
      now,
      todayDate,
      deadline,
      allRaw,
      cachedWindows,
      forceWindowsRefresh,
      writeWindowsCache,
      onlineCount,
      selfSessionId,
      selfIsOnline,
      knownSelfMeta,
    } = params;

    const peerIds = params.topPeerIds.slice(0, this.maxPeers);
    if (selfSessionId && selfIsOnline && !peerIds.includes(selfSessionId)) {
      if (peerIds.length >= this.maxPeers) {
        peerIds[this.maxPeers - 1] = selfSessionId;
      } else {
        peerIds.push(selfSessionId);
      }
    }

    const needWindowsRefresh =
      forceWindowsRefresh || !cachedWindows || cachedWindows.d !== todayDate;

    const windowsPromise: Promise<{ w7: number; w30: number }> =
      needWindowsRefresh
        ? this.computeWindows(now, todayDate, deadline, writeWindowsCache)
        : Promise.resolve({ w7: cachedWindows.w7, w30: cachedWindows.w30 });

    const metaPromise: Promise<
      Record<string, unknown> | (string | null)[] | null
    > =
      peerIds.length > 0
        ? this.withDeadline(
            this.redis.hmget(this.metaKey, ...peerIds),
            deadline,
          )
        : Promise.resolve(null);

    const [windows, rawMeta] = await Promise.all([windowsPromise, metaPromise]);

    // Smooth HyperLogLog estimation variance so monotonic invariants always hold:
    // all >= last30d >= last7d >= 0
    const last7d = Math.max(0, Math.round(windows.w7));
    const last30d = Math.max(last7d, Math.round(windows.w30));
    const all = Math.max(last30d, Math.round(allRaw)) + this.seedOffset;

    const peers: PeerPresence[] = peerIds.map((id, index) => {
      const rawEntry = Array.isArray(rawMeta)
        ? rawMeta[index]
        : rawMeta && typeof rawMeta === "object"
          ? rawMeta[id]
          : null;

      const parsed =
        parsePresenceMeta(rawEntry) ??
        (id === selfSessionId && knownSelfMeta ? knownSelfMeta : null);

      return {
        id,
        path: parsed?.p ?? "/",
        country: parsed?.c ?? null,
        joinedAt: parsed?.j ?? now,
        isSelf: selfSessionId !== null && id === selfSessionId,
      };
    });

    return {
      enabled: true,
      mode: this.mode,
      unique: {
        all,
        last7d,
        last30d,
      },
      onlineCount,
      me: selfSessionId,
      peers,
      updatedAt: now,
    };
  }

  private async computeWindows(
    now: number,
    todayDate: string,
    deadline: number,
    writeCache: boolean,
  ): Promise<{ w7: number; w30: number }> {
    const keys7 = getRecentUtcDayKeys(now, 7).map((d) => this.dayKey(d));
    const keys30 = getRecentUtcDayKeys(now, 30).map((d) => this.dayKey(d));

    const pipe = this.redis.pipeline();
    pipe.pfcount(keys7[0]!, ...keys7.slice(1));
    pipe.pfcount(keys30[0]!, ...keys30.slice(1));

    const results = await this.withDeadline(pipe.exec(), deadline);
    const w7 = Math.max(0, Math.round(toNumber(results[0])));
    const w30 = Math.max(w7, Math.round(toNumber(results[1])));

    if (writeCache) {
      const cachePayload: StoredWindowsCache = { d: todayDate, w7, w30 };
      try {
        await this.withDeadline(
          this.redis.set(this.windowsCacheKey, JSON.stringify(cachePayload), {
            ex: WINDOWS_CACHE_TTL_SECONDS,
          }),
          deadline,
        );
      } catch {
        // Best-effort cache write: never fail an already-computed heartbeat.
      }
    }

    return { w7, w30 };
  }
}
