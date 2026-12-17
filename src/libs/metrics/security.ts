import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import {
  COUNTRY_CODE_REGEX,
  MAX_BODY_BYTES,
  MAX_PATH_LENGTH,
  SESSION_ID_REGEX,
} from "./types";

const BOT_UA_PATTERN = new RegExp(
  [
    "bot",
    "crawler",
    "spider",
    "slurp",
    "lighthouse",
    "headlesschrome",
    "puppeteer",
    "playwright",
    "curl\\/",
    "wget\\/",
    "python-requests",
    "python-urllib",
    "go-http-client",
    "axios\\/",
    "undici",
    "node-fetch",
    "uptimerobot",
    "pingdom",
    "vercel-screenshot",
    "facebookexternalhit",
    "twitterbot",
    "linkedinbot",
    "slackbot",
    "whatsapp",
    "telegrambot",
    "discordbot",
    "applebot",
    "bingpreview",
    "bytespider",
    "gptbot",
    "claudebot",
    "anthropic-ai",
    "semrush",
    "ahrefs",
    "mj12bot",
    "dotbot",
  ].join("|"),
  "i",
);

const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/;
const MAX_IP_HEADER_LENGTH = 256;

export const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const MAX_SESSIONS_PER_IP = 5;
const IP_SESSION_WINDOW_MS = 60_000;
const MAX_TRACKED_IPS = 2_000;
const IP_GUARD_CLEANUP_INTERVAL = 64;

const ipSessionMap = new Map<string, Map<string, number>>();
let ipGuardOpsSinceCleanup = 0;

export function toUtcDayKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

export function getRecentUtcDayKeys(now: number, days: number): string[] {
  const keys: string[] = [];
  for (let i = 0; i < days; i++) {
    keys.push(toUtcDayKey(now - i * MS_PER_DAY));
  }
  return keys;
}

function pruneIpSessionGuard(now: number): void {
  for (const [ip, sessions] of ipSessionMap) {
    for (const [sid, lastSeen] of sessions) {
      if (now - lastSeen > IP_SESSION_WINDOW_MS) {
        sessions.delete(sid);
      }
    }
    if (sessions.size === 0) {
      ipSessionMap.delete(ip);
    }
  }
}

/**
 * Per-instance sliding-window guard limiting distinct active sessionIds per IP
 * to prevent Sybil session flooding from inflating live online counts.
 * Returns `true` if allowed, `false` if the IP already has `MAX_SESSIONS_PER_IP`
 * active distinct sessions and attempted to register a new one.
 */
export function checkAndTrackIpSession(
  ip: string,
  sessionId: string,
  now: number = Date.now(),
): boolean {
  const key = canonicalizeIp(ip);

  ipGuardOpsSinceCleanup += 1;
  if (
    ipGuardOpsSinceCleanup >= IP_GUARD_CLEANUP_INTERVAL ||
    ipSessionMap.size >= MAX_TRACKED_IPS
  ) {
    ipGuardOpsSinceCleanup = 0;
    pruneIpSessionGuard(now);
  }

  let sessions = ipSessionMap.get(key);
  if (sessions) {
    for (const [sid, lastSeen] of sessions) {
      if (now - lastSeen > IP_SESSION_WINDOW_MS) {
        sessions.delete(sid);
      }
    }

    if (sessions.has(sessionId)) {
      sessions.set(sessionId, now);
      // Refresh LRU insertion order
      ipSessionMap.delete(key);
      ipSessionMap.set(key, sessions);
      return true;
    }

    if (sessions.size >= MAX_SESSIONS_PER_IP) {
      return false;
    }

    sessions.set(sessionId, now);
    ipSessionMap.delete(key);
    ipSessionMap.set(key, sessions);
    return true;
  }

  // Enforce hard bound on tracked IPs by evicting oldest entries
  while (ipSessionMap.size >= MAX_TRACKED_IPS) {
    const oldestKey = ipSessionMap.keys().next().value;
    if (oldestKey === undefined) break;
    ipSessionMap.delete(oldestKey);
  }

  sessions = new Map<string, number>([[sessionId, now]]);
  ipSessionMap.set(key, sessions);
  return true;
}

/**
 * Removes a sessionId from an IP's active session set (e.g. on explicit leave).
 */
export function releaseIpSession(ip: string, sessionId: string): void {
  const key = canonicalizeIp(ip);
  const sessions = ipSessionMap.get(key);
  if (!sessions) return;
  sessions.delete(sessionId);
  if (sessions.size === 0) {
    ipSessionMap.delete(key);
  }
}

