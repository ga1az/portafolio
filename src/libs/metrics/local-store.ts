import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { getRecentUtcDayKeys, MS_PER_DAY, toUtcDayKey } from "./security";
import {
  MAX_VISIBLE_PEERS,
  PRESENCE_STALE_MS,
  type HeartbeatInput,
  type MetricsSnapshot,
  type MetricsStore,
  type PeerPresence,
} from "./types";

const DAILY_RETENTION_DAYS = 35;
const UTC_DAY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_MAX_PRESENCE = 500;
const DEFAULT_MAX_VISITORS = 100_000;
const DEFAULT_PERSIST_DEBOUNCE_MS = 250;
const FATAL_FS_ERROR_CODES = new Set(["EROFS", "EACCES", "EPERM"]);

interface LocalPresenceEntry {
  lastSeen: number;
  path: string;
  country: string | null;
  joinedAt: number;
}

interface PersistedMetricsData {
  version: 1;
  allVisitors: string[];
  dailyVisitors: Record<string, string[]>;
  presence?: Record<string, LocalPresenceEntry>;
}

export interface LocalMetricsStoreOptions {
  persistPath?: string;
  seedOffset?: number;
  staleMs?: number;
  maxPeers?: number;
  maxPresence?: number;
  maxVisitors?: number;
  persistDebounceMs?: number;
}

/**
 * Local in-memory (with optional debounced async atomic JSON persistence)
 * implementation of `MetricsStore`. Mirrors the exact semantics of
 * `UpstashMetricsStore` for local development and deterministic unit testing.
 */
export class LocalMetricsStore implements MetricsStore {
  readonly mode = "local" as const;

  private readonly persistPath?: string;
  private readonly seedOffset: number;
  private readonly staleMs: number;
  private readonly maxPeers: number;
  private readonly maxPresence: number;
  private readonly maxVisitors: number;
  private readonly persistDebounceMs: number;

  private readonly allVisitors = new Set<string>();
  private readonly dailyVisitors = new Map<string, Set<string>>();
  private readonly presence = new Map<string, LocalPresenceEntry>();

  private persistDisabled = false;
  private dirty = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightWrite: Promise<void> | null = null;

  constructor(options: LocalMetricsStoreOptions = {}) {
    this.persistPath = options.persistPath;
    this.seedOffset = Math.max(0, Math.floor(options.seedOffset ?? 0));
    this.staleMs = options.staleMs ?? PRESENCE_STALE_MS;
    this.maxPeers = Math.max(1, Math.floor(options.maxPeers ?? MAX_VISIBLE_PEERS));
    this.maxPresence = Math.max(
      1,
      Math.floor(options.maxPresence ?? DEFAULT_MAX_PRESENCE),
    );
    this.maxVisitors = Math.max(
      1,
      Math.floor(options.maxVisitors ?? DEFAULT_MAX_VISITORS),
    );
    this.persistDebounceMs = Math.max(
      0,
      Math.floor(options.persistDebounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS),
    );

    if (this.persistPath) {
      this.loadFromDisk(this.persistPath);
    }
  }

  async heartbeat(input: HeartbeatInput): Promise<MetricsSnapshot> {
    const now = input.now ?? Date.now();
    const todayKey = toUtcDayKey(now);

    this.addVisitorBounded(this.allVisitors, input.visitorHash);
    let todaySet = this.dailyVisitors.get(todayKey);
    if (!todaySet) {
      todaySet = new Set<string>();
      this.dailyVisitors.set(todayKey, todaySet);
    }
    this.addVisitorBounded(todaySet, input.visitorHash);

    this.pruneOldDailyBuckets(now);
    this.pruneStalePresence(now);

    const existing = this.presence.get(input.sessionId);
    const joinedAt = existing ? existing.joinedAt : now;

    if (!existing) {
      this.evictPresenceIfFull();
    }

    this.presence.set(input.sessionId, {
      lastSeen: now,
      path: input.path,
      country: input.country,
      joinedAt,
    });

    this.schedulePersist();
    return this.buildSnapshot(input.sessionId, now);
  }

