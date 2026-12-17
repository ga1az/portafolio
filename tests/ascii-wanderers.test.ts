/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import {
  MAX_STAGE_WANDERERS,
  beckonSelfTo,
  createWandererSimulation,
  dragWandererTo,
  hitTestWanderer,
  mountAsciiWanderers,
  pickArchetype,
  resolveWalkBounds,
  stepSimulation,
  syncSimulationPeers,
  triggerWandererHop,
  type StageBounds,
  type WandererArchetype,
} from "../src/libs/metrics/ascii-wanderers";
import type { PeerPresence } from "../src/libs/metrics/types";

function makePeer(
  id: string,
  overrides: Partial<PeerPresence> = {}
): PeerPresence {
  return {
    id,
    path: "/",
    country: "CL",
    joinedAt: 1_700_000_000_000,
    isSelf: false,
    ...overrides,
  };
}

/** Deterministic Mulberry32 PRNG for repeatable simulation tests. */
function makeSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DESKTOP_BOUNDS: StageBounds = {
  width: 1200,
  safeLeft: 28,
  safeRight: 160,
};

describe("pickArchetype", () => {
  test("is deterministic for identical peer IDs", () => {
    const ids = [
      "sess_alpha001",
      "sess_beta0002",
      "sess_gamma003",
      "sess_delta004",
      "peer-self-999",
    ];
    for (const id of ids) {
      const first = pickArchetype(id);
      const second = pickArchetype(id);
      const third = pickArchetype(id);
      expect(first).toBe(second);
      expect(second).toBe(third);
    }
  });

  test("distributes evenly across all 4 medieval archetypes", () => {
    const counts: Record<WandererArchetype, number> = {
      pilgrim: 0,
      knight: 0,
      scholar: 0,
      ranger: 0,
    };

    const total = 400;
    for (let i = 0; i < total; i++) {
      const arch = pickArchetype(`visitor-session-${i}`);
      counts[arch] += 1;
    }

    expect(counts.pilgrim).toBeGreaterThan(60);
    expect(counts.knight).toBeGreaterThan(60);
    expect(counts.scholar).toBeGreaterThan(60);
    expect(counts.ranger).toBeGreaterThan(60);
    expect(counts.pilgrim + counts.knight + counts.scholar + counts.ranger).toBe(
      total
    );
  });
});

describe("resolveWalkBounds", () => {
  test("returns [safeLeft, width - safeRight] when promenade has room", () => {
    expect(
      resolveWalkBounds({ width: 1000, safeLeft: 28, safeRight: 160 })
    ).toEqual({ minX: 28, maxX: 840 });
  });

  test("collapses safely when safeRight + safeLeft exceeds width", () => {
    const collapsed = resolveWalkBounds({
      width: 180,
      safeLeft: 40,
      safeRight: 170,
    });
    expect(collapsed.minX).toBe(10);
    expect(collapsed.maxX).toBe(10);
    expect(collapsed.minX).toBeLessThanOrEqual(collapsed.maxX);
  });

  test("guards against non-finite or negative inputs", () => {
    expect(
      resolveWalkBounds({ width: Number.NaN, safeLeft: -10, safeRight: -5 })
    ).toEqual({ minX: 0, maxX: 0 });
  });
});