/**
 * Resets the per-instance IP session guard state. Intended for test isolation.
 */
export function resetIpSessionGuardForTests(): void {
  ipSessionMap.clear();
  ipGuardOpsSinceCleanup = 0;
}

export type MetricsPostBody =
  | {
      action: "heartbeat";
      sessionId: string;
      path: string;
    }
  | {
      action: "leave";
      sessionId: string;
    };

export type ParseMetricsBodyResult =
  | { ok: true; value: MetricsPostBody }
  | { ok: false; error: string };

/**
 * Returns true if the User-Agent string belongs to a known bot, crawler,
 * headless browser, HTTP client, or is missing/suspiciously short.
 */
export function isBotUserAgent(ua: string | null): boolean {
  if (!ua || ua.trim().length < 8) {
    return true;
  }
  return BOT_UA_PATTERN.test(ua);
}

/**
 * Normalizes and validates an IP candidate (handling optional port suffixes or
 * bracketed IPv6 addresses). Returns null if invalid.
 */
function normalizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate) return null;

  // Strip surrounding quotes if present
  if (
    (candidate.startsWith('"') && candidate.endsWith('"')) ||
    (candidate.startsWith("'") && candidate.endsWith("'"))
  ) {
    candidate = candidate.slice(1, -1).trim();
  }

  // Handle bracketed IPv6 with optional port: [2001:db8::1]:443
  if (candidate.startsWith("[")) {
    const closingBracket = candidate.indexOf("]");
    if (closingBracket !== -1) {
      candidate = candidate.slice(1, closingBracket);
    }
  } else if (isIP(candidate) === 0 && candidate.includes(":")) {
    // Handle IPv4 with port: 203.0.113.5:12345
    const lastColon = candidate.lastIndexOf(":");
    const maybeIpv4 = candidate.slice(0, lastColon);
    const maybePort = candidate.slice(lastColon + 1);
    if (/^\d{1,5}$/.test(maybePort) && isIP(maybeIpv4) === 4) {
      candidate = maybeIpv4;
    }
  }

  return isIP(candidate) !== 0 ? candidate : null;
}

/**
 * Canonicalizes an IP address before hashing/tracking:
 * lowercases IPv6 hex digits and strips `::ffff:` on valid IPv4-mapped IPv6 addresses.
 */
function canonicalizeIp(ip: string): string {
  const normalized = ip.trim().toLowerCase();
  if (normalized.startsWith("::ffff:")) {
    const mappedIpv4 = normalized.slice(7);
    if (isIP(mappedIpv4) === 4) {
      return mappedIpv4;
    }
  }
  return normalized;
}

/**
 * Extracts the client IP address from proxy headers or adapter address.
 * - On Vercel (`VERCEL === "1"`): trusts `x-real-ip`, then first comma token of
 *   `x-forwarded-for` (capped to 256 chars), then `clientAddress`, then `127.0.0.1`.
 * - Outside Vercel: prefers `clientAddress` first, then `x-real-ip`, then first
 *   comma token of `x-forwarded-for`, then `127.0.0.1`.
 */
export function extractClientIp(request: Request, clientAddress?: string): string {
  const readXRealIp = (): string | null => {
    const raw = request.headers.get("x-real-ip");
    if (!raw) return null;
    return normalizeIpCandidate(raw.slice(0, MAX_IP_HEADER_LENGTH));
  };

  const readXffFirstToken = (): string | null => {
    const raw = request.headers.get("x-forwarded-for");
    if (!raw) return null;
    const bounded = raw.slice(0, MAX_IP_HEADER_LENGTH);
    const commaIdx = bounded.indexOf(",");
    const firstToken = commaIdx === -1 ? bounded : bounded.slice(0, commaIdx);
    return normalizeIpCandidate(firstToken);
  };

  if (process.env.VERCEL === "1") {
    const realIp = readXRealIp();
    if (realIp) return realIp;

    const xffIp = readXffFirstToken();
    if (xffIp) return xffIp;

    const adapterIp = normalizeIpCandidate(clientAddress);
    if (adapterIp) return adapterIp;

    return "127.0.0.1";
  }

  const adapterIp = normalizeIpCandidate(clientAddress);
  if (adapterIp) return adapterIp;

  const realIp = readXRealIp();
  if (realIp) return realIp;

  const xffIp = readXffFirstToken();
  if (xffIp) return xffIp;

  return "127.0.0.1";
}

/**
 * Extracts a validated ISO-3166-1 alpha-2 country code from Vercel edge headers.
 */