  async leave(sessionId: string, now: number = Date.now()): Promise<void> {
    this.presence.delete(sessionId);
    this.pruneStalePresence(now);
    this.schedulePersist();
  }

  async snapshot(
    selfSessionId: string | null = null,
    now: number = Date.now(),
  ): Promise<MetricsSnapshot> {
    this.pruneOldDailyBuckets(now);
    this.pruneStalePresence(now);
    return this.buildSnapshot(selfSessionId, now);
  }

  /**
   * Immediately flushes any pending debounced disk persistence writes.
   * Primarily intended for tests and graceful shutdown.
   */
  async flush(): Promise<void> {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    while (
      this.inFlightWrite !== null ||
      (this.dirty && !this.persistDisabled && Boolean(this.persistPath))
    ) {
      if (this.inFlightWrite !== null) {
        await this.inFlightWrite;
      } else {
        await this.drainPersist();
      }
    }
  }

  private addVisitorBounded(set: Set<string>, visitorHash: string): void {
    if (set.has(visitorHash)) return;
    while (set.size >= this.maxVisitors) {
      const oldest = set.values().next().value;
      if (oldest === undefined) break;
      set.delete(oldest);
    }
    set.add(visitorHash);
  }

  private evictPresenceIfFull(): void {
    while (this.presence.size >= this.maxPresence) {
      let oldestId: string | null = null;
      let oldestSeen = Infinity;
      for (const [id, entry] of this.presence) {
        if (entry.lastSeen < oldestSeen) {
          oldestSeen = entry.lastSeen;
          oldestId = id;
        }
      }
      if (oldestId === null) break;
      this.presence.delete(oldestId);
    }
  }

  private pruneStalePresence(now: number): void {
    for (const [id, entry] of this.presence) {
      if (now - entry.lastSeen > this.staleMs) {
        this.presence.delete(id);
      }
    }
  }

  private pruneOldDailyBuckets(now: number): void {
    const cutoffKey = toUtcDayKey(now - DAILY_RETENTION_DAYS * MS_PER_DAY);
    for (const dayKey of this.dailyVisitors.keys()) {
      if (dayKey < cutoffKey) {
        this.dailyVisitors.delete(dayKey);
      }
    }
  }

  private countWindowUniques(now: number, days: number): number {
    const union = new Set<string>();
    for (const dayKey of getRecentUtcDayKeys(now, days)) {
      const bucket = this.dailyVisitors.get(dayKey);
      if (!bucket) continue;
      for (const visitor of bucket) {
        union.add(visitor);
      }
    }
    return union.size;
  }

