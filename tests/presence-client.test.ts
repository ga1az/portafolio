/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import {
  LEADER_LOCK_NAME,
  METRICS_ENDPOINT,
  SESSION_STORAGE_KEY,
  createPresenceClient,
  isValidMetricsSnapshot,
  sanitizeClientPath,
  type BroadcastChannelLike,
  type DocumentLike,
  type FetchResponseLike,
  type LockManagerLike,
  type LockManagerSnapshotLike,
  type PresenceClientDeps,
  type StorageLike,
  type WindowLike,
} from "../src/libs/metrics/client";
import {
  PRESENCE_EVENT_NAME,
  SESSION_ID_REGEX,
  type MetricsSnapshot,
} from "../src/libs/metrics/types";

interface ScheduledTask {
  id: number;
  runAt: number;
  cb: () => void;
  cleared: boolean;
}

class FakeClock {
  private current = 1_700_000_000_000;
  private nextId = 1;
  private tasks: ScheduledTask[] = [];

  now = (): number => this.current;

  setTimeout = (cb: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const id = this.nextId++;
    this.tasks.push({
      id,
      runAt: this.current + Math.max(0, ms),
      cb,
      cleared: false,
    });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  clearTimeout = (id: ReturnType<typeof setTimeout>): void => {
    const numeric = id as unknown as number;
    const task = this.tasks.find((t) => t.id === numeric);
    if (task) task.cleared = true;
  };

  pendingTimers(): number {
    return this.tasks.filter((t) => !t.cleared).length;
  }

  async flushMicrotasks(rounds = 8): Promise<void> {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  }

  async advance(ms: number): Promise<void> {
    const target = this.current + ms;
    while (true) {
      await this.flushMicrotasks();
      const due = this.tasks
        .filter((t) => !t.cleared && t.runAt <= target)
        .sort((a, b) => a.runAt - b.runAt || a.id - b.id);
      if (due.length === 0) break;
      const next = due[0]!;
      next.cleared = true;
      this.current = next.runAt;
      next.cb();
      await this.flushMicrotasks();
    }
    this.current = target;
    await this.flushMicrotasks();
  }
}

class FakeStorage implements StorageLike {
  private map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

class ThrowingStorage implements StorageLike {
  getItem(_key: string): string | null {
    throw new Error("SecurityError: storage denied");
  }