export function extractCountry(request: Request): string | null {
  const raw = request.headers.get("x-vercel-ip-country");
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  return COUNTRY_CODE_REGEX.test(code) ? code : null;
}

/**
 * One-way HMAC-SHA256 hash of a canonicalized visitor IP truncated to 32 hex chars (128 bits).
 * Raw IP addresses are never persisted.
 */
export function hashVisitorIp(ip: string, salt: string): string {
  return createHmac("sha256", salt)
    .update(canonicalizeIp(ip))
    .digest("hex")
    .slice(0, 32);
}

function isLocalhostHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized.startsWith("localhost:") ||
    normalized === "127.0.0.1" ||
    normalized.startsWith("127.0.0.1:") ||
    normalized === "[::1]" ||
    normalized.startsWith("[::1]:") ||
    normalized === "::1"
  );
}

/**
 * Verifies same-origin posture on state-changing POST requests.
 * - Always rejects `Sec-Fetch-Site: cross-site`.
 * - If `Origin` is present, its host must match the request URL host or `Host` header.
 * - If `Origin` is absent in production, requires `Sec-Fetch-Site: same-origin`.
 * - In dev mode, allows localhost/127.0.0.1 requests without an `Origin` header.
 */
export function isAllowedOrigin(request: Request, isDev: boolean): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase() ?? null;
  if (secFetchSite === "cross-site") {
    return false;
  }

  let requestHost: string | null = null;
  try {
    requestHost = new URL(request.url).host.toLowerCase();
  } catch {
    requestHost = null;
  }

  const headerHost = request.headers.get("host")?.trim().toLowerCase() || null;
  const originHeader = request.headers.get("origin")?.trim() || null;

  if (originHeader) {
    let originUrl: URL;
    try {
      originUrl = new URL(originHeader);
    } catch {
      return false;
    }

    if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
      return false;
    }

    const originHost = originUrl.host.toLowerCase();
    if (requestHost && originHost === requestHost) {
      return true;
    }
    if (headerHost && originHost === headerHost) {
      return true;
    }
    return false;
  }

  if (secFetchSite === "same-origin") {
    return true;
  }

  if (isDev) {
    if ((requestHost && isLocalhostHost(requestHost)) || (headerHost && isLocalhostHost(headerHost))) {
      return true;
    }
  }

  return false;
}

/**
 * Validates and normalizes a client-reported site pathname.
 * Returns null if the input is malformed (never invents a fallback path).
 */
export function sanitizePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith("/")) return null;
  if (CONTROL_CHARS_REGEX.test(trimmed)) return null;

  // Strip query string and fragment
  const queryIdx = trimmed.indexOf("?");
  const hashIdx = trimmed.indexOf("#");
  let cutIdx = trimmed.length;
  if (queryIdx !== -1 && queryIdx < cutIdx) cutIdx = queryIdx;
  if (hashIdx !== -1 && hashIdx < cutIdx) cutIdx = hashIdx;

  const pathname = trimmed.slice(0, cutIdx);
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return null;
  if (pathname.includes("\\") || pathname.split("/").some((seg) => seg === "..")) {
    return null;
  }

  return pathname.length > MAX_PATH_LENGTH
    ? pathname.slice(0, MAX_PATH_LENGTH)
    : pathname;
}

/**
 * Strictly validates and parses the POST `/api/metrics` body.
 * Rejects oversized payloads, malformed JSON, unknown actions, invalid sessionIds,
 * or invalid heartbeat paths without silently mutating malformed inputs.
 */
export function parseMetricsPostBody(rawText: string): ParseMetricsBodyResult {
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return { ok: false, error: "Payload exceeds maximum allowed size" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "Malformed JSON body" };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "Body must be a JSON object" };
  }

  const record = parsed as Record<string, unknown>;
  const { action, sessionId } = record;

  if (action !== "heartbeat" && action !== "leave") {
    return { ok: false, error: "Invalid action" };
  }

  if (typeof sessionId !== "string" || !SESSION_ID_REGEX.test(sessionId)) {
    return { ok: false, error: "Invalid sessionId" };
  }

  if (action === "leave") {
    return {
      ok: true,
      value: {
        action: "leave",
        sessionId,
      },
    };
  }

  const path = sanitizePath(record.path);
  if (path === null) {
    return { ok: false, error: "Invalid path" };
  }

  return {
    ok: true,
    value: {
      action: "heartbeat",
      sessionId,
      path,
    },
  };
}