  private buildSnapshot(
    selfSessionId: string | null,
    now: number,
  ): MetricsSnapshot {
    const last7d = this.countWindowUniques(now, 7);
    const last30d = this.countWindowUniques(now, 30);
    const all = this.allVisitors.size + this.seedOffset;

    const sortedEntries = Array.from(this.presence.entries()).sort((a, b) => {
      if (b[1].lastSeen !== a[1].lastSeen) {
        return b[1].lastSeen - a[1].lastSeen;
      }
      if (b[1].joinedAt !== a[1].joinedAt) {
        return b[1].joinedAt - a[1].joinedAt;
      }
      return a[0].localeCompare(b[0]);
    });

    const onlineCount = sortedEntries.length;
    const selected = sortedEntries.slice(0, this.maxPeers);

    if (selfSessionId && this.presence.has(selfSessionId)) {
      const selfIncluded = selected.some(([id]) => id === selfSessionId);
      if (!selfIncluded) {
        const selfEntry = this.presence.get(selfSessionId);
        if (selfEntry) {
          if (selected.length >= this.maxPeers) {
            selected[this.maxPeers - 1] = [selfSessionId, selfEntry];
          } else {
            selected.push([selfSessionId, selfEntry]);
          }
        }
      }
    }

    const peers: PeerPresence[] = selected.map(([id, entry]) => ({
      id,
      path: entry.path,
      country: entry.country,
      joinedAt: entry.joinedAt,
      isSelf: selfSessionId !== null && id === selfSessionId,
    }));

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

  private loadFromDisk(filePath: string): void {
    if (!existsSync(filePath)) return;

    try {
      const raw = readFileSync(filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return;
      }

      const data = parsed as Partial<PersistedMetricsData>;

      if (Array.isArray(data.allVisitors)) {
        for (const visitor of data.allVisitors) {
          if (typeof visitor === "string" && visitor.length > 0) {
            this.addVisitorBounded(this.allVisitors, visitor);
          }
        }
      }

      if (
        data.dailyVisitors &&
        typeof data.dailyVisitors === "object" &&
        !Array.isArray(data.dailyVisitors)
      ) {
        for (const [dayKey, visitors] of Object.entries(data.dailyVisitors)) {
          if (!UTC_DAY_REGEX.test(dayKey) || !Array.isArray(visitors)) continue;
          const set = new Set<string>();
          for (const visitor of visitors) {
            if (typeof visitor === "string" && visitor.length > 0) {
              this.addVisitorBounded(set, visitor);
            }
          }
          if (set.size > 0) {
            this.dailyVisitors.set(dayKey, set);
          }
        }
      }

      if (
        data.presence &&
        typeof data.presence === "object" &&
        !Array.isArray(data.presence)
      ) {
        for (const [sessionId, entry] of Object.entries(data.presence)) {
          if (
            entry &&
            typeof entry === "object" &&
            typeof entry.lastSeen === "number" &&
            Number.isFinite(entry.lastSeen) &&
            typeof entry.joinedAt === "number" &&
            Number.isFinite(entry.joinedAt) &&
            typeof entry.path === "string" &&
            (entry.country === null || typeof entry.country === "string")
          ) {
            if (!this.presence.has(sessionId)) {
              this.evictPresenceIfFull();
            }
            this.presence.set(sessionId, {
              lastSeen: entry.lastSeen,
              path: entry.path,
              country: entry.country,
              joinedAt: entry.joinedAt,
            });
          }
        }
      }
    } catch {
      // Corrupt or unreadable file — ignore safely and start clean.
      this.allVisitors.clear();
      this.dailyVisitors.clear();
      this.presence.clear();
    }
  }

  private schedulePersist(): void {
    if (!this.persistPath || this.persistDisabled) return;

    this.dirty = true;
    if (this.debounceTimer !== null || this.inFlightWrite !== null) {
      return;
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.drainPersist();
    }, this.persistDebounceMs);
    this.debounceTimer.unref?.();
  }

  private drainPersist(): Promise<void> {
    if (this.inFlightWrite !== null) {
      return this.inFlightWrite;
    }
    if (!this.dirty || !this.persistPath || this.persistDisabled) {
      return Promise.resolve();
    }

    const persistPath = this.persistPath;
    this.inFlightWrite = (async () => {
      while (this.dirty && !this.persistDisabled) {
        this.dirty = false;
        await this.writeSnapshotToDisk(persistPath);
      }
    })().finally(() => {
      this.inFlightWrite = null;
    });

    return this.inFlightWrite;
  }

  private async writeSnapshotToDisk(persistPath: string): Promise<void> {
    const payload: PersistedMetricsData = {
      version: 1,
      allVisitors: Array.from(this.allVisitors),
      dailyVisitors: Object.fromEntries(
        Array.from(this.dailyVisitors.entries()).map(([day, set]) => [
          day,
          Array.from(set),
        ]),
      ),
      presence: Object.fromEntries(this.presence.entries()),
    };

    const tmpPath = `${persistPath}.${process.pid}.${Date.now()}.${Math.random()
      .toString(36)
      .slice(2, 8)}.tmp`;

    try {
      await mkdir(dirname(persistPath), { recursive: true });
      await writeFile(tmpPath, JSON.stringify(payload), "utf8");
      await rename(tmpPath, persistPath);
    } catch (err) {
      await unlink(tmpPath).catch(() => {});

      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : undefined;

      if (code && FATAL_FS_ERROR_CODES.has(code)) {
        this.persistDisabled = true;
        this.dirty = false;
        console.warn(
          `[metrics] Disabling local metrics disk persistence (${code}):`,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }

      console.warn(
        "[metrics] Failed to persist local metrics:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}