  setItem(_key: string, _value: string): void {
    throw new Error("QuotaExceededError: storage denied");
  }
}

class FakeEventTarget {
  private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    _options?: boolean | AddEventListenerOptions,
  ): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    _options?: boolean | EventListenerOptions,
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  emit(type: string, event: Event = new Event(type)): boolean {
    const set = this.listeners.get(type);
    if (!set) return true;
    for (const listener of Array.from(set)) {
      if (typeof listener === "function") {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
    return true;
  }
}

class FakeDocument extends FakeEventTarget implements DocumentLike {
  visibilityState: DocumentVisibilityState;

  constructor(initial: DocumentVisibilityState = "visible") {
    super();
    this.visibilityState = initial;
  }

  setVisibility(state: DocumentVisibilityState): void {
    if (this.visibilityState === state) return;
    this.visibilityState = state;
    this.emit("visibilitychange");
  }
}

class FakeWindow extends FakeEventTarget implements WindowLike {
  location: { pathname: string };
  dispatchedEvents: Event[] = [];

  constructor(pathname = "/") {
    super();
    this.location = { pathname };
  }

  dispatchEvent(event: Event): boolean {
    this.dispatchedEvents.push(event);
    return this.emit(event.type, event);
  }
}

class FakeBroadcastBus {
  private channels = new Map<string, Set<FakeBroadcastChannel>>();

  create = (name: string): BroadcastChannelLike => {
    const channel = new FakeBroadcastChannel(name, this);
    let set = this.channels.get(name);
    if (!set) {
      set = new Set();
      this.channels.set(name, set);
    }
    set.add(channel);
    return channel;
  };

  broadcast(sender: FakeBroadcastChannel, name: string, data: unknown): void {
    const set = this.channels.get(name);
    if (!set) return;
    for (const peer of Array.from(set)) {
      if (peer !== sender && !peer.closed) {
        peer.deliver(data);
      }
    }
  }

  unregister(channel: FakeBroadcastChannel): void {
    this.channels.get(channel.name)?.delete(channel);
  }
}

class FakeBroadcastChannel implements BroadcastChannelLike {
  closed = false;
  private listeners = new Set<(event: { data: unknown }) => void>();

  constructor(
    readonly name: string,
    private readonly bus: FakeBroadcastBus,
  ) {}

  postMessage(message: unknown): void {
    if (this.closed) throw new Error("Channel is closed");
    this.bus.broadcast(this, this.name, structuredClone(message));
  }

  addEventListener(_type: "message", listener: (event: { data: unknown }) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "message", listener: (event: { data: unknown }) => void): void {
    this.listeners.delete(listener);
  }

  deliver(data: unknown): void {
    for (const listener of Array.from(this.listeners)) {
      listener({ data });
    }
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
    this.bus.unregister(this);
  }
}

interface PendingLockEntry {
  name: string;
  signal?: AbortSignal;
  onAbort?: () => void;
  grant: () => void;
  reject: (err: unknown) => void;
}

class FakeLockManager implements LockManagerLike {
  private held = new Set<string>();
  private queues = new Map<string, PendingLockEntry[]>();

  request<T>(
    name: string,
    options: { signal?: AbortSignal; ifAvailable?: boolean; mode?: "exclusive" | "shared" },
    callback: (lock: unknown) => Promise<T> | T,
  ): Promise<T> {
    if (options.signal?.aborted) {
      return Promise.reject(new DOMException("The request was aborted.", "AbortError"));
    }

    return new Promise<T>((resolve, reject) => {
      const run = () => {
        this.held.add(name);
        Promise.resolve()
          .then(() => callback({ name, mode: options.mode ?? "exclusive" }))
          .then(
            (value) => {
              this.release(name);
              resolve(value);
            },
            (err) => {
              this.release(name);
              reject(err);
            },
          );
      };

      if (!this.held.has(name)) {
        run();
        return;
      }

      const queue = this.queues.get(name) ?? [];
      this.queues.set(name, queue);

      const entry: PendingLockEntry = {
        name,
        signal: options.signal,
        grant: () => {
          if (entry.signal && entry.onAbort) {
            entry.signal.removeEventListener("abort", entry.onAbort);
          }
          run();
        },
        reject,
      };

      if (options.signal) {
        entry.onAbort = () => {
          const idx = queue.indexOf(entry);
          if (idx !== -1) {
            queue.splice(idx, 1);
            reject(new DOMException("The request was aborted.", "AbortError"));
          }
        };
        options.signal.addEventListener("abort", entry.onAbort, { once: true });
      }

      queue.push(entry);
    });
  }

  private release(name: string): void {
    this.held.delete(name);
    const queue = this.queues.get(name);
    if (!queue || queue.length === 0) return;
    const next = queue.shift()!;
    next.grant();
  }

  async query(): Promise<LockManagerSnapshotLike> {
    const held = Array.from(this.held).map((name) => ({ name }));
    const pending: Array<{ name: string }> = [];
    for (const [name, queue] of this.queues.entries()) {
      for (let i = 0; i < queue.length; i++) {
        pending.push({ name });
      }
    }
    return { held, pending };
  }
}

function makeSnapshot(overrides: Partial<MetricsSnapshot> = {}): MetricsSnapshot {
  return {
    enabled: true,
    mode: "local",
    unique: { all: 42, last7d: 12, last30d: 30 },
    onlineCount: 3,
    me: "selfSession12345",
    peers: [
      {
        id: "selfSession12345",
        path: "/",
        country: "CL",
        joinedAt: 1_700_000_000_000,
        isSelf: true,
      },
    ],
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeJsonResponse(body: unknown, status = 200): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

interface RecordedFetch {
  url: string;
  body: Record<string, unknown>;
  init?: RequestInit;
}

interface RecordedBeacon {
  url: string;
  data: BodyInit | null | undefined;
}

function createPageShowEvent(persisted: boolean): Event {
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: persisted });
  return event;
}

function createHarness(overrides: Partial<PresenceClientDeps> = {}) {
  const clock = new FakeClock();
  const storage = new FakeStorage();
  const bus = new FakeBroadcastBus();
  const locks = new FakeLockManager();
  const fetchCalls: RecordedFetch[] = [];
  const beaconCalls: RecordedBeacon[] = [];
  let fetchHandler: (
    url: string,
    body: Record<string, unknown>,
  ) => Promise<FetchResponseLike> | FetchResponseLike = (_url, body) =>
    makeJsonResponse(
      makeSnapshot({
        me: String(body.sessionId ?? ""),
        updatedAt: clock.now(),
      }),
    );

  const fetchMock = async (url: string, init?: RequestInit): Promise<FetchResponseLike> => {
    const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    fetchCalls.push({ url, body: parsed, init });
    return await fetchHandler(url, parsed);
  };

  const sendBeaconMock = (url: string, data?: BodyInit | null): boolean => {
    beaconCalls.push({ url, data });
    return true;
  };

  const createTab = (
    tabOverrides: Partial<PresenceClientDeps> & {
      pathname?: string;
      visibility?: DocumentVisibilityState;
    } = {},
  ) => {
    const win = new FakeWindow(tabOverrides.pathname ?? "/");
    const doc = new FakeDocument(tabOverrides.visibility ?? "visible");
    const client = createPresenceClient({
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      storage,
      locks,
      createBroadcastChannel: bus.create,
      fetch: fetchMock,
      sendBeacon: sendBeaconMock,
      window: win,
      document: doc,
      ...overrides,
      ...tabOverrides,
    });
    return { client, win, doc };
  };

  return {
    clock,
    storage,
    bus,
    locks,
    fetchCalls,
    beaconCalls,
    setFetchHandler(
      handler: (
        url: string,
        body: Record<string, unknown>,
      ) => Promise<FetchResponseLike> | FetchResponseLike,
    ) {
      fetchHandler = handler;
    },
    createTab,
  };
}

describe("presence client", () => {
  test("persists a valid sessionId in localStorage and reuses it across tabs", () => {
    const h = createHarness();
    const tabA = h.createTab();
    const tabB = h.createTab();

    expect(SESSION_ID_REGEX.test(tabA.client.sessionId)).toBe(true);
    expect(tabA.client.sessionId.length).toBe(16);
    expect(h.storage.getItem(SESSION_STORAGE_KEY)).toBe(tabA.client.sessionId);
    expect(tabB.client.sessionId).toBe(tabA.client.sessionId);
  });

  test("replaces corrupted stored sessionId and falls back in memory when storage throws", () => {
    const h = createHarness();
    h.storage.setItem(SESSION_STORAGE_KEY, "bad id!");
    const healed = h.createTab();
    expect(SESSION_ID_REGEX.test(healed.client.sessionId)).toBe(true);
    expect(h.storage.getItem(SESSION_STORAGE_KEY)).toBe(healed.client.sessionId);

    const privateTab = h.createTab({ storage: new ThrowingStorage() });
    expect(SESSION_ID_REGEX.test(privateTab.client.sessionId)).toBe(true);
    expect(privateTab.client.sessionId.length).toBe(16);
  });

  test("sends heartbeat payload, notifies subscribers, replays latest, and dispatches site:presence event", async () => {
    const h = createHarness();
    const { client, win } = h.createTab({ pathname: "/blog/hello" });

    const received: MetricsSnapshot[] = [];
    const unsubscribe = client.subscribe((snap) => received.push(snap));

    client.start();
    await h.clock.flushMicrotasks();

    expect(h.fetchCalls.length).toBe(1);
    expect(h.fetchCalls[0]!.url).toBe(METRICS_ENDPOINT);
    expect(h.fetchCalls[0]!.body).toEqual({
      action: "heartbeat",
      sessionId: client.sessionId,
      path: "/blog/hello",
    });
    expect(received.length).toBe(1);
    expect(received[0]!.onlineCount).toBe(3);
    expect(client.getLatest()).toEqual(received[0]!);

    const presenceEvents = win.dispatchedEvents.filter((e) => e.type === PRESENCE_EVENT_NAME);
    expect(presenceEvents.length).toBe(1);
    expect((presenceEvents[0] as CustomEvent<MetricsSnapshot>).detail).toEqual(received[0]!);

    // Late subscribers receive the cached snapshot immediately.
    const lateReceived: MetricsSnapshot[] = [];
    const unsubLate = client.subscribe((snap) => lateReceived.push(snap));
    expect(lateReceived).toEqual([received[0]!]);

    // Periodic heartbeat runs after 25s.
    await h.clock.advance(25_000);
    expect(h.fetchCalls.length).toBe(2);
    expect(received.length).toBe(2);

    unsubscribe();
    unsubLate();
    client.stop();
  });

  test("multi-tab coordination: only leader polls; followers receive broadcasts and hello reply", async () => {
    const h = createHarness();
    const tabA = h.createTab({ pathname: "/" });
    const tabB = h.createTab({ pathname: "/works" });

    const seenA: MetricsSnapshot[] = [];
    const seenB: MetricsSnapshot[] = [];
    tabA.client.subscribe((s) => seenA.push(s));
    tabB.client.subscribe((s) => seenB.push(s));

    tabA.client.start();
    tabB.client.start();
    await h.clock.flushMicrotasks();

    expect(tabA.client.isLeader()).toBe(true);
    expect(tabB.client.isLeader()).toBe(false);
    expect(h.fetchCalls.length).toBe(1);
    expect(seenA.length).toBe(1);
    expect(seenB.length).toBe(1);
    expect(seenB[0]).toEqual(seenA[0]);

    // Follower also dispatched site:presence CustomEvent.
    const eventsB = tabB.win.dispatchedEvents.filter((e) => e.type === PRESENCE_EVENT_NAME);
    expect(eventsB.length).toBe(1);

    // Advance across two full heartbeat cycles — still only 1 fetch per interval (from leader).
    await h.clock.advance(50_000);
    expect(h.fetchCalls.length).toBe(3);
    expect(seenA.length).toBe(3);
    expect(seenB.length).toBe(3);

    // Newly opened Tab C on the same path receives cached snapshot immediately via "tab-open" without fetching.
    const tabC = h.createTab({ pathname: "/" });
    const seenC: MetricsSnapshot[] = [];
    tabC.client.subscribe((s) => seenC.push(s));
    tabC.client.start();
    await h.clock.flushMicrotasks();

    expect(tabC.client.isLeader()).toBe(false);
    expect(h.fetchCalls.length).toBe(3);
    expect(seenC.length).toBe(1);
    expect(seenC[0]).toEqual(seenA[2]);

    // Newly opened visible Tab D on a different path receives cached snapshot AND informs leader of its route.
    const tabD = h.createTab({ pathname: "/blog" });
    const seenD: MetricsSnapshot[] = [];
    tabD.client.subscribe((s) => seenD.push(s));
    tabD.client.start();
    await h.clock.flushMicrotasks();

    expect(tabD.client.isLeader()).toBe(false);
    expect(h.fetchCalls.length).toBe(4);
    expect(h.fetchCalls[3]!.body.path).toBe("/blog");
    expect(seenD.length).toBe(2); // immediate cached snapshot + fresh snapshot for /blog

    tabA.client.stop();
    tabB.client.stop();
    tabC.client.stop();
    tabD.client.stop();
  });

  test("visibility handoff: hiding leader passes lock to visible follower without sending leave", async () => {
    const h = createHarness();
    const tabA = h.createTab({ pathname: "/" });
    const tabB = h.createTab({ pathname: "/blog" });

    tabA.client.start();
    tabB.client.start();
    await h.clock.flushMicrotasks();

    expect(tabA.client.isLeader()).toBe(true);
    expect(tabB.client.isLeader()).toBe(false);
    expect(h.fetchCalls.length).toBe(1);

    // Hide leader Tab A -> Tab B immediately takes leadership and sends its heartbeat.
    tabA.doc.setVisibility("hidden");
    await h.clock.flushMicrotasks();

    expect(tabA.client.isLeader()).toBe(false);
    expect(tabB.client.isLeader()).toBe(true);
    expect(h.beaconCalls.length).toBe(0);
    expect(h.fetchCalls.length).toBe(2);
    expect(h.fetchCalls[1]!.body.path).toBe("/blog");

    // Tab A becomes visible again -> waits behind Tab B without calling fetch.
    tabA.doc.setVisibility("visible");
    await h.clock.flushMicrotasks();

    expect(tabA.client.isLeader()).toBe(false);
    expect(tabB.client.isLeader()).toBe(true);
    expect(h.fetchCalls.length).toBe(2);

    const state = await h.locks.query();
    expect(state.held?.filter((l) => l.name === LEADER_LOCK_NAME).length).toBe(1);
    expect(state.pending?.filter((l) => l.name === LEADER_LOCK_NAME).length).toBe(1);

    tabA.client.stop();
    tabB.client.stop();
  });

  test("last-tab pagehide fires sendBeacon leave synchronously without awaiting locks.query; handoff pagehide skips leave", async () => {
    const h = createHarness();
    let lockQueryCalls = 0;
    const origQuery = h.locks.query.bind(h.locks);
    h.locks.query = async () => {
      lockQueryCalls += 1;
      return origQuery();
    };

    const tabA = h.createTab({ pathname: "/" });
    const tabB = h.createTab({ pathname: "/works" });

    tabA.client.start();
    tabB.client.start();
    await h.clock.flushMicrotasks();

    // Closing leader while Tab B is open -> NO leave beacon, lock released synchronously for handoff.
    tabA.win.emit("pagehide");
    expect(h.beaconCalls.length).toBe(0);
    expect(tabA.client.isLeader()).toBe(false);
    expect(lockQueryCalls).toBe(0);

    await h.clock.flushMicrotasks();
    expect(tabB.client.isLeader()).toBe(true);

    // Closing Tab B (now the last tab) -> sends leave beacon SYNCHRONOUSLY as plain UTF-8 JSON string!
    tabB.win.emit("pagehide");
    // Assert BEFORE flushing microtasks to guarantee synchronous delivery during pagehide.
    expect(h.beaconCalls.length).toBe(1);
    expect(lockQueryCalls).toBe(0);
    expect(h.beaconCalls[0]!.url).toBe(METRICS_ENDPOINT);
    expect(typeof h.beaconCalls[0]!.data).toBe("string");
    const payload = JSON.parse(h.beaconCalls[0]!.data as string);
    expect(payload).toEqual({ action: "leave", sessionId: tabB.client.sessionId });

    tabA.client.stop();
    tabB.client.stop();
  });

  test("closing a hidden tab as the last tab fires sendBeacon leave synchronously, and falls back to keepalive fetch", async () => {
    // Case 1: Single tab becomes hidden (releasing Web Lock), then closes -> still sends leave beacon.
    const h = createHarness();
    const tab = h.createTab({ pathname: "/" });
    tab.client.start();
    await h.clock.flushMicrotasks();
    expect(tab.client.isLeader()).toBe(true);

    tab.doc.setVisibility("hidden");
    await h.clock.flushMicrotasks();
    expect(tab.client.isLeader()).toBe(false);

    tab.win.emit("pagehide");
    expect(h.beaconCalls.length).toBe(1);
    expect(JSON.parse(h.beaconCalls[0]!.data as string)).toEqual({
      action: "leave",
      sessionId: tab.client.sessionId,
    });
    tab.client.stop();

    // Case 2: sendBeacon returns false -> falls back synchronously to keepalive fetch with text/plain.
    const hFallback = createHarness({ sendBeacon: () => false });
    const tabF = hFallback.createTab({ pathname: "/works" });
    tabF.client.start();
    await hFallback.clock.flushMicrotasks();
    expect(hFallback.fetchCalls.length).toBe(1);

    tabF.win.emit("pagehide");
    expect(hFallback.fetchCalls.length).toBe(2);
    expect(hFallback.fetchCalls[1]!.url).toBe(METRICS_ENDPOINT);
    expect(hFallback.fetchCalls[1]!.body).toEqual({
      action: "leave",
      sessionId: tabF.client.sessionId,
    });
    expect(hFallback.fetchCalls[1]!.init?.keepalive).toBe(true);
    expect(hFallback.fetchCalls[1]!.init?.headers).toEqual({
      "Content-Type": "text/plain;charset=UTF-8",
    });
    tabF.client.stop();

    // Case 3: sendBeacon unavailable (null) -> falls back synchronously to keepalive fetch.
    const hNoBeacon = createHarness({ sendBeacon: null });
    const tabN = hNoBeacon.createTab({ pathname: "/" });
    tabN.client.start();
    await hNoBeacon.clock.flushMicrotasks();
    tabN.win.emit("pagehide");
    expect(hNoBeacon.fetchCalls.length).toBe(2);
    expect(hNoBeacon.fetchCalls[1]!.body).toEqual({
      action: "leave",
      sessionId: tabN.client.sessionId,
    });
    expect(hNoBeacon.fetchCalls[1]!.init?.keepalive).toBe(true);
    tabN.client.stop();
  });

  test("pageshow bfcache restore clears leaving state, re-announces tab-open, and resumes heartbeats", async () => {
    const h = createHarness();
    const tabA = h.createTab({ pathname: "/blog" });
    const tabB = h.createTab({ pathname: "/works" });

    tabA.client.start();
    tabB.client.start();
    await h.clock.flushMicrotasks();
    expect(tabA.client.isLeader()).toBe(true);
    expect(h.fetchCalls.length).toBe(1);

    // Non-persisted pageshow is a no-op.
    tabA.win.emit("pageshow", createPageShowEvent(false));
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(1);

    // Tab A enters bfcache via pagehide -> hands off to Tab B without leave beacon.
    tabA.win.emit("pagehide");
    expect(h.beaconCalls.length).toBe(0);
    await h.clock.flushMicrotasks();
    expect(tabA.client.isLeader()).toBe(false);
    expect(tabB.client.isLeader()).toBe(true);

    // While Tab A is frozen in bfcache, Tab B closes and sends leave beacon.
    tabB.win.emit("pagehide");
    expect(h.beaconCalls.length).toBe(1);
    tabB.client.stop();
    await h.clock.flushMicrotasks();

    // User navigates back to Tab A from bfcache (pageshow with persisted: true).
    const fetchesBeforeRestore = h.fetchCalls.length;
    tabA.win.emit("pageshow", createPageShowEvent(true));
    await h.clock.flushMicrotasks();

    expect(tabA.client.isLeader()).toBe(true);
    expect(h.fetchCalls.length).toBe(fetchesBeforeRestore + 1);
    expect(h.fetchCalls[h.fetchCalls.length - 1]!.body.path).toBe("/blog");

    // Periodic heartbeats resume cleanly.
    await h.clock.advance(25_000);
    expect(h.fetchCalls.length).toBe(fetchesBeforeRestore + 2);

    // Because stale peerTabs were cleared on bfcache restore, closing Tab A now fires leave beacon!
    tabA.win.emit("pagehide");
    expect(h.beaconCalls.length).toBe(2);

    tabA.client.stop();
  });

  test("preserves leader ownPath when follower broadcasts route and reclaims ownPath on focus/activity/visibility", async () => {
    const h = createHarness();
    const tabA = h.createTab({ pathname: "/" });
    const tabB = h.createTab({ pathname: "/works" });

    tabA.client.start();
    await h.clock.flushMicrotasks();
    expect(tabA.client.isLeader()).toBe(true);
    expect(h.fetchCalls.length).toBe(1);
    expect(h.fetchCalls[0]!.body.path).toBe("/");

    // Opening visible follower Tab B announces its initial path /works via tab-open.
    tabB.client.start();
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(2);
    expect(h.fetchCalls[1]!.body.path).toBe("/works");

    // Follower navigates to /blog/post-1 -> leader reports /blog/post-1 without losing ownPath "/".
    tabB.client.notifyRouteChange("/blog/post-1");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(3);
    expect(h.fetchCalls[2]!.body.path).toBe("/blog/post-1");

    // User focuses leader Tab A -> leader reclaims its ownPath "/" immediately!
    tabA.win.emit("focus");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(4);
    expect(h.fetchCalls[3]!.body.path).toBe("/");

    // Follower navigates again -> leader reports /blog/post-2.
    tabB.client.notifyRouteChange("/blog/post-2");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(5);
    expect(h.fetchCalls[4]!.body.path).toBe("/blog/post-2");

    // User interacts with leader Tab A (pointerdown) -> reclaims ownPath "/" even within throttle window!
    tabA.win.emit("pointerdown");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(6);
    expect(h.fetchCalls[5]!.body.path).toBe("/");

    // Hidden follower tab opening does NOT hijack leader's reportedPath.
    const tabHidden = h.createTab({ pathname: "/secret-bg", visibility: "hidden" });
    tabHidden.client.start();
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(6);

    tabA.client.stop();
    tabB.client.stop();
    tabHidden.client.stop();
  });

  test("follower pagehide aborts its pending lock without sending leave, and follower route changes forward to leader", async () => {
    const h = createHarness();
    const tabA = h.createTab({ pathname: "/" });
    const tabB = h.createTab({ pathname: "/works" });

    tabA.client.start();
    tabB.client.start();
    await h.clock.flushMicrotasks();

    expect(tabA.client.isLeader()).toBe(true);
    expect(tabB.client.isLeader()).toBe(false);
    expect(h.fetchCalls.length).toBe(1);

    // Follower navigates -> leader picks up the new path and sends an updated heartbeat.
    tabB.client.notifyRouteChange("/blog/post-1");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(2);
    expect(h.fetchCalls[1]!.body.path).toBe("/blog/post-1");

    // Follower closes -> no leave beacon, pending lock request is cancelled.
    tabB.win.emit("pagehide");
    await h.clock.flushMicrotasks();
    expect(h.beaconCalls.length).toBe(0);
    expect(tabA.client.isLeader()).toBe(true);

    // Now leader closes as the sole remaining tab -> sends leave beacon.
    tabA.win.emit("pagehide");
    await h.clock.flushMicrotasks();
    expect(h.beaconCalls.length).toBe(1);

    tabA.client.stop();
    tabB.client.stop();
  });

  test("works gracefully without navigator.locks and sends leave on pagehide", async () => {
    const h = createHarness({ locks: null, createBroadcastChannel: null });
    const { client, win, doc } = h.createTab({ pathname: "/" });

    client.start();
    await h.clock.flushMicrotasks();

    expect(client.isLeader()).toBe(true);
    expect(h.fetchCalls.length).toBe(1);

    doc.setVisibility("hidden");
    await h.clock.advance(50_000);
    expect(h.fetchCalls.length).toBe(1);

    doc.setVisibility("visible");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(2);

    win.emit("pagehide");
    await h.clock.flushMicrotasks();
    expect(h.beaconCalls.length).toBe(1);

    client.stop();
  });

  test("idle timeout pauses heartbeats and user activity resumes cleanly (with debounce)", async () => {
    const h = createHarness({
      heartbeatIntervalMs: 10_000,
      idleTimeoutMs: 25_000,
      minHeartbeatGapMs: 3_000,
    });
    const { client, win, doc } = h.createTab({ pathname: "/" });

    client.start();
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(1); // t = 0

    // Advance 10s -> heartbeat #2; advance 10s -> heartbeat #3 (t = 20s).
    await h.clock.advance(20_000);
    expect(h.fetchCalls.length).toBe(3);

    // Advance another 40s (t = 60s, idle reached at t = 25s) -> no more heartbeats!
    await h.clock.advance(40_000);
    expect(h.fetchCalls.length).toBe(3);
    expect(client.isLeader()).toBe(false);

    // User interacts via keydown -> immediately resumes leadership and sends heartbeat #4.
    win.emit("keydown");
    await h.clock.flushMicrotasks();
    expect(client.isLeader()).toBe(true);
    expect(h.fetchCalls.length).toBe(4);

    // Rapid hide/show within minHeartbeatGapMs (1s < 3s) does NOT spam immediately.
    await h.clock.advance(1_000);
    doc.setVisibility("hidden");
    await h.clock.flushMicrotasks();
    doc.setVisibility("visible");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(4);

    // Once remaining gap (2s) elapses, fresh heartbeat fires.
    await h.clock.advance(2_000);
    expect(h.fetchCalls.length).toBe(5);

    client.stop();
  });

  test("route changes update path without duplicating timers and handle in-flight requests", async () => {
    const h = createHarness();
    const { client } = h.createTab({ pathname: "/" });

    // Idempotent start() never stacks timers or listeners.
    client.start();
    client.start();
    client.start();
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(1);

    // Calling notifyRouteChange with the same path is a no-op.
    client.notifyRouteChange("/");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(1);

    // Navigating to a new route immediately sends an updated heartbeat (even < 3s).
    await h.clock.advance(500);
    client.notifyRouteChange("/es/blog/?ref=home#top");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(2);
    expect(h.fetchCalls[1]!.body.path).toBe("/es/blog/");

    // Only one periodic timer exists: advancing 25s fires exactly one heartbeat.
    await h.clock.advance(25_000);
    expect(h.fetchCalls.length).toBe(3);

    // Route change during an in-flight heartbeat triggers a follow-up heartbeat for the new path.
    let resolvePending!: (res: FetchResponseLike) => void;
    h.setFetchHandler(
      (_url, body) =>
        new Promise<FetchResponseLike>((resolve) => {
          if (body.path === "/works") {
            resolvePending = resolve;
          } else {
            resolve(makeJsonResponse(makeSnapshot({ updatedAt: h.clock.now() })));
          }
        }),
    );

    client.notifyRouteChange("/works");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(4);
    expect(h.fetchCalls[3]!.body.path).toBe("/works");

    client.notifyRouteChange("/blog");
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(4); // still waiting for /works fetch

    resolvePending(makeJsonResponse(makeSnapshot({ updatedAt: h.clock.now() })));
    await h.clock.flushMicrotasks();
    expect(h.fetchCalls.length).toBe(5);
    expect(h.fetchCalls[4]!.body.path).toBe("/blog");

    client.stop();
  });

  test("degrades silently on { enabled: false }, malformed payloads, HTTP errors, and network failures", async () => {
    // Case 1: { enabled: false } stops polling and propagates disable to sibling tab.
    const hDisabled = createHarness();
    hDisabled.setFetchHandler(() => makeJsonResponse({ enabled: false }));

    const tabA = hDisabled.createTab();
    const tabB = hDisabled.createTab();
    const receivedA: MetricsSnapshot[] = [];
    const receivedB: MetricsSnapshot[] = [];
    tabA.client.subscribe((s) => receivedA.push(s));
    tabB.client.subscribe((s) => receivedB.push(s));

    tabA.client.start();
    tabB.client.start();
    await hDisabled.clock.flushMicrotasks();

    expect(hDisabled.fetchCalls.length).toBe(1);
    expect(receivedA.length).toBe(0);
    expect(receivedB.length).toBe(0);
    expect(tabA.client.getLatest()).toBeNull();

    // Even after advancing far into the future and changing route, neither tab polls again.
    await hDisabled.clock.advance(120_000);
    tabA.client.notifyRouteChange("/blog");
    tabB.doc.setVisibility("hidden");
    tabB.doc.setVisibility("visible");
    await hDisabled.clock.flushMicrotasks();
    expect(hDisabled.fetchCalls.length).toBe(1);

    tabA.client.stop();
    tabB.client.stop();

    // Case 2: Malformed responses, HTTP 500, and rejected fetches back off cleanly and recover.
    const hErr = createHarness({ heartbeatIntervalMs: 10_000, maxBackoffMs: 60_000 });
    let attempt = 0;
    hErr.setFetchHandler(() => {
      attempt += 1;
      if (attempt === 1) return makeJsonResponse({ enabled: true, onlineCount: "nope" }); // malformed
      if (attempt === 2) return makeJsonResponse({ error: "boom" }, 500); // HTTP 500
      if (attempt === 3) return Promise.reject(new Error("network down")); // network error
      return makeJsonResponse(makeSnapshot({ onlineCount: 7, updatedAt: hErr.clock.now() }));
    });

    const tab = hErr.createTab();
    const seen: MetricsSnapshot[] = [];
    tab.client.subscribe((s) => seen.push(s));

    tab.client.start();
    await hErr.clock.flushMicrotasks();
    expect(attempt).toBe(1);
    expect(seen.length).toBe(0);
    expect(tab.client.getLatest()).toBeNull();

    // Error 1 -> backoff 10s * 2^1 = 20s (not 10s).
    await hErr.clock.advance(10_000);
    expect(attempt).toBe(1);
    await hErr.clock.advance(10_000);
    expect(attempt).toBe(2);
    expect(seen.length).toBe(0);

    // Error 2 -> backoff 10s * 2^2 = 40s.
    await hErr.clock.advance(39_000);
    expect(attempt).toBe(2);
    await hErr.clock.advance(1_000);
    expect(attempt).toBe(3);
    expect(seen.length).toBe(0);

    // Error 3 -> backoff capped at maxBackoffMs = 60s.
    await hErr.clock.advance(60_000);
    expect(attempt).toBe(4);
    expect(seen.length).toBe(1);
    expect(seen[0]!.onlineCount).toBe(7);

    // After recovery, cadence returns to normal 10s interval.
    await hErr.clock.advance(10_000);
    expect(attempt).toBe(5);
    expect(seen.length).toBe(2);

    tab.client.stop();
  });

  test("pauses polling on deterministic 400/403 until route change while 503 uses backoff and recovers", async () => {
    // Case 1: 400 pauses polling for the current path and resumes on route change.
    const h400 = createHarness({ heartbeatIntervalMs: 10_000 });
    h400.setFetchHandler((_url, body) => {
      if (body.path === "/bad-route") {
        return makeJsonResponse({ error: "Invalid path" }, 400);
      }
      return makeJsonResponse(makeSnapshot({ onlineCount: 4, updatedAt: h400.clock.now() }));
    });

    const tab400 = h400.createTab({ pathname: "/bad-route" });
    const seen400: MetricsSnapshot[] = [];
    tab400.client.subscribe((s) => seen400.push(s));
    tab400.client.start();
    await h400.clock.flushMicrotasks();

    expect(h400.fetchCalls.length).toBe(1);
    expect(seen400.length).toBe(0);

    // Advancing 5 minutes and toggling visibility on the same bad route triggers zero retries.
    await h400.clock.advance(300_000);
    tab400.doc.setVisibility("hidden");
    tab400.doc.setVisibility("visible");
    await h400.clock.flushMicrotasks();
    expect(h400.fetchCalls.length).toBe(1);

    // Navigating to a new route resumes polling automatically!
    tab400.client.notifyRouteChange("/good-route");
    await h400.clock.flushMicrotasks();
    expect(h400.fetchCalls.length).toBe(2);
    expect(h400.fetchCalls[1]!.body.path).toBe("/good-route");
    expect(seen400.length).toBe(1);
    expect(seen400[0]!.onlineCount).toBe(4);

    // Normal cadence continues on the good route.
    await h400.clock.advance(10_000);
    expect(h400.fetchCalls.length).toBe(3);
    tab400.client.stop();

    // Case 2: 403 pauses polling for the current path and resumes on route change.
    const h403 = createHarness({ heartbeatIntervalMs: 10_000 });
    h403.setFetchHandler((_url, body) => {
      if (body.path === "/forbidden") {
        return makeJsonResponse({ error: "Forbidden origin" }, 403);
      }
      return makeJsonResponse(makeSnapshot({ onlineCount: 5, updatedAt: h403.clock.now() }));
    });

    const tab403 = h403.createTab({ pathname: "/forbidden" });
    tab403.client.start();
    await h403.clock.flushMicrotasks();
    expect(h403.fetchCalls.length).toBe(1);

    await h403.clock.advance(120_000);
    expect(h403.fetchCalls.length).toBe(1);

    tab403.client.notifyRouteChange("/allowed");
    await h403.clock.flushMicrotasks();
    expect(h403.fetchCalls.length).toBe(2);
    expect(tab403.client.getLatest()?.onlineCount).toBe(5);
    tab403.client.stop();

    // Case 3: 503 keeps exponential backoff and recovers automatically without needing route change.
    const h503 = createHarness({ heartbeatIntervalMs: 10_000, maxBackoffMs: 60_000 });
    let attempts503 = 0;
    h503.setFetchHandler(() => {
      attempts503 += 1;
      if (attempts503 <= 2) {
        return makeJsonResponse({ error: "Service Unavailable" }, 503);
      }
      return makeJsonResponse(makeSnapshot({ onlineCount: 9, updatedAt: h503.clock.now() }));
    });

    const tab503 = h503.createTab({ pathname: "/" });
    tab503.client.start();
    await h503.clock.flushMicrotasks();
    expect(attempts503).toBe(1);

    // 1st 503 -> 20s backoff
    await h503.clock.advance(19_000);
    expect(attempts503).toBe(1);
    await h503.clock.advance(1_000);
    expect(attempts503).toBe(2);

    // 2nd 503 -> 40s backoff -> recovers on 3rd attempt
    await h503.clock.advance(40_000);
    expect(attempts503).toBe(3);
    expect(tab503.client.getLatest()?.onlineCount).toBe(9);
    tab503.client.stop();
  });

  test("sanitizeClientPath enforces traversal/control/backslash safety while preserving valid ellipsis slugs", () => {
    expect(sanitizeClientPath("/blog/wait...")).toBe("/blog/wait...");
    expect(sanitizeClientPath("/blog/foo..bar")).toBe("/blog/foo..bar");
    expect(sanitizeClientPath("/blog/../secret")).toBe("/");
    expect(sanitizeClientPath("/..")).toBe("/");
    expect(sanitizeClientPath("/a/b/..")).toBe("/");
    expect(sanitizeClientPath("/blog\\evil")).toBe("/");
    expect(sanitizeClientPath("/blog/\u0000bad")).toBe("/");
    expect(sanitizeClientPath("/blog/line\nbreak")).toBe("/");
    expect(sanitizeClientPath("/blog/del\u007fchar")).toBe("/");
    expect(sanitizeClientPath("/es//blog/?ref=1#top")).toBe("/es/blog/");
  });

  test("isValidMetricsSnapshot validates contract fields and every PeerPresence element strictly", () => {
    expect(isValidMetricsSnapshot(makeSnapshot())).toBe(true);
    expect(
      isValidMetricsSnapshot(
        makeSnapshot({
          peers: [
            {
              id: "validPeer_123456",
              path: "/blog/wait...",
              country: null,
              joinedAt: 1_700_000_000_000,
              isSelf: false,
            },
          ],
        }),
      ),
    ).toBe(true);
    expect(isValidMetricsSnapshot(null)).toBe(false);
    expect(isValidMetricsSnapshot({ enabled: false })).toBe(false);
    expect(isValidMetricsSnapshot({ ...makeSnapshot(), onlineCount: -1 })).toBe(false);
    expect(isValidMetricsSnapshot({ ...makeSnapshot(), onlineCount: Number.NaN })).toBe(false);
    expect(isValidMetricsSnapshot({ ...makeSnapshot(), peers: "not-array" })).toBe(false);
    expect(
      isValidMetricsSnapshot({ ...makeSnapshot(), unique: { all: 1, last7d: 1 } }),
    ).toBe(false);

    // Invalid PeerPresence elements must be rejected.
    expect(isValidMetricsSnapshot({ ...makeSnapshot(), peers: [null] })).toBe(false);
    expect(
      isValidMetricsSnapshot({
        ...makeSnapshot(),
        peers: [{ id: "bad!", path: "/", country: "CL", joinedAt: 1, isSelf: true }],
      }),
    ).toBe(false);
    expect(
      isValidMetricsSnapshot({
        ...makeSnapshot(),
        peers: [{ id: "validPeer1234567", path: 123, country: "CL", joinedAt: 1, isSelf: true }],
      }),
    ).toBe(false);
    expect(
      isValidMetricsSnapshot({
        ...makeSnapshot(),
        peers: [{ id: "validPeer1234567", path: "/", country: "cl", joinedAt: 1, isSelf: true }],
      }),
    ).toBe(false);
    expect(
      isValidMetricsSnapshot({
        ...makeSnapshot(),
        peers: [{ id: "validPeer1234567", path: "/", country: "USA", joinedAt: 1, isSelf: true }],
      }),
    ).toBe(false);
    expect(
      isValidMetricsSnapshot({
        ...makeSnapshot(),
        peers: [
          {
            id: "validPeer1234567",
            path: "/",
            country: "CL",
            joinedAt: Number.POSITIVE_INFINITY,
            isSelf: true,
          },
        ],
      }),
    ).toBe(false);
    expect(
      isValidMetricsSnapshot({
        ...makeSnapshot(),
        peers: [{ id: "validPeer1234567", path: "/", country: "CL", joinedAt: 1, isSelf: "yes" }],
      }),
    ).toBe(false);
  });
});
