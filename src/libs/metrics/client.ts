import {
  BROADCAST_CHANNEL_NAME,
  COUNTRY_CODE_REGEX,
  HEARTBEAT_INTERVAL_MS,
  IDLE_TIMEOUT_MS,
  MAX_PATH_LENGTH,
  PRESENCE_EVENT_NAME,
  SESSION_ID_REGEX,
  type MetricsSnapshot,
  type PeerPresence,
} from "./types";

export const SESSION_STORAGE_KEY = "ga1az:presence:session";
export const LEADER_LOCK_NAME = "ga1az:presence:leader";
export const METRICS_ENDPOINT = "/api/metrics";
export const MIN_HEARTBEAT_GAP_MS = 3_000;
export const ACTIVITY_THROTTLE_MS = 1_000;
export const MAX_BACKOFF_MS = 5 * 60_000;

const SESSION_ID_LENGTH = 16;
const TAB_ID_LENGTH = 12;
const SESSION_ID_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/;
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "scroll", "touchstart"] as const;

export type PresenceListener = (snapshot: MetricsSnapshot) => void;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
}

export interface LockManagerSnapshotLike {
  held?: ReadonlyArray<{ name?: string }>;
  pending?: ReadonlyArray<{ name?: string }>;
}

export interface LockManagerLike {
  request<T>(
    name: string,
    options: { signal?: AbortSignal; ifAvailable?: boolean; mode?: "exclusive" | "shared" },
    callback: (lock: unknown) => Promise<T> | T,
  ): Promise<T>;
  query?: () => Promise<LockManagerSnapshotLike>;
}

export interface EventTargetLike {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

export interface DocumentLike extends EventTargetLike {
  readonly visibilityState: DocumentVisibilityState;
}

export interface WindowLike extends EventTargetLike {
  readonly location: { readonly pathname: string };
  dispatchEvent(event: Event): boolean;
}

export interface FetchResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export interface PresenceClientDeps {
  endpoint?: string;
  heartbeatIntervalMs?: number;
  idleTimeoutMs?: number;
  minHeartbeatGapMs?: number;
  activityThrottleMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  setTimeout?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout?: (id: ReturnType<typeof setTimeout>) => void;
  fetch?: ((input: string, init?: RequestInit) => Promise<FetchResponseLike>) | null;
  sendBeacon?: ((url: string, data?: BodyInit | null) => boolean) | null;
  storage?: StorageLike | null;
  locks?: LockManagerLike | null;
  createBroadcastChannel?: ((name: string) => BroadcastChannelLike) | null;
  document?: DocumentLike | null;
  window?: WindowLike | null;
  getRandomValues?: ((array: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>) | null;
}

export interface PresenceClient {
  readonly sessionId: string;
  start(): void;
  stop(): void;
  subscribe(listener: PresenceListener): () => void;
  getLatest(): MetricsSnapshot | null;
  notifyRouteChange(path: string): void;
  isLeader(): boolean;
}

type BroadcastMessage =
  | { type: "snapshot"; snapshot: MetricsSnapshot; targetTabId?: string }
  | { type: "tab-open"; tabId: string; path?: string }
  | { type: "tab-ack"; tabId: string }
  | { type: "tab-close"; tabId: string }
  | { type: "route"; path: string }
  | { type: "disabled" };

function isValidPeerPresence(value: unknown): value is PeerPresence {
  if (typeof value !== "object" || value === null) return false;
  const peer = value as Record<string, unknown>;
  if (typeof peer.id !== "string" || !SESSION_ID_REGEX.test(peer.id)) return false;
  if (typeof peer.path !== "string") return false;
  if (
    peer.country !== null &&
    (typeof peer.country !== "string" || !COUNTRY_CODE_REGEX.test(peer.country))
  ) {
    return false;
  }
  if (typeof peer.joinedAt !== "number" || !Number.isFinite(peer.joinedAt)) return false;
  if (typeof peer.isSelf !== "boolean") return false;
  return true;
}

/**
 * Runtime guard for `/api/metrics` and `BroadcastChannel` payloads.
 * Rejects malformed or disabled responses before they can reach subscribers.
 */
export function isValidMetricsSnapshot(value: unknown): value is MetricsSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.enabled !== true) return false;
  if (candidate.mode !== "upstash" && candidate.mode !== "local") return false;
  if (
    typeof candidate.onlineCount !== "number" ||
    !Number.isFinite(candidate.onlineCount) ||
    candidate.onlineCount < 0
  ) {
    return false;
  }
  if (typeof candidate.unique !== "object" || candidate.unique === null) return false;
  const unique = candidate.unique as Record<string, unknown>;
  if (
    typeof unique.all !== "number" ||
    !Number.isFinite(unique.all) ||
    unique.all < 0 ||
    typeof unique.last7d !== "number" ||
    !Number.isFinite(unique.last7d) ||
    unique.last7d < 0 ||
    typeof unique.last30d !== "number" ||
    !Number.isFinite(unique.last30d) ||
    unique.last30d < 0
  ) {
    return false;
  }
  if (!Array.isArray(candidate.peers)) return false;
  for (const peer of candidate.peers) {
    if (!isValidPeerPresence(peer)) return false;
  }
  if (candidate.me !== null && typeof candidate.me !== "string") return false;
  if (typeof candidate.updatedAt !== "number" || !Number.isFinite(candidate.updatedAt)) {
    return false;
  }
  return true;
}