describe("wanderer simulation lifecycle", () => {
  test("spawns peers in entering phase, preserves isSelf, and updates metadata in place", () => {
    const sim = createWandererSimulation({ random: makeSeededRandom(42) });

    syncSimulationPeers(
      sim,
      [
        makePeer("peer_self_01", { isSelf: true, path: "/", country: "CL" }),
        makePeer("peer_other_2", { isSelf: false, path: "/blog", country: "US" }),
      ],
      DESKTOP_BOUNDS,
      1000
    );

    expect(sim.wanderers).toHaveLength(2);
    const selfEntity = sim.wanderers.find((w) => w.id === "peer_self_01");
    const otherEntity = sim.wanderers.find((w) => w.id === "peer_other_2");
    expect(selfEntity).toBeDefined();
    expect(otherEntity).toBeDefined();
    expect(selfEntity!.isSelf).toBe(true);
    expect(selfEntity!.phase).toBe("entering");
    expect(selfEntity!.opacity).toBe(0);
    expect(selfEntity!.archetype).toBe(pickArchetype("peer_self_01"));
    expect(selfEntity!.particles.length).toBeGreaterThan(0);

    const initialX = selfEntity!.x;

    // Advance fade duration -> settles into idle at full opacity
    for (let i = 0; i < 10; i++) {
      stepSimulation(sim, 0.08, DESKTOP_BOUNDS, 1000 + i * 80);
    }
    expect(selfEntity!.phase).toBe("idle");
    expect(selfEntity!.opacity).toBe(1);

    // Sync updated path/country for existing peers without duplicating or resetting x
    syncSimulationPeers(
      sim,
      [
        makePeer("peer_self_01", { isSelf: true, path: "/works", country: "AR" }),
        makePeer("peer_other_2", { isSelf: false, path: "/about", country: null }),
      ],
      DESKTOP_BOUNDS,
      2000
    );

    expect(sim.wanderers).toHaveLength(2);
    expect(selfEntity!.path).toBe("/works");
    expect(selfEntity!.country).toBe("AR");
    expect(selfEntity!.x).toBe(initialX);
    expect(otherEntity!.path).toBe("/about");
    expect(otherEntity!.country).toBeNull();
  });

  test("caps active wanderers at MAX_STAGE_WANDERERS while always keeping isSelf", () => {
    expect(MAX_STAGE_WANDERERS).toBe(10);
    const sim = createWandererSimulation({ random: makeSeededRandom(101) });

    // Create 15 peers where isSelf is last and has the newest joinedAt
    const peers: PeerPresence[] = [];
    for (let i = 0; i < 14; i++) {
      peers.push(
        makePeer(`peer_crowd_${i}`, {
          joinedAt: 1_700_000_000_000 + i * 1000,
          isSelf: false,
        })
      );
    }
    peers.push(
      makePeer("peer_me_last", {
        joinedAt: 1_700_000_999_000,
        isSelf: true,
      })
    );

    syncSimulationPeers(sim, peers, DESKTOP_BOUNDS, 1000);

    expect(sim.wanderers).toHaveLength(MAX_STAGE_WANDERERS);
    const selfOnStage = sim.wanderers.find((w) => w.id === "peer_me_last");
    expect(selfOnStage).toBeDefined();
    expect(selfOnStage!.isSelf).toBe(true);

    // Also verify when 10 non-self peers are already on stage and isSelf joins late
    const sim2 = createWandererSimulation({ random: makeSeededRandom(202) });
    syncSimulationPeers(sim2, peers.slice(0, 10), DESKTOP_BOUNDS, 1000);
    expect(sim2.wanderers).toHaveLength(MAX_STAGE_WANDERERS);

    syncSimulationPeers(sim2, peers, DESKTOP_BOUNDS, 2000);
    const activeAfter = sim2.wanderers.filter((w) => w.phase !== "leaving");
    const leavingAfter = sim2.wanderers.filter((w) => w.phase === "leaving");
    expect(activeAfter).toHaveLength(MAX_STAGE_WANDERERS);
    expect(activeAfter.some((w) => w.id === "peer_me_last" && w.isSelf)).toBe(
      true
    );
    expect(leavingAfter).toHaveLength(1);
  });

  test("transitions disconnected peer to leaving and removes it after fade duration", () => {
    const sim = createWandererSimulation({
      fadeDurationSec: 0.65,
      random: makeSeededRandom(7),
    });

    const p1 = makePeer("peer_stay_01", { isSelf: true });
    const p2 = makePeer("peer_leave_2", { isSelf: false });
    syncSimulationPeers(sim, [p1, p2], DESKTOP_BOUNDS, 1000);

    // Fully enter
    for (let i = 0; i < 10; i++) {
      stepSimulation(sim, 0.08, DESKTOP_BOUNDS);
    }
    expect(sim.wanderers).toHaveLength(2);
    expect(sim.wanderers.every((w) => w.opacity === 1)).toBe(true);

    // p2 disconnects
    syncSimulationPeers(sim, [p1], DESKTOP_BOUNDS, 2000);
    const leaving = sim.wanderers.find((w) => w.id === "peer_leave_2");
    expect(leaving).toBeDefined();
    expect(leaving!.phase).toBe("leaving");

    // Halfway through fade: still present with partial opacity
    stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    expect(leaving!.opacity).toBeGreaterThan(0);
    expect(leaving!.opacity).toBeLessThan(1);

    // Complete fade: entity removed cleanly
    for (let i = 0; i < 6; i++) {
      stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    }
    expect(sim.wanderers.find((w) => w.id === "peer_leave_2")).toBeUndefined();
    expect(sim.wanderers).toHaveLength(1);
    expect(sim.wanderers[0]!.id).toBe("peer_stay_01");
  });

  test("revives a rejoining peer while leaving without creating duplicates", () => {
    const sim = createWandererSimulation({
      fadeDurationSec: 0.65,
      random: makeSeededRandom(99),
    });

    const p1 = makePeer("peer_rejoin_1", { path: "/" });
    syncSimulationPeers(sim, [p1], DESKTOP_BOUNDS, 1000);

    // Fade fully in
    for (let i = 0; i < 10; i++) {
      stepSimulation(sim, 0.08, DESKTOP_BOUNDS);
    }
    const entity = sim.wanderers[0]!;
    const archetypeBefore = entity.archetype;

    // Disconnect and fade partway out
    syncSimulationPeers(sim, [], DESKTOP_BOUNDS, 2000);
    expect(entity.phase).toBe("leaving");
    stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    const midOpacity = entity.opacity;
    expect(midOpacity).toBeGreaterThan(0.2);
    expect(midOpacity).toBeLessThan(0.8);

    // Rejoin before removal
    syncSimulationPeers(
      sim,
      [makePeer("peer_rejoin_1", { path: "/blog" })],
      DESKTOP_BOUNDS,
      2300
    );

    expect(sim.wanderers).toHaveLength(1);
    expect(sim.wanderers[0]).toBe(entity);
    expect(entity.phase).toBe("entering");
    expect(entity.archetype).toBe(archetypeBefore);
    expect(entity.path).toBe("/blog");
    expect(entity.opacity).toBeCloseTo(midOpacity, 5);

    // Smoothly finishes fading back to 1 and settles to idle
    for (let i = 0; i < 6; i++) {
      stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    }
    expect(entity.opacity).toBe(1);
    expect(entity.phase).toBe("idle");
  });
});

