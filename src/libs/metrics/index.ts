import { resolve } from "node:path";
import { Redis } from "@upstash/redis";
import { LocalMetricsStore } from "./local-store";
import { UpstashMetricsStore } from "./upstash-store";
import type { MetricsStore } from "./types";

const DEFAULT_KEY_PREFIX = "portfolio:v1";
const DEFAULT_METRICS_SALT = "portfolio-metrics-default-salt-v1";
const MIN_PRODUCTION_SALT_LENGTH = 16;
const UPSTASH_REQUEST_TIMEOUT_MS = 3_000;

let cachedStore: MetricsStore | null | undefined;

/**
 * Resolves an environment variable exclusively from runtime `process.env`
 * (never bare `import.meta.env`, which Vite/Astro would inline into bundles).
 */
export function resolveEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (typeof fromProcess === "string" && fromProcess.length > 0) {
    return fromProcess;
  }
  return undefined;
}

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === "production";
}

/**
 * Resolves Upstash Redis REST credentials, checking `UPSTASH_REDIS_REST_*`
 * first and falling back to Vercel Marketplace `KV_REST_API_*`.
 */
export function resolveUpstashConfig(): { url: string; token: string } | null {
  const upstashUrl = resolveEnv("UPSTASH_REDIS_REST_URL")?.trim();
  const upstashToken = resolveEnv("UPSTASH_REDIS_REST_TOKEN")?.trim();
  if (upstashUrl && upstashToken) {
    return { url: upstashUrl, token: upstashToken };
  }

  const kvUrl = resolveEnv("KV_REST_API_URL")?.trim();
  const kvToken = resolveEnv("KV_REST_API_TOKEN")?.trim();
  if (kvUrl && kvToken) {
    return { url: kvUrl, token: kvToken };
  }

  return null;
}

/**
 * Parses a non-negative integer seed offset for historical all-time visitors.
 * Defaults to 0 for missing, negative, or malformed values.
 */
export function parseSeedOffset(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return 0;
  return parsed;
}

/**
 * Returns the HMAC salt used to hash visitor IP addresses.
 */
export function getMetricsSalt(): string {
  return resolveEnv("METRICS_SALT")?.trim() || DEFAULT_METRICS_SALT;
}

/**
 * Returns the singleton `MetricsStore` for the current environment:
 * - Upstash Redis store when credentials are configured (requiring a
 *   >= 16-character `METRICS_SALT` in production; fail-closed otherwise)
 * - Persistent local store in development (or when `METRICS_LOCAL_FALLBACK=true`)
 * - `null` in production without Upstash configured (fail-closed)
 */
export function getMetricsStore(): MetricsStore | null {
  if (cachedStore !== undefined) {
    return cachedStore;
  }

  const seedOffset = parseSeedOffset(resolveEnv("METRICS_SEED_OFFSET"));
  const upstashConfig = resolveUpstashConfig();
  const isProd = isProductionRuntime();

  if (upstashConfig) {
    if (isProd) {
      const configuredSalt = resolveEnv("METRICS_SALT")?.trim();
      if (!configuredSalt || configuredSalt.length < MIN_PRODUCTION_SALT_LENGTH) {
        console.warn(
          "[metrics] METRICS_SALT must be set to at least 16 characters in production; disabling metrics.",
        );
        cachedStore = null;
        return cachedStore;
      }
    }

    const redis = new Redis({
      url: upstashConfig.url,
      token: upstashConfig.token,
      retry: { retries: 1 },
      signal: () => AbortSignal.timeout(UPSTASH_REQUEST_TIMEOUT_MS),
    });
    const prefix = resolveEnv("METRICS_KEY_PREFIX")?.trim() || DEFAULT_KEY_PREFIX;

    cachedStore = new UpstashMetricsStore(redis, {
      prefix,
      seedOffset,
    });
    return cachedStore;
  }

  const isDevOrLocalFallback =
    !isProd || resolveEnv("METRICS_LOCAL_FALLBACK") === "true";

  if (isDevOrLocalFallback) {
    const persistPath = resolve(process.cwd(), ".astro/local-metrics.json");
    cachedStore = new LocalMetricsStore({
      persistPath,
      seedOffset,
    });
    return cachedStore;
  }

  cachedStore = null;
  return cachedStore;
}

/**
 * Resets the cached metrics store singleton. Intended for test isolation.
 */
export function resetMetricsStoreForTests(): void {
  cachedStore = undefined;
}

/**
 * Injects a custom store (or `null`) into the singleton cache. Intended for tests.
 */
export function setMetricsStoreForTests(store: MetricsStore | null): void {
  cachedStore = store;
}

export { LocalMetricsStore } from "./local-store";
export { PRESENCE_HEARTBEAT_LUA, UpstashMetricsStore } from "./upstash-store";
export type { UpstashPipelineLike, UpstashRedisLike } from "./upstash-store";
export * from "./security";
export * from "./types";