function isDisabledResponse(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { enabled?: unknown }).enabled === false
  );
}

export function sanitizeClientPath(raw: string): string {
  if (!raw || typeof raw !== "string") return "/";
  const withoutQueryOrHash = raw.split(/[?#]/, 1)[0] ?? "/";
  const trimmed = withoutQueryOrHash.trim();
  if (!trimmed) return "/";
  if (CONTROL_CHARS_REGEX.test(trimmed) || trimmed.includes("\\")) return "/";
  const prefixed = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const collapsed = prefixed.replace(/\/{2,}/g, "/");
  if (collapsed.split("/").some((seg) => seg === "..")) return "/";
  const sliced = collapsed.slice(0, MAX_PATH_LENGTH);
  if (sliced.split("/").some((seg) => seg === "..")) return "/";
  return sliced;
}

function generateRandomId(
  getRandomValues: ((array: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>) | null,
  length: number,
): string {
  const alphabetLen = SESSION_ID_ALPHABET.length; // 62
  // Largest multiple of 62 <= 256 is 248 (4 * 62) to avoid modulo bias.
  const limit = Math.floor(256 / alphabetLen) * alphabetLen;
  let result = "";

  if (getRandomValues) {
    const buffer = new Uint8Array(length * 2);
    while (result.length < length) {
      getRandomValues(buffer);
      for (let i = 0; i < buffer.length && result.length < length; i++) {
        const byte = buffer[i]!;
        if (byte < limit) {
          result += SESSION_ID_ALPHABET[byte % alphabetLen];
        }
      }
    }
    return result;
  }

  for (let i = 0; i < length; i++) {
    result += SESSION_ID_ALPHABET[Math.floor(Math.random() * alphabetLen)];
  }
  return result;
}

function generateSessionId(
  getRandomValues: ((array: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>) | null,
): string {
  return generateRandomId(getRandomValues, SESSION_ID_LENGTH);
}

function loadOrCreateSessionId(
  storage: StorageLike | null,
  getRandomValues: ((array: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>) | null,
): string {
  if (storage) {
    try {
      const existing = storage.getItem(SESSION_STORAGE_KEY);
      if (existing && SESSION_ID_REGEX.test(existing)) {
        return existing;
      }
    } catch {
      // Private mode or restricted iframe: fall back to an in-memory session ID.
    }
  }

  const fresh = generateSessionId(getRandomValues);

  if (storage) {
    try {
      storage.setItem(SESSION_STORAGE_KEY, fresh);
    } catch {
      // Ignore write failures; keep the generated ID in memory for this tab.
    }
  }

  return fresh;
}

function resolveBrowserStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function resolveBrowserLocks(): LockManagerLike | null {
  try {
    if (typeof navigator !== "undefined" && "locks" in navigator && navigator.locks) {
      return navigator.locks as unknown as LockManagerLike;
    }
  } catch {
    // Restricted context
  }
  return null;
}

function resolveBrowserBroadcastChannel(): ((name: string) => BroadcastChannelLike) | null {
  if (typeof BroadcastChannel !== "function") return null;
  return (name: string) => new BroadcastChannel(name);
}

function resolveBrowserSendBeacon(): ((url: string, data?: BodyInit | null) => boolean) | null {
  if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    return (url, data) => navigator.sendBeacon(url, data);
  }
  return null;
}

function resolveBrowserFetch(): ((input: string, init?: RequestInit) => Promise<FetchResponseLike>) | null {
  if (typeof fetch === "function") {
    return (input, init) => fetch(input, init);
  }
  return null;
}

function resolveBrowserRandomValues():
  | ((array: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>)
  | null {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    return (array) => crypto.getRandomValues(array);
  }
  return null;
}

/**
 * Creates a multi-tab browser presence coordinator with injected dependencies.
 * Only one visible tab holds the Web Lock and polls `/api/metrics`; snapshots
 * fan out to sibling tabs over `BroadcastChannel`.
 */
export function createPresenceClient(deps: PresenceClientDeps = {}): PresenceClient {
  const endpoint = deps.endpoint ?? METRICS_ENDPOINT;
  const heartbeatIntervalMs = deps.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const idleTimeoutMs = deps.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const minHeartbeatGapMs = deps.minHeartbeatGapMs ?? MIN_HEARTBEAT_GAP_MS;
  const activityThrottleMs = deps.activityThrottleMs ?? ACTIVITY_THROTTLE_MS;
  const maxBackoffMs = deps.maxBackoffMs ?? MAX_BACKOFF_MS;

  const now = deps.now ?? (() => Date.now());
  const scheduleTimeout =
    deps.setTimeout ?? ((cb: () => void, ms: number) => globalThis.setTimeout(cb, ms));
  const cancelTimeout =
    deps.clearTimeout ?? ((id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id));

  const win =
    deps.window !== undefined
      ? deps.window
      : typeof window !== "undefined"
        ? (window as unknown as WindowLike)
        : null;
  const doc =
    deps.document !== undefined
      ? deps.document
      : typeof document !== "undefined"
        ? (document as unknown as DocumentLike)
        : null;
  const storage = deps.storage !== undefined ? deps.storage : resolveBrowserStorage();
  const locks = deps.locks !== undefined ? deps.locks : resolveBrowserLocks();
  const createChannel =
    deps.createBroadcastChannel !== undefined
      ? deps.createBroadcastChannel
      : resolveBrowserBroadcastChannel();
  const fetchFn = deps.fetch !== undefined ? deps.fetch : resolveBrowserFetch();
  const sendBeaconFn =
    deps.sendBeacon !== undefined ? deps.sendBeacon : resolveBrowserSendBeacon();
  const getRandomValues =
    deps.getRandomValues !== undefined ? deps.getRandomValues : resolveBrowserRandomValues();

  const sessionId = loadOrCreateSessionId(storage, getRandomValues);
  const tabId = generateRandomId(getRandomValues, TAB_ID_LENGTH);
  const listeners = new Set<PresenceListener>();
  const peerTabs = new Set<string>();

  let started = false;
  let disabled = false;
  let holdingLock = false;
  let requestingLock = false;
  let inFlight = false;
  let pausedForIdle = false;
  let pendingRouteHeartbeat = false;
  let leaving = false;

  let latestSnapshot: MetricsSnapshot | null = null;
  let ownPath = sanitizeClientPath(win?.location.pathname ?? "/");
  let reportedPath = ownPath;
  let lastSentPath: string | null = null;
  let pausedErrorPath: string | null = null;
  let lastHeartbeatAt: number | null = null;
  let lastActivityAt = now();
  let consecutiveErrors = 0;

  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let lockAbortController: AbortController | null = null;
  let releaseLock: (() => void) | null = null;
  let channel: BroadcastChannelLike | null = null;

  const isVisible = (): boolean => (doc ? doc.visibilityState === "visible" : true);
  const isIdleNow = (): boolean => now() - lastActivityAt >= idleTimeoutMs;

  function clearHeartbeatTimer(): void {
    if (heartbeatTimer !== null) {
      cancelTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function clearIdleTimer(): void {
    if (idleTimer !== null) {
      cancelTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function postChannelMessage(message: BroadcastMessage): void {
    if (!channel) return;
    try {
      channel.postMessage(message);
    } catch {
      // Ignore closed or unavailable channel errors.
    }
  }

  function emitSnapshot(snapshot: MetricsSnapshot): void {
    latestSnapshot = snapshot;
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors.
      }
    }
    if (win && typeof CustomEvent === "function") {
      try {
        win.dispatchEvent(
          new CustomEvent<MetricsSnapshot>(PRESENCE_EVENT_NAME, { detail: snapshot }),
        );
      } catch {
        // Ignore dispatch errors in restricted environments.
      }
    }
  }

  function scheduleHeartbeat(delayMs: number): void {
    clearHeartbeatTimer();
    if (
      !started ||
      disabled ||
      !holdingLock ||
      !isVisible() ||
      pausedForIdle ||
      pausedErrorPath === reportedPath
    ) {
      return;
    }
    heartbeatTimer = scheduleTimeout(() => {
      heartbeatTimer = null;
      void sendHeartbeat();
    }, Math.max(0, delayMs));
  }

  function handleIdleReached(): void {
    pausedForIdle = true;
    stepDown();
  }

  function scheduleIdleCheck(): void {
    clearIdleTimer();
    if (!started || disabled || !isVisible()) return;
    const remaining = idleTimeoutMs - (now() - lastActivityAt);
    if (remaining <= 0) {
      handleIdleReached();
      return;
    }
    idleTimer = scheduleTimeout(() => {
      idleTimer = null;
      if (!started || disabled || !isVisible()) return;
      if (now() - lastActivityAt >= idleTimeoutMs) {
        handleIdleReached();
      } else {
        scheduleIdleCheck();
      }
    }, remaining);
  }

  function stepDown(): void {
    clearHeartbeatTimer();
    if (lockAbortController) {
      const controller = lockAbortController;
      lockAbortController = null;
      requestingLock = false;
      controller.abort();
    }
    if (releaseLock) {
      const release = releaseLock;
      releaseLock = null;
      holdingLock = false;
      release();
    } else {
      holdingLock = false;
    }
  }

  function triggerLeaderHeartbeat(): void {
    if (
      !started ||
      disabled ||
      !holdingLock ||
      !isVisible() ||
      pausedForIdle ||
      pausedErrorPath === reportedPath
    ) {
      return;
    }
    if (inFlight) return;
    const elapsed = lastHeartbeatAt === null ? Infinity : now() - lastHeartbeatAt;
    const pathChanged = reportedPath !== lastSentPath;
    if (pathChanged || elapsed >= minHeartbeatGapMs) {
      clearHeartbeatTimer();
      void sendHeartbeat();
    } else {
      scheduleHeartbeat(minHeartbeatGapMs - elapsed);
    }
  }

  function ensureLeadership(): void {
    if (!started || disabled || !isVisible() || pausedForIdle || isIdleNow()) return;
    if (holdingLock || requestingLock) return;

    if (!locks) {
      holdingLock = true;
      triggerLeaderHeartbeat();
      return;
    }

    requestingLock = true;
    const controller = new AbortController();
    lockAbortController = controller;

    locks
      .request(LEADER_LOCK_NAME, { signal: controller.signal }, () => {
        if (lockAbortController === controller) {
          lockAbortController = null;
        }
        requestingLock = false;

        if (!started || disabled || !isVisible() || pausedForIdle || isIdleNow()) {
          return;
        }

        holdingLock = true;
        return new Promise<void>((resolve) => {
          releaseLock = () => {
            releaseLock = null;
            holdingLock = false;
            resolve();
          };
          triggerLeaderHeartbeat();
        });
      })
      .catch(() => {
        if (lockAbortController === controller) {
          lockAbortController = null;
          requestingLock = false;
        }
      });
  }

  async function sendHeartbeat(): Promise<void> {
    if (!started || disabled || !holdingLock || !isVisible() || pausedForIdle || inFlight) {
      return;
    }
    if (pausedErrorPath !== null && pausedErrorPath === reportedPath) {
      return;
    }
    if (isIdleNow()) {
      handleIdleReached();
      return;
    }
    if (!fetchFn) return;

    inFlight = true;
    pendingRouteHeartbeat = false;
    const sentPath = reportedPath;
    lastHeartbeatAt = now();

    let failed = false;
    let clientErrorPaused = false;

    try {
      const response = await fetchFn(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "heartbeat",
          sessionId,
          path: sentPath,
        }),
      });

      if (!response.ok) {
        if (response.status === 400 || response.status === 403) {
          pausedErrorPath = sentPath;
          clientErrorPaused = true;
          clearHeartbeatTimer();
        } else {
          failed = true;
        }
      } else {
        const data: unknown = await response.json();
        if (isDisabledResponse(data)) {
          disabled = true;
          postChannelMessage({ type: "disabled" });
          clearIdleTimer();
          stepDown();
          return;
        }
        if (!isValidMetricsSnapshot(data)) {
          failed = true;
        } else {
          consecutiveErrors = 0;
          pausedErrorPath = null;
          lastSentPath = sentPath;
          if (started && !disabled) {
            emitSnapshot(data);
            postChannelMessage({ type: "snapshot", snapshot: data });
          }
        }
      }
    } catch {
      failed = true;
    } finally {
      inFlight = false;

      if (failed) {
        consecutiveErrors += 1;
      }

      if (started && !disabled && holdingLock && isVisible() && !pausedForIdle) {
        if (isIdleNow()) {
          handleIdleReached();
        } else if (
          pendingRouteHeartbeat &&
          reportedPath !== lastSentPath &&
          reportedPath !== pausedErrorPath
        ) {
          pendingRouteHeartbeat = false;
          void sendHeartbeat();
        } else if (pausedErrorPath !== null && pausedErrorPath === reportedPath) {
          clearHeartbeatTimer();
        } else if (clientErrorPaused && reportedPath !== pausedErrorPath) {
          pausedErrorPath = null;
          void sendHeartbeat();
        } else if (consecutiveErrors > 0) {
          const backoffMs = Math.min(
            maxBackoffMs,
            heartbeatIntervalMs * 2 ** Math.min(consecutiveErrors, 5),
          );
          scheduleHeartbeat(backoffMs);
        } else {
          scheduleHeartbeat(heartbeatIntervalMs);
        }
      }
    }
  }

  function sendLeaveBeacon(): void {
    const payload = JSON.stringify({ action: "leave", sessionId });
    let sent = false;

    if (sendBeaconFn) {
      try {
        sent = sendBeaconFn(endpoint, payload);
      } catch {
        sent = false;
      }
    }

    if (!sent && fetchFn) {
      try {
        void fetchFn(endpoint, {
          method: "POST",
          body: payload,
          keepalive: true,
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
        }).catch(() => {
          // Never surface errors during page unload.
        });
      } catch {
        // Never throw during page unload.
      }
    }
  }

  function announceTabOpen(): void {
    postChannelMessage(
      isVisible() ? { type: "tab-open", tabId, path: ownPath } : { type: "tab-open", tabId },
    );
  }

  function applyFollowerRoute(rawPath: string): void {
    if (!started || disabled || !holdingLock) return;
    const nextPath = sanitizeClientPath(rawPath);
    const changed = nextPath !== reportedPath;
    reportedPath = nextPath;

    if (pausedErrorPath !== null && pausedErrorPath !== nextPath) {
      pausedErrorPath = null;
      consecutiveErrors = 0;
    }

    if (!changed) return;

    lastActivityAt = now();
    pausedForIdle = false;

    if (!isVisible()) return;
    scheduleIdleCheck();

    if (pausedErrorPath === reportedPath) return;

    if (reportedPath !== lastSentPath) {
      if (inFlight) {
        pendingRouteHeartbeat = true;
      } else {
        clearHeartbeatTimer();
        void sendHeartbeat();
      }
    }
  }

  function reclaimOwnPath(): boolean {
    if (!started || disabled || !isVisible()) return false;
    const changed = reportedPath !== ownPath;
    reportedPath = ownPath;

    if (pausedErrorPath !== null && pausedErrorPath !== ownPath) {
      pausedErrorPath = null;
      consecutiveErrors = 0;
    }

    if (!changed) return false;

    if (holdingLock) {
      if (reportedPath !== lastSentPath && pausedErrorPath !== reportedPath) {
        if (inFlight) {
          pendingRouteHeartbeat = true;
        } else {
          clearHeartbeatTimer();
          void sendHeartbeat();
        }
        return true;
      }
      return false;
    }

    postChannelMessage({ type: "route", path: ownPath });
    return false;
  }

  const handleChannelMessage = (event: { data: unknown }): void => {
    const data = event.data;
    if (typeof data !== "object" || data === null) return;
    const msg = data as Record<string, unknown>;

    if (msg.type === "snapshot") {
      if (typeof msg.targetTabId === "string") {
        if (msg.targetTabId !== tabId || latestSnapshot !== null) {
          return;
        }
      }
      if (isValidMetricsSnapshot(msg.snapshot) && started && !disabled) {
        emitSnapshot(msg.snapshot);
      }
      return;
    }

    if (msg.type === "tab-open" && typeof msg.tabId === "string" && msg.tabId.length > 0) {
      if (msg.tabId === tabId) return;
      peerTabs.add(msg.tabId);
      postChannelMessage({ type: "tab-ack", tabId });
      if (latestSnapshot !== null && !disabled) {
        postChannelMessage({
          type: "snapshot",
          snapshot: latestSnapshot,
          targetTabId: msg.tabId,
        });
      }
      if (typeof msg.path === "string" && holdingLock && !disabled) {
        applyFollowerRoute(msg.path);
      }
      return;
    }

    if (msg.type === "tab-ack" && typeof msg.tabId === "string" && msg.tabId.length > 0) {
      if (msg.tabId !== tabId) {
        peerTabs.add(msg.tabId);
      }
      return;
    }

    if (msg.type === "tab-close" && typeof msg.tabId === "string" && msg.tabId.length > 0) {
      peerTabs.delete(msg.tabId);
      return;
    }

    if (msg.type === "route" && typeof msg.path === "string") {
      if (holdingLock && !disabled) {
        applyFollowerRoute(msg.path);
      }
      return;
    }

    if (msg.type === "disabled") {
      disabled = true;
      clearIdleTimer();
      stepDown();
    }
  };

  const handleVisibilityChange = (): void => {
    if (!started || disabled) return;
    if (isVisible()) {
      leaving = false;
      lastActivityAt = now();
      pausedForIdle = false;
      const triggeredHeartbeat = reclaimOwnPath();
      scheduleIdleCheck();
      if (!triggeredHeartbeat) {
        ensureLeadership();
      }
    } else {
      clearIdleTimer();
      stepDown();
    }
  };

  const handleFocus = (): void => {
    if (!started || disabled || !isVisible()) return;
    const currentTime = now();
    const wasPaused = pausedForIdle || currentTime - lastActivityAt >= idleTimeoutMs;
    lastActivityAt = currentTime;

    if (wasPaused) {
      pausedForIdle = false;
      scheduleIdleCheck();
    }

    const triggeredHeartbeat = reclaimOwnPath();

    if (wasPaused && !triggeredHeartbeat) {
      if (holdingLock) {
        triggerLeaderHeartbeat();
      } else {
        ensureLeadership();
      }
    }
  };

  const handleActivity = (): void => {
    if (!started || disabled) return;
    const currentTime = now();
    const wasPaused = pausedForIdle || currentTime - lastActivityAt >= idleTimeoutMs;
    const needsPathReclaim = isVisible() && reportedPath !== ownPath;
    if (!wasPaused && !needsPathReclaim && currentTime - lastActivityAt < activityThrottleMs) {
      return;
    }

    lastActivityAt = currentTime;

    if (wasPaused) {
      pausedForIdle = false;
      if (isVisible()) {
        scheduleIdleCheck();
      }
    }

    const triggeredHeartbeat = needsPathReclaim ? reclaimOwnPath() : false;

    if (wasPaused && !triggeredHeartbeat && isVisible()) {
      if (holdingLock) {
        triggerLeaderHeartbeat();
      } else {
        ensureLeadership();
      }
    }
  };

  const handlePageHide = (): void => {
    if (!started || leaving) return;
    leaving = true;
    clearIdleTimer();
    postChannelMessage({ type: "tab-close", tabId });
    stepDown();
    if (!disabled && peerTabs.size === 0) {
      sendLeaveBeacon();
    }
  };

  const handlePageShow = (event: Event): void => {
    if (!started) return;
    const persisted = Boolean((event as { persisted?: unknown }).persisted);
    if (!persisted) return;

    leaving = false;
    pausedForIdle = false;
    lastActivityAt = now();
    lastSentPath = null;
    pausedErrorPath = null;
    peerTabs.clear();

    if (win) {
      ownPath = sanitizeClientPath(win.location.pathname);
    }
    reportedPath = ownPath;

    announceTabOpen();

    if (isVisible() && !disabled) {
      scheduleIdleCheck();
      ensureLeadership();
    }
  };

  function start(): void {
    if (started) return;
    if (!win && !doc) return;

    started = true;
    leaving = false;
    pausedForIdle = false;
    pausedErrorPath = null;
    lastActivityAt = now();
    peerTabs.clear();
    if (win) {
      ownPath = sanitizeClientPath(win.location.pathname);
    }
    reportedPath = ownPath;

    if (createChannel) {
      try {
        channel = createChannel(BROADCAST_CHANNEL_NAME);
        channel.addEventListener("message", handleChannelMessage);
        announceTabOpen();
      } catch {
        channel = null;
      }
    }

    doc?.addEventListener("visibilitychange", handleVisibilityChange);
    win?.addEventListener("pagehide", handlePageHide);
    win?.addEventListener("pageshow", handlePageShow);
    win?.addEventListener("focus", handleFocus);
    for (const eventName of ACTIVITY_EVENTS) {
      win?.addEventListener(eventName, handleActivity, { passive: true });
    }

    if (isVisible() && !disabled) {
      scheduleIdleCheck();
      ensureLeadership();
    }
  }

  function stop(): void {
    if (!started) return;
    started = false;
    pendingRouteHeartbeat = false;
    clearIdleTimer();
    if (!leaving) {
      postChannelMessage({ type: "tab-close", tabId });
    }
    peerTabs.clear();
    stepDown();

    doc?.removeEventListener("visibilitychange", handleVisibilityChange);
    win?.removeEventListener("pagehide", handlePageHide);
    win?.removeEventListener("pageshow", handlePageShow);
    win?.removeEventListener("focus", handleFocus);
    for (const eventName of ACTIVITY_EVENTS) {
      win?.removeEventListener(eventName, handleActivity);
    }

    if (channel) {
      try {
        channel.removeEventListener("message", handleChannelMessage);
        channel.close();
      } catch {
        // Ignore teardown errors.
      }
      channel = null;
    }
  }

  function subscribe(listener: PresenceListener): () => void {
    listeners.add(listener);
    if (latestSnapshot !== null) {
      try {
        listener(latestSnapshot);
      } catch {
        // Isolate subscriber errors.
      }
    }
    return () => {
      listeners.delete(listener);
    };
  }

  function getLatest(): MetricsSnapshot | null {
    return latestSnapshot;
  }

  function notifyRouteChange(path: string): void {
    const nextPath = sanitizeClientPath(path);
    const changed = nextPath !== ownPath || nextPath !== reportedPath;
    ownPath = nextPath;
    reportedPath = nextPath;

    if (pausedErrorPath !== null && pausedErrorPath !== nextPath) {
      pausedErrorPath = null;
      consecutiveErrors = 0;
    }

    if (!started || disabled || !changed) return;

    lastActivityAt = now();
    pausedForIdle = false;

    if (!isVisible()) return;
    scheduleIdleCheck();

    if (pausedErrorPath === reportedPath) return;

    if (holdingLock) {
      if (reportedPath !== lastSentPath) {
        if (inFlight) {
          pendingRouteHeartbeat = true;
        } else {
          clearHeartbeatTimer();
          void sendHeartbeat();
        }
      }
    } else {
      postChannelMessage({ type: "route", path: nextPath });
      ensureLeadership();
    }
  }

  function isLeader(): boolean {
    return holdingLock;
  }

  return {
    sessionId,
    start,
    stop,
    subscribe,
    getLatest,
    notifyRouteChange,
    isLeader,
  };
}

let singleton: PresenceClient | null = null;

function getSingleton(): PresenceClient {
  if (!singleton) {
    singleton = createPresenceClient();
  }
  return singleton;
}

export function startPresence(): PresenceClient {
  const client = getSingleton();
  client.start();
  return client;
}

export function subscribePresence(listener: PresenceListener): () => void {
  return getSingleton().subscribe(listener);
}

export function getLatestPresence(): MetricsSnapshot | null {
  return singleton ? singleton.getLatest() : null;
}

export function notifyRouteChange(path: string): void {
  getSingleton().notifyRouteChange(path);
}