describe("autonomous walking, bounds clamping & dt clamping", () => {
  test("autonomous walking stays strictly inside [safeLeft, width - safeRight] across viewport resizes", () => {
    const sim = createWandererSimulation({
      minIdleSec: 0.4,
      maxIdleSec: 0.8,
      random: makeSeededRandom(12345),
    });

    syncSimulationPeers(
      sim,
      [
        makePeer("walker_1", { isSelf: true }),
        makePeer("walker_2"),
        makePeer("walker_3"),
      ],
      DESKTOP_BOUNDS,
      1000
    );

    let sawWalking = false;
    let totalDisplacement = 0;
    let prevX = sim.wanderers[0]!.x;

    // Run ~25 seconds of simulated time in 0.05s steps
    for (let step = 0; step < 500; step++) {
      stepSimulation(sim, 0.05, DESKTOP_BOUNDS);
      for (const w of sim.wanderers) {
        expect(w.x).toBeGreaterThanOrEqual(DESKTOP_BOUNDS.safeLeft!);
        expect(w.x).toBeLessThanOrEqual(
          DESKTOP_BOUNDS.width - DESKTOP_BOUNDS.safeRight!
        );
        if (w.phase === "walking") sawWalking = true;
      }
      totalDisplacement += Math.abs(sim.wanderers[0]!.x - prevX);
      prevX = sim.wanderers[0]!.x;
    }

    expect(sawWalking).toBe(true);
    expect(totalDisplacement).toBeGreaterThan(40);

    // Now dramatically grow safeRightInset and narrow the viewport (e.g. mobile + expanded HUD)
    const tightBounds: StageBounds = {
      width: 390,
      safeLeft: 22,
      safeRight: 210,
    };
    stepSimulation(sim, 0.05, tightBounds);
    for (const w of sim.wanderers) {
      expect(w.x).toBeGreaterThanOrEqual(22);
      expect(w.x).toBeLessThanOrEqual(180);
      expect(w.targetX).toBeGreaterThanOrEqual(22);
      expect(w.targetX).toBeLessThanOrEqual(180);
    }

    // Continue walking inside the narrowed promenade
    for (let step = 0; step < 200; step++) {
      stepSimulation(sim, 0.05, tightBounds);
      for (const w of sim.wanderers) {
        expect(w.x).toBeGreaterThanOrEqual(22);
        expect(w.x).toBeLessThanOrEqual(180);
      }
    }
  });

  test("clamps dtSec <= 0.1 so backgrounded tabs never teleport wanderers", () => {
    const sim = createWandererSimulation({
      maxSpeedPx: 28,
      minSpeedPx: 24,
      random: makeSeededRandom(77),
    });

    syncSimulationPeers(sim, [makePeer("walker_dt", { isSelf: true })], DESKTOP_BOUNDS);
    const walker = sim.wanderers[0]!;
    walker.phase = "walking";
    walker.opacity = 1;
    walker.x = 100;
    walker.targetX = 800;
    walker.speed = 25;

    // Simulate returning from a 5-minute backgrounded tab
    stepSimulation(sim, 300, DESKTOP_BOUNDS);

    // Maximum step allowed = 25 px/s * 0.1s = 2.5px
    expect(walker.x).toBeCloseTo(102.5, 5);
    expect(sim.timeSec).toBeCloseTo(0.1, 5);
  });

  test("respects reducedMotion by keeping figures static, immediate, and particle-free", () => {
    const sim = createWandererSimulation({
      reducedMotion: true,
      random: makeSeededRandom(555),
    });

    syncSimulationPeers(
      sim,
      [makePeer("static_self", { isSelf: true }), makePeer("static_peer")],
      DESKTOP_BOUNDS
    );

    expect(sim.wanderers).toHaveLength(2);
    for (const w of sim.wanderers) {
      expect(w.phase).toBe("idle");
      expect(w.opacity).toBe(1);
      expect(w.particles).toHaveLength(0);
    }

    const startPositions = sim.wanderers.map((w) => w.x);

    // Stepping simulation does not move wanderers or emit particles
    for (let i = 0; i < 100; i++) {
      stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    }
    expect(sim.wanderers.map((w) => w.x)).toEqual(startPositions);
    expect(sim.wanderers.every((w) => w.particles.length === 0)).toBe(true);

    // Disconnecting a peer removes it cleanly immediately in reducedMotion
    syncSimulationPeers(
      sim,
      [makePeer("static_self", { isSelf: true })],
      DESKTOP_BOUNDS
    );
    expect(sim.wanderers).toHaveLength(1);
    expect(sim.wanderers[0]!.id).toBe("static_self");
  });
});

