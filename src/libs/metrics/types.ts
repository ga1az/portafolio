/**
 * Shared contract for visitor metrics and live presence.
 *
 * Used across the Redis/local storage adapters, the `/api/metrics` endpoint,
 * the multi-tab browser presence coordinator, and any UI consumer (metrics
 * badge or autonomous mini-character stage).
 */

export type MetricsBackendMode = "upstash" | "local";

export interface PeerPresence {
  /** Ephemeral anonymous session identifier (shared across a user's browser tabs). */
  id: string;
  /** Sanitized site pathname currently viewed by this peer (e.g. "/", "/blog"). */
  path: string;
  /** Optional ISO-3166-1 alpha-2 country code from Vercel edge headers, or null. */
  country: string | null;
  /** Epoch ms when this peer first joined the active presence window. */
  joinedAt: number;
  /** True when this entry corresponds to the requesting client's sessionId. */
  isSelf: boolean;
}

export interface UniqueVisitorCounts {
  all: number;
  last7d: number;
  last30d: number;
}

export interface MetricsSnapshot {
  enabled: true;
  mode: MetricsBackendMode;
  unique: UniqueVisitorCounts;
  onlineCount: number;
  me: string | null;
  peers: PeerPresence[];
  updatedAt: number;
}

export interface DisabledMetricsSnapshot {
  enabled: false;
}

export type MetricsResponse = MetricsSnapshot | DisabledMetricsSnapshot;

export interface HeartbeatInput {
  visitorHash: string;
  sessionId: string;
  path: string;
  country: string | null;
  now?: number;
}

export interface MetricsStore {
  readonly mode: MetricsBackendMode;
  heartbeat(input: HeartbeatInput): Promise<MetricsSnapshot>;
  leave(sessionId: string, now?: number): Promise<void>;
  snapshot(selfSessionId?: string | null, now?: number): Promise<MetricsSnapshot>;
}

/** Stale presence timeout: peers silent longer than this are pruned. */
export const PRESENCE_STALE_MS = 60_000;

/** Hard cap on returned peers to keep payloads and DOM bounded under traffic spikes. */
export const MAX_VISIBLE_PEERS = 20;

/** Daily HyperLogLog TTL (35 days safely covers the 30-day rolling window). */
export const DAILY_HLL_TTL_SECONDS = 35 * 24 * 60 * 60;

/** Short cache for multi-key PFCOUNT rolling windows (7d / 30d). */
export const WINDOWS_CACHE_TTL_SECONDS = 60;

/** Client heartbeat cadence while active and visible. */
export const HEARTBEAT_INTERVAL_MS = 25_000;

/** Client pauses heartbeats after this much user inactivity to save Redis commands. */
export const IDLE_TIMEOUT_MS = 5 * 60_000;

/** Maximum allowed POST body size in bytes. */
export const MAX_BODY_BYTES = 1024;

/** Maximum sanitized pathname length. */
export const MAX_PATH_LENGTH = 120;

export const SESSION_ID_REGEX = /^[a-zA-Z0-9_-]{8,32}$/;
export const COUNTRY_CODE_REGEX = /^[A-Z]{2}$/;

/** CustomEvent name dispatched on `window` whenever a fresh snapshot arrives. */
export const PRESENCE_EVENT_NAME = "site:presence";

/** BroadcastChannel name used to synchronize presence across tabs of the same browser. */
export const BROADCAST_CHANNEL_NAME = "ga1az:presence:v1";