describe("mountAsciiWanderers graceful lifecycle", () => {
  test("returns a safe idempotent handle when canvas 2d context is unavailable", () => {
    const fakeCanvas = {
      getContext: () => null,
      width: 0,
      height: 0,
      clientWidth: 800,
      clientHeight: 110,
    } as unknown as HTMLCanvasElement;

    const fakeContainer = {
      getBoundingClientRect: () => ({ width: 800, height: 110 }),
    } as unknown as HTMLElement;

    const handle = mountAsciiWanderers({
      canvas: fakeCanvas,
      container: fakeContainer,
      selfLabel: "YOU",
      getSafeRightInset: () => 180,
    });

    expect(() => {
      handle.syncPeers([makePeer("p1", { isSelf: true })]);
      handle.setSelfLabel("TÚ");
      handle.setEnabled(false);
      handle.setEnabled(true);
      handle.destroy();
      handle.destroy();
    }).not.toThrow();
  });

  test("setEnabled(false/true) cancels rAF, clears canvas, restores cursor, and restarts cleanly", () => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCaf = globalThis.cancelAnimationFrame;

    let nextRafId = 1;
    const activeRafs = new Map<number, FrameRequestCallback>();
    const cancelledIds: number[] = [];
    const windowListeners = new Map<string, Set<EventListener>>();

    const mockRootStyle = { cursor: "" };
    const mockWindow = {
      devicePixelRatio: 1,
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: (type: string, fn: EventListener) => {
        let set = windowListeners.get(type);
        if (!set) {
          set = new Set();
          windowListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        windowListeners.get(type)?.delete(fn);
      },
    };
    const mockDocument = {
      visibilityState: "visible",
      documentElement: { style: mockRootStyle },
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const recordedFonts: string[] = [];
    let lastSelfLabelX: number | null = null;
    let clearCount = 0;
    let fillTextCalls = 0;

    const fakeCtx = {
      font: "",
      textAlign: "center",
      textBaseline: "middle",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineJoin: "round",
      globalAlpha: 1,
      setTransform: () => {},
      clearRect: () => {
        clearCount += 1;
      },
      save: () => {},
      restore: () => {},
      translate: () => {},
      scale: () => {},
      drawImage: () => {},
      beginPath: () => {},
      arc: () => {},
      ellipse: () => {},
      stroke: () => {},
      fill: () => {},
      fillRect: () => {},
      strokeText: () => {},
      fillText: (text: string, x: number) => {
        fillTextCalls += 1;
        recordedFonts.push(fakeCtx.font);
        if (text === "YOU") {
          lastSelfLabelX = x;
        }
      },
      createRadialGradient: () => ({
        addColorStop: () => {},
      }),
    };

    const fakeCanvas = {
      getContext: () => fakeCtx,
      getBoundingClientRect: () => ({
        left: 0,
        top: 690,
        width: 1000,
        height: 110,
      }),
      width: 0,
      height: 0,
      clientWidth: 1000,
      clientHeight: 110,
    } as unknown as HTMLCanvasElement;

    const fakeContainer = {
      getBoundingClientRect: () => ({ width: 1000, height: 110 }),
    } as unknown as HTMLElement;

    try {
      (globalThis as Record<string, unknown>).window = mockWindow;
      (globalThis as Record<string, unknown>).document = mockDocument;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        const id = nextRafId++;
        activeRafs.set(id, cb);
        return id;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) => {
        cancelledIds.push(id);
        activeRafs.delete(id);
      }) as typeof cancelAnimationFrame;

      // 1. Mount with initialEnabled: false -> zero rAF, zero pointer listeners, zero text draws
      const handle = mountAsciiWanderers({
        canvas: fakeCanvas,
        container: fakeContainer,
        selfLabel: "YOU",
        initialEnabled: false,
        getSafeRightInset: () => 180,
      });

      expect(activeRafs.size).toBe(0);
      expect(windowListeners.get("pointerdown")?.size ?? 0).toBe(0);
      expect(fillTextCalls).toBe(0);

      // Syncing peers while disabled stays idle (0% CPU)
      handle.syncPeers([makePeer("self_toggle", { isSelf: true })]);
      expect(activeRafs.size).toBe(0);
      expect(fillTextCalls).toBe(0);

      // 2. Enable -> attaches pointer listeners, resizes, renders immediately, starts rAF
      handle.setEnabled(true);
      expect(windowListeners.get("pointerdown")?.size).toBe(1);
      expect(windowListeners.get("pointermove")?.size).toBe(1);
      expect(activeRafs.size).toBe(1);

      // Step a few rAF frames so entity opacity > 0.15 and draws the Pixelify Sans `YOU` label
      for (let i = 0; i < 4; i++) {
        const [[frameId, frameTick]] = Array.from(activeRafs.entries());
        activeRafs.delete(frameId);
        frameTick(1000 + i * 100);
      }

      expect(fillTextCalls).toBeGreaterThan(0);
      expect(
        recordedFonts.some((font) => font.includes('"Pixelify Sans"'))
      ).toBe(true);
      expect(lastSelfLabelX).not.toBeNull();

      // Dispatch real hover + drag pointer events to set `grab` -> `grabbing` on root cursor
      const [onPointerMove] = Array.from(windowListeners.get("pointermove")!);
      const [onPointerDown] = Array.from(windowListeners.get("pointerdown")!);
      const wandererClientX = lastSelfLabelX!;
      const wandererClientY = 690 + 70;

      onPointerMove!({
        clientX: wandererClientX,
        clientY: wandererClientY,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        target: null,
      } as unknown as Event);
      expect(mockRootStyle.cursor).toBe("grab");

      onPointerDown!({
        clientX: wandererClientX,
        clientY: wandererClientY,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        target: null,
      } as unknown as Event);
      onPointerMove!({
        clientX: wandererClientX + 18,
        clientY: wandererClientY,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        target: null,
      } as unknown as Event);
      expect(mockRootStyle.cursor).toBe("grabbing");

      const clearsBeforeDisable = clearCount;
      const activeBeforeDisable = Array.from(activeRafs.keys());
      expect(activeBeforeDisable.length).toBe(1);

      // 3. Disable mid-drag -> cancels rAF, cancels drag, restores cursor, detaches pointer listeners, clears canvas
      handle.setEnabled(false);
      expect(mockRootStyle.cursor).toBe("");
      expect(activeRafs.size).toBe(0);
      expect(cancelledIds).toContain(activeBeforeDisable[0]!);
      expect(windowListeners.get("pointerdown")?.size ?? 0).toBe(0);
      expect(windowListeners.get("pointermove")?.size ?? 0).toBe(0);
      expect(clearCount).toBeGreaterThan(clearsBeforeDisable);

      // 4. Re-enable -> restarts rAF and re-attaches listeners cleanly
      handle.setEnabled(true);
      expect(activeRafs.size).toBe(1);
      expect(windowListeners.get("pointerdown")?.size).toBe(1);

      handle.destroy();
      expect(activeRafs.size).toBe(0);
      expect(windowListeners.get("pointerdown")?.size ?? 0).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCaf;
    }
  });
});

describe("interactive wanderer helpers", () => {
  test("hitTestWanderer hits active sprite bounds, prioritizes isSelf, and ignores leaving peers", () => {
    const sim = createWandererSimulation({ random: makeSeededRandom(314) });
    syncSimulationPeers(
      sim,
      [
        makePeer("peer_self", { isSelf: true }),
        makePeer("peer_other", { isSelf: false }),
      ],
      DESKTOP_BOUNDS
    );

    // Fully enter so opacity === 1
    for (let i = 0; i < 10; i++) {
      stepSimulation(sim, 0.08, DESKTOP_BOUNDS);
    }

    const selfEntity = sim.wanderers.find((w) => w.id === "peer_self")!;
    const otherEntity = sim.wanderers.find((w) => w.id === "peer_other")!;

    selfEntity.x = 300;
    otherEntity.x = 520;

    // Direct torso hit on otherEntity (canvasHeight = 110, groundY = 102, spriteH = 74 -> y in [28, 108])
    expect(hitTestWanderer(sim, 520, 68, 110, 1)?.id).toBe("peer_other");
    // Miss far away and above hood
    expect(hitTestWanderer(sim, 800, 68, 110, 1)).toBeNull();
    expect(hitTestWanderer(sim, 520, 10, 110, 1)).toBeNull();

    // When overlapping, `isSelf` (rendered on top) wins hit test
    otherEntity.x = 304;
    expect(hitTestWanderer(sim, 302, 72, 110, 1)?.id).toBe("peer_self");

    // Leaving wanderers are ignored
    otherEntity.x = 520;
    otherEntity.phase = "leaving";
    expect(hitTestWanderer(sim, 520, 68, 110, 1)).toBeNull();
  });

  test("triggerWandererHop creates a parabolic hop arc (~7-9px over ~360ms) that rises and settles back to 0", () => {
    const sim = createWandererSimulation({ random: makeSeededRandom(808) });
    syncSimulationPeers(
      sim,
      [makePeer("hopper_1", { isSelf: true })],
      DESKTOP_BOUNDS
    );

    for (let i = 0; i < 10; i++) {
      stepSimulation(sim, 0.08, DESKTOP_BOUNDS);
    }
    const entity = sim.wanderers[0]!;
    entity.particles.length = 0;
    const facingBefore = entity.facing;

    expect(triggerWandererHop(sim, "nonexistent", 1000)).toBe(false);
    expect(triggerWandererHop(sim, "hopper_1", 1000)).toBe(true);
    expect(entity.facing).toBe(facingBefore === 1 ? -1 : 1);
    expect(entity.particles.length).toBeGreaterThanOrEqual(4);
    expect(entity.hopOffset).toBe(0);

    // Step across the ~360ms hop arc and record peak
    let peakHop = 0;
    for (let i = 0; i < 4; i++) {
      stepSimulation(sim, 0.06, DESKTOP_BOUNDS);
      if (entity.hopOffset > peakHop) peakHop = entity.hopOffset;
    }
    expect(peakHop).toBeGreaterThanOrEqual(7);
    expect(peakHop).toBeLessThanOrEqual(9);

    // Finish remaining duration -> settles cleanly back to 0
    for (let i = 0; i < 4; i++) {
      stepSimulation(sim, 0.06, DESKTOP_BOUNDS);
    }
    expect(entity.hopOffset).toBe(0);
    expect(entity.hopDuration).toBe(0);

    // Reduced motion: flips facing gently without spring hop or particles
    const reducedSim = createWandererSimulation({
      reducedMotion: true,
      random: makeSeededRandom(808),
    });
    syncSimulationPeers(
      reducedSim,
      [makePeer("hopper_rm", { isSelf: true })],
      DESKTOP_BOUNDS
    );
    const rmEntity = reducedSim.wanderers[0]!;
    const rmFacingBefore = rmEntity.facing;
    expect(triggerWandererHop(reducedSim, "hopper_rm", 1000)).toBe(true);
    expect(rmEntity.facing).toBe(rmFacingBefore === 1 ? -1 : 1);
    expect(rmEntity.hopOffset).toBe(0);
    expect(rmEntity.hopDuration).toBe(0);
    expect(rmEntity.particles).toHaveLength(0);
  });

  test("dragWandererTo strictly clamps inside [minX, maxX] and never enters HUD safe zone", () => {
    const sim = createWandererSimulation({ random: makeSeededRandom(4242) });
    syncSimulationPeers(
      sim,
      [makePeer("drag_me", { isSelf: false })],
      DESKTOP_BOUNDS
    );
    for (let i = 0; i < 10; i++) {
      stepSimulation(sim, 0.08, DESKTOP_BOUNDS);
    }

    const entity = sim.wanderers[0]!;
    const { minX, maxX } = resolveWalkBounds(DESKTOP_BOUNDS); // [28, 1040]

    expect(dragWandererTo(sim, "unknown", 500, DESKTOP_BOUNDS, 1000)).toBe(false);

    // Attempt to drag deep into the bottom-right HUD safe zone (width=1200, safeRight=160 -> maxX=1040)
    expect(dragWandererTo(sim, "drag_me", 1185, DESKTOP_BOUNDS, 1000)).toBe(true);
    expect(entity.x).toBe(maxX);
    expect(entity.targetX).toBe(maxX);
    expect(entity.isDragging).toBe(true);
    expect(entity.liftY).toBeGreaterThanOrEqual(5);
    expect(entity.liftY).toBeLessThanOrEqual(6);

    // Drag left past safeLeft -> clamped to minX and facing flips left (-1)
    expect(dragWandererTo(sim, "drag_me", -40, DESKTOP_BOUNDS, 1020)).toBe(true);
    expect(entity.x).toBe(minX);
    expect(entity.targetX).toBe(minX);
    expect(entity.facing).toBe(-1);

    // Drag right to mid-promenade -> facing flips right (1)
    expect(dragWandererTo(sim, "drag_me", 480, DESKTOP_BOUNDS, 1040)).toBe(true);
    expect(entity.x).toBe(480);
    expect(entity.facing).toBe(1);

    // While held, stepping simulation does not autonomously walk the wanderer away
    stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    expect(entity.x).toBe(480);
  });

  test("beckonSelfTo moves isSelf to clamped X target and creates a fading waypoint", () => {
    const sim = createWandererSimulation({ random: makeSeededRandom(9001) });
    syncSimulationPeers(
      sim,
      [
        makePeer("other_only", { isSelf: false }),
      ],
      DESKTOP_BOUNDS
    );
    // Without an `isSelf` wanderer, beckon returns false
    expect(beckonSelfTo(sim, 400, DESKTOP_BOUNDS, 1000)).toBe(false);
    expect(sim.waypoint).toBeNull();

    // Add `isSelf` and settle
    syncSimulationPeers(
      sim,
      [
        makePeer("self_beckon", { isSelf: true }),
        makePeer("other_only", { isSelf: false }),
      ],
      DESKTOP_BOUNDS
    );
    for (let i = 0; i < 10; i++) {
      stepSimulation(sim, 0.08, DESKTOP_BOUNDS);
    }

    const selfEntity = sim.wanderers.find((w) => w.isSelf)!;
    selfEntity.x = 200;
    selfEntity.targetX = 200;
    selfEntity.phase = "idle";

    const { maxX } = resolveWalkBounds(DESKTOP_BOUNDS); // 1040

    // Clicking inside HUD safe zone clamps both targetX and waypoint to maxX
    expect(beckonSelfTo(sim, 1190, DESKTOP_BOUNDS, 2000)).toBe(true);
    expect(sim.wanderers.find((w) => w.isSelf)!.phase).toBe("walking");
    expect(selfEntity.targetX).toBe(maxX);
    expect(selfEntity.facing).toBe(1);
    expect(selfEntity.speed).toBeGreaterThanOrEqual(35);
    expect(sim.waypoint).not.toBeNull();
    expect(sim.waypoint!.x).toBe(maxX);
    expect(sim.waypoint!.age).toBe(0);

    // Step partway: self advances toward target and waypoint ages
    stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    expect(selfEntity.x).toBeGreaterThan(203);
    expect(sim.waypoint).not.toBeNull();
    expect(sim.waypoint!.age).toBeCloseTo(0.1, 5);

    // After ~900ms, waypoint fades out completely
    for (let i = 0; i < 9; i++) {
      stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    }
    expect(sim.waypoint).toBeNull();

    // Beckon to a nearby clamped point and verify arrival
    expect(beckonSelfTo(sim, 260, DESKTOP_BOUNDS, 3000)).toBe(true);
    for (let i = 0; i < 20; i++) {
      stepSimulation(sim, 0.1, DESKTOP_BOUNDS);
    }
    expect(selfEntity.x).toBeCloseTo(260, 2);
    expect(selfEntity.phase).toBe("idle");
  });
});
