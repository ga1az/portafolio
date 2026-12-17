/**
 * High-definition 3D isometric ASCII medieval wanderers stage.
 *
 * Each online visitor (`PeerPresence`) materializes as an autonomous medieval
 * cloaked wanderer strolling calmly along the bottom promenade of the viewport.
 *
 * Architecture:
 * - Pure, zero-DOM simulation FSM (`createWandererSimulation`,
 *   `syncSimulationPeers`, `stepSimulation`) for deterministic lifecycle,
 *   capping, spacing, and bounds clamping.
 * - Zero-dependency 3D orthographic/isometric SDF raymarcher that lazily bakes
 *   8 DPR-aware offscreen ASCII sprite frames per archetype (6 walk + 2 idle),
 *   reducing steady-state runtime cost to a handful of `drawImage` blits.
 */

import type { PeerPresence } from "./types";

export type WandererArchetype = "pilgrim" | "knight" | "scholar" | "ranger";

export type WandererPhase = "entering" | "idle" | "walking" | "leaving";

export type WandererFacing = 1 | -1;

export type AsciiWanderersOptions = {
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  selfLabel: string;
  getSafeRightInset?: () => number;
  initialEnabled?: boolean;
};

export type AsciiWanderersHandle = {
  syncPeers: (peers: readonly PeerPresence[]) => void;
  setSelfLabel: (label: string) => void;
  setEnabled: (enabled: boolean) => void;
  destroy: () => void;
};

export interface StageBounds {
  /** Logical promenade width in CSS pixels. */
  width: number;
  /** Safe left margin in CSS pixels (default 28). */
  safeLeft?: number;
  /** Safe right inset in CSS pixels to clear the bottom-right HUD (default 160). */
  safeRight?: number;
}

export interface RuneParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  char: string;
  age: number;
  maxAge: number;
  accent: boolean;
}

export interface WaypointMarker {
  x: number;
  age: number;
  maxAge: number;
}

export interface WandererEntity {
  id: string;
  archetype: WandererArchetype;
  isSelf: boolean;
  path: string;
  country: string | null;
  joinedAt: number;
  phase: WandererPhase;
  x: number;
  targetX: number;
  facing: WandererFacing;
  speed: number;
  opacity: number;
  phaseElapsed: number;
  stateDuration: number;
  walkCycle: number;
  idleBreath: number;
  hasGlanced: boolean;
  hopElapsed: number;
  hopDuration: number;
  hopHeight: number;
  hopOffset: number;
  isDragging: boolean;
  liftY: number;
  particles: RuneParticle[];
  particleCooldown: number;
}

export interface WandererSimulationOptions {
  maxWanderers?: number;
  fadeDurationSec?: number;
  minIdleSec?: number;
  maxIdleSec?: number;
  minSpeedPx?: number;
  maxSpeedPx?: number;
  separationRadiusPx?: number;
  reducedMotion?: boolean;
  random?: () => number;
}

export interface WandererSimulation {
  readonly wanderers: WandererEntity[];
  readonly maxWanderers: number;
  readonly fadeDurationSec: number;
  readonly minIdleSec: number;
  readonly maxIdleSec: number;
  readonly minSpeedPx: number;
  readonly maxSpeedPx: number;
  readonly separationRadiusPx: number;
  reducedMotion: boolean;
  timeSec: number;
  waypoint: WaypointMarker | null;
  random: () => number;
}

/** Maximum simultaneous active wanderers rendered on stage (`isSelf` always prioritized). */
export const MAX_STAGE_WANDERERS = 10;

const ARCHETYPES: readonly WandererArchetype[] = [
  "pilgrim",
  "knight",
  "scholar",
  "ranger",
] as const;

const DEFAULT_SAFE_LEFT = 28;
const DEFAULT_SAFE_RIGHT = 160;
const DEFAULT_FADE_SEC = 0.65;
const DEFAULT_MIN_IDLE_SEC = 2.5;
const DEFAULT_MAX_IDLE_SEC = 6.0;
const DEFAULT_MIN_SPEED_PX = 16;
const DEFAULT_MAX_SPEED_PX = 28;
const DEFAULT_SEPARATION_PX = 46;
const MAX_DT_SEC = 0.1;

const HOP_DURATION_SEC = 0.36;
const HOP_HEIGHT_PX = 8.2;
const LANDING_HOP_DURATION_SEC = 0.26;
const LANDING_HOP_HEIGHT_PX = 4.2;
const DRAG_LIFT_PX = 5.5;
const DRAG_THRESHOLD_PX = 5;
const BECKON_SPEED_PX = 38;
const WAYPOINT_DURATION_SEC = 0.9;

const INTERACTIVE_TARGET_SELECTOR =
  'a, button, input, textarea, select, [role="button"], [data-presence-hud], [data-dock]';

const WALK_FRAME_COUNT = 6;
const IDLE_FRAME_COUNT = 2;
const TOTAL_SPRITE_FRAMES = WALK_FRAME_COUNT + IDLE_FRAME_COUNT;

const AMBIENT_RUNES = ["^", "·", "°", ")"] as const;
const BURST_RUNES = ["^", "·", "°", "%"] as const;

// ---------------------------------------------------------------------------
// Palette & Typography (aligned with portfolio #111111 / #EEEEE2 / #4ade80 / #60a5fa)
// ---------------------------------------------------------------------------

const RAMP = " .·:-=+*x68%@";
const RAMP_LAST = RAMP.length - 1;

const SPRITE_W = 62;
const SPRITE_H = 74;
const GRID_COLS = 19;
const GRID_ROWS = 23;
const CELL_W = SPRITE_W / GRID_COLS;
const CELL_H = SPRITE_H / GRID_ROWS;
const MAX_DPR = 2;

const SPRITE_FONT =
  '600 5.5px ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace';
const SELF_LABEL_FONT =
  '600 10px "Pixelify Sans", ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace';
const PARTICLE_FONT =
  '600 7.5px ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace';
const SHADOW_FONT =
  '600 7px ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace';

interface ArchetypePalette {
  /** Primary accent RGB for dramatic rim light, lantern/orb glow, and runes. */
  accentRgb: readonly [number, number, number];
  /** Soft transitional RGB blending travertine bone cream toward accent. */
  softRgb: readonly [number, number, number];
  /** Subtle warm/cool cloth RGB for cloak body. */
  clothRgb: readonly [number, number, number];
  /** Aura peak alpha behind the figure's focal accent. */
  auraAlpha: number;
  /** Aura vertical anchor inside sprite (0 = top, 1 = bottom). */
  auraYRatio: number;
  /** Aura horizontal anchor inside sprite (0 = left, 1 = right). */
  auraXRatio: number;
}

const ARCHETYPE_PALETTES: Record<WandererArchetype, ArchetypePalette> = {
  pilgrim: {
    accentRgb: [74, 222, 128], // #4ade80 emerald
    softRgb: [156, 230, 177], // #9CE6B1 soft emerald-cream
    clothRgb: [224, 228, 218], // warm stone-cloth
    auraAlpha: 0.22,
    auraXRatio: 0.72,
    auraYRatio: 0.42,
  },
  knight: {
    accentRgb: [96, 165, 250], // #60a5fa sky steel-blue
    softRgb: [167, 202, 238], // #A7CAEE steel-cream
    clothRgb: [226, 232, 240], // cool burnished bone-steel
    auraAlpha: 0.16,
    auraXRatio: 0.56,
    auraYRatio: 0.36,
  },
  scholar: {
    accentRgb: [238, 238, 226], // #EEEEE2 travertine bone cream
    softRgb: [232, 226, 208], // parchment cream
    clothRgb: [220, 218, 206], // warm robe
    auraAlpha: 0.19,
    auraXRatio: 0.68,
    auraYRatio: 0.48,
  },
  ranger: {
    accentRgb: [94, 234, 212], // #5eead4 teal-emerald
    softRgb: [156, 230, 177], // #9CE6B1 soft emerald
    clothRgb: [218, 230, 222], // mist-tinted cloak
    auraAlpha: 0.17,
    auraXRatio: 0.48,
    auraYRatio: 0.38,
  },
};

// ---------------------------------------------------------------------------
// Math & Deterministic Hashing Helpers
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  return value <= min ? min : value >= max ? max : value;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Deterministic 32-bit FNV-1a hash with Murmur3 avalanche finalizer. */
function hashString32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Deterministically maps a peer session ID to one of the 4 medieval archetypes. */
export function pickArchetype(peerId: string): WandererArchetype {
  const idx = hashString32(peerId) % ARCHETYPES.length;
  return ARCHETYPES[idx] ?? "pilgrim";
}

function randRange(random: () => number, min: number, max: number): number {
  return min + clamp01(random()) * (max - min);
}

/** Resolves the clamped walkable `[minX, maxX]` interval inside the promenade. */
export function resolveWalkBounds(bounds: StageBounds): {
  minX: number;
  maxX: number;
} {
  const width = Number.isFinite(bounds.width) ? Math.max(0, bounds.width) : 0;
  const safeLeft =
    bounds.safeLeft !== undefined && Number.isFinite(bounds.safeLeft)
      ? Math.max(0, bounds.safeLeft)
      : DEFAULT_SAFE_LEFT;
  const safeRight =
    bounds.safeRight !== undefined && Number.isFinite(bounds.safeRight)
      ? Math.max(0, bounds.safeRight)
      : DEFAULT_SAFE_RIGHT;
  const maxX = Math.max(0, width - safeRight);
  const minX = Math.min(safeLeft, maxX);
  return { minX, maxX };
}

// ---------------------------------------------------------------------------
// Pure Autonomous Wanderer Simulation
// ---------------------------------------------------------------------------

export function createWandererSimulation(
  options: WandererSimulationOptions = {}
): WandererSimulation {
  return {
    wanderers: [],
    maxWanderers: Math.max(
      1,
      Math.floor(options.maxWanderers ?? MAX_STAGE_WANDERERS)
    ),
    fadeDurationSec: Math.max(
      0.05,
      options.fadeDurationSec ?? DEFAULT_FADE_SEC
    ),
    minIdleSec: Math.max(0.2, options.minIdleSec ?? DEFAULT_MIN_IDLE_SEC),
    maxIdleSec: Math.max(0.4, options.maxIdleSec ?? DEFAULT_MAX_IDLE_SEC),
    minSpeedPx: Math.max(4, options.minSpeedPx ?? DEFAULT_MIN_SPEED_PX),
    maxSpeedPx: Math.max(8, options.maxSpeedPx ?? DEFAULT_MAX_SPEED_PX),
    separationRadiusPx: Math.max(
      16,
      options.separationRadiusPx ?? DEFAULT_SEPARATION_PX
    ),
    reducedMotion: Boolean(options.reducedMotion),
    timeSec: 0,
    waypoint: null,
    random: options.random ?? Math.random,
  };
}

function pickSpacedPosition(
  sim: WandererSimulation,
  minX: number,
  maxX: number,
  excludeId: string | null,
  preferSelfZone: boolean,
  anchorX?: number
): number {
  const span = maxX - minX;
  if (span <= 1) return minX;

  const others = sim.wanderers.filter(
    (w) => w.phase !== "leaving" && w.id !== excludeId
  );

  let bestX = minX + span * 0.5;
  let bestScore = -Infinity;
  const samples = 7;

  for (let i = 0; i < samples; i++) {
    let candidate: number;
    if (anchorX !== undefined) {
      // Stroll target: pick calm medium distance from current x
      const maxStep = Math.min(span, 220);
      const minStep = Math.min(span * 0.4, 44);
      const dir = sim.random() < 0.5 ? -1 : 1;
      const dist = randRange(sim.random, minStep, Math.max(minStep + 4, maxStep));
      candidate = clamp(anchorX + dir * dist, minX, maxX);
      // If near an edge and barely moved, stroll inward instead
      if (Math.abs(candidate - anchorX) < minStep * 0.5) {
        candidate = clamp(anchorX - dir * dist, minX, maxX);
      }
    } else if (preferSelfZone && i === 0) {
      // Keep the user's own wanderer naturally noticeable in the comfortable mid-left promenade
      candidate = minX + span * randRange(sim.random, 0.25, 0.65);
    } else {
      candidate = randRange(sim.random, minX, maxX);
    }

    let minDist = span;
    for (const other of others) {
      const dCurr = Math.abs(candidate - other.x);
      const dTarget = Math.abs(candidate - other.targetX);
      const d = Math.min(dCurr, dTarget);
      if (d < minDist) minDist = d;
    }

    const travelBonus =
      anchorX !== undefined
        ? Math.min(Math.abs(candidate - anchorX), 140) * 0.15
        : 0;
    const score = minDist + travelBonus;

    if (score > bestScore) {
      bestScore = score;
      bestX = candidate;
    }
  }

  return clamp(bestX, minX, maxX);
}

function spawnRuneBurst(
  sim: WandererSimulation,
  entity: WandererEntity,
  count: number
): void {
  if (sim.reducedMotion) return;
  for (let i = 0; i < count; i++) {
    if (entity.particles.length >= 10) break;
    const char =
      BURST_RUNES[Math.floor(sim.random() * BURST_RUNES.length)] ?? "·";
    entity.particles.push({
      x: randRange(sim.random, -16, 16),
      y: randRange(sim.random, -56, -8),
      vx: randRange(sim.random, -10, 10),
      vy: randRange(sim.random, -22, -9),
      char,
      age: 0,
      maxAge: randRange(sim.random, 0.55, 1.05),
      accent: i % 2 === 0 || entity.isSelf,
    });
  }
}

function spawnAmbientRune(
  sim: WandererSimulation,
  entity: WandererEntity
): void {
  if (sim.reducedMotion || entity.particles.length >= 2) return;
  const char =
    AMBIENT_RUNES[Math.floor(sim.random() * AMBIENT_RUNES.length)] ?? "·";
  const side = sim.random() < 0.5 ? -1 : 1;
  entity.particles.push({
    x: side * randRange(sim.random, 10, 22),
    y: randRange(sim.random, -54, -18),
    vx: randRange(sim.random, -2.5, 2.5),
    vy: randRange(sim.random, -11.5, -6.5),
    char,
    age: 0,
    maxAge: randRange(sim.random, 1.6, 2.7),
    accent: sim.random() < 0.65 || entity.isSelf,
  });
}

/**
 * Reconciles the simulation against the latest `PeerPresence[]` snapshot.
 *
 * - Caps active wanderers at `sim.maxWanderers` while ALWAYS prioritizing `isSelf === true`.
 * - New peers enter smoothly (`entering`) with a rune burst.
 * - Departed peers transition to `leaving` and dissolve cleanly.
 * - A peer reappearing while `leaving` revives in place without duplication.
 */
export function syncSimulationPeers(
  sim: WandererSimulation,
  peers: readonly PeerPresence[],
  bounds: StageBounds,
  _now?: number
): void {
  const { minX, maxX } = resolveWalkBounds(bounds);

  // Deduplicate incoming peers by id (prefer isSelf === true if a duplicate exists)
  const deduped = new Map<string, PeerPresence>();
  for (const peer of peers) {
    if (!peer || typeof peer.id !== "string" || peer.id.length === 0) continue;
    const prev = deduped.get(peer.id);
    if (!prev || (peer.isSelf && !prev.isSelf)) {
      deduped.set(peer.id, peer);
    }
  }

  // Existing lookup map
  const existingById = new Map<string, WandererEntity>();
  for (const entity of sim.wanderers) {
    existingById.set(entity.id, entity);
  }

  // Select up to `sim.maxWanderers` peers, strictly prioritizing `isSelf` first,
  // then peers already active on stage (to avoid visual churn), then earliest `joinedAt`.
  const candidates = Array.from(deduped.values());
  candidates.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    const aActive = existingById.has(a.id) && existingById.get(a.id)!.phase !== "leaving";
    const bActive = existingById.has(b.id) && existingById.get(b.id)!.phase !== "leaving";
    if (aActive !== bActive) return aActive ? -1 : 1;
    if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const selected = candidates.slice(0, sim.maxWanderers);
  const selectedIds = new Set(selected.map((p) => p.id));

  // 1. Transition departed (or displaced) entities to "leaving"
  for (let i = sim.wanderers.length - 1; i >= 0; i--) {
    const entity = sim.wanderers[i]!;
    entity.x = clamp(entity.x, minX, maxX);
    entity.targetX = clamp(entity.targetX, minX, maxX);

    if (!selectedIds.has(entity.id)) {
      if (sim.reducedMotion) {
        sim.wanderers.splice(i, 1);
      } else if (entity.phase !== "leaving") {
        entity.phase = "leaving";
        entity.phaseElapsed = 0;
        entity.isDragging = false;
        entity.liftY = 0;
        spawnRuneBurst(sim, entity, 4);
      }
    }
  }

  // 2. Spawn new peers, update existing ones, and revive any returning "leaving" peer
  for (const peer of selected) {
    const existing = existingById.get(peer.id);
    if (existing) {
      existing.isSelf = peer.isSelf;
      existing.path = peer.path;
      existing.country = peer.country;
      existing.joinedAt = peer.joinedAt;
      existing.x = clamp(existing.x, minX, maxX);
      existing.targetX = clamp(existing.targetX, minX, maxX);

      if (existing.phase === "leaving") {
        if (sim.reducedMotion) {
          existing.phase = "idle";
          existing.opacity = 1;
          existing.phaseElapsed = 0;
        } else {
          existing.phase = "entering";
          existing.phaseElapsed = existing.opacity * sim.fadeDurationSec;
          spawnRuneBurst(sim, existing, 3);
        }
      }
      continue;
    }

    const startX = pickSpacedPosition(sim, minX, maxX, null, peer.isSelf);
    const initialFacing: WandererFacing = sim.random() < 0.5 ? 1 : -1;
    const entity: WandererEntity = {
      id: peer.id,
      archetype: pickArchetype(peer.id),
      isSelf: peer.isSelf,
      path: peer.path,
      country: peer.country,
      joinedAt: peer.joinedAt,
      phase: sim.reducedMotion ? "idle" : "entering",
      x: startX,
      targetX: startX,
      facing: initialFacing,
      speed: randRange(sim.random, sim.minSpeedPx, sim.maxSpeedPx),
      opacity: sim.reducedMotion ? 1 : 0,
      phaseElapsed: 0,
      stateDuration: randRange(sim.random, 0.9, 2.2),
      walkCycle: 0,
      idleBreath: randRange(sim.random, 0, Math.PI * 2),
      hasGlanced: false,
      hopElapsed: 0,
      hopDuration: 0,
      hopHeight: 0,
      hopOffset: 0,
      isDragging: false,
      liftY: 0,
      particles: [],
      particleCooldown: randRange(sim.random, 0.8, 2.2),
    };

    sim.wanderers.push(entity);
    spawnRuneBurst(sim, entity, 5);
  }
}

/**
 * Advances autonomous walking, idle pauses, horizontal separation, entering/leaving
 * dissolves, and ambient medieval rune particles by `dtSec` (clamped <= 0.1s).
 */
export function stepSimulation(
  sim: WandererSimulation,
  dtSec: number,
  bounds: StageBounds,
  _now?: number
): void {
  const dt = Number.isFinite(dtSec) ? clamp(dtSec, 0, MAX_DT_SEC) : 0;
  const { minX, maxX } = resolveWalkBounds(bounds);
  const span = maxX - minX;

  if (sim.reducedMotion) {
    // Keep everyone crisp, static, bounded, and particle-free
    sim.waypoint = null;
    for (let i = sim.wanderers.length - 1; i >= 0; i--) {
      const entity = sim.wanderers[i]!;
      if (entity.phase === "leaving") {
        sim.wanderers.splice(i, 1);
        continue;
      }
      entity.x = clamp(entity.x, minX, maxX);
      entity.targetX = entity.x;
      entity.phase = "idle";
      entity.opacity = 1;
      entity.hopElapsed = 0;
      entity.hopDuration = 0;
      entity.hopOffset = 0;
      entity.liftY = 0;
      entity.particles.length = 0;
    }
    return;
  }

  sim.timeSec += dt;

  if (sim.waypoint) {
    sim.waypoint.x = clamp(sim.waypoint.x, minX, maxX);
    if (dt > 0) {
      sim.waypoint.age += dt;
      if (sim.waypoint.age >= sim.waypoint.maxAge) {
        sim.waypoint = null;
      }
    }
  }

  if (dt <= 0) {
    for (const entity of sim.wanderers) {
      entity.x = clamp(entity.x, minX, maxX);
      entity.targetX = clamp(entity.targetX, minX, maxX);
    }
    return;
  }

  const fadeRate = 1 / sim.fadeDurationSec;

  for (let i = sim.wanderers.length - 1; i >= 0; i--) {
    const entity = sim.wanderers[i]!;

    // Always clamp positions first in case viewport narrowed or safeRightInset grew
    entity.x = clamp(entity.x, minX, maxX);
    entity.targetX = clamp(entity.targetX, minX, maxX);

    // Update parabolic hop arc (rises smoothly and settles back to 0)
    if (entity.hopDuration > 0) {
      entity.hopElapsed += dt;
      if (entity.hopElapsed >= entity.hopDuration) {
        entity.hopElapsed = 0;
        entity.hopDuration = 0;
        entity.hopOffset = 0;
      } else {
        const t = clamp01(entity.hopElapsed / entity.hopDuration);
        entity.hopOffset = entity.hopHeight * 4 * t * (1 - t);
      }
    } else {
      entity.hopOffset = 0;
    }

    // Smooth vertical drag lift
    const targetLift = entity.isDragging ? DRAG_LIFT_PX : 0;
    const liftLerp = clamp01(dt * 18);
    entity.liftY += (targetLift - entity.liftY) * liftLerp;
    if (Math.abs(targetLift - entity.liftY) < 0.05) {
      entity.liftY = targetLift;
    }

    // Update rune particles
    for (let p = entity.particles.length - 1; p >= 0; p--) {
      const particle = entity.particles[p]!;
      particle.age += dt;
      if (particle.age >= particle.maxAge) {
        entity.particles.splice(p, 1);
        continue;
      }
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.vx += Math.sin(sim.timeSec * 2.4 + p * 1.9) * 1.8 * dt;
    }

    // Sparse ambient rune emission for settled wanderers
    if (entity.phase === "idle" || entity.phase === "walking") {
      entity.particleCooldown -= dt;
      if (entity.particleCooldown <= 0) {
        spawnAmbientRune(sim, entity);
        entity.particleCooldown = randRange(sim.random, 1.8, 3.6);
      }
    }

    // Ensure non-leaving entities finish fading in even if beckoned/dragged mid-entry
    if (
      entity.phase !== "leaving" &&
      entity.phase !== "entering" &&
      entity.opacity < 1
    ) {
      entity.opacity = clamp01(entity.opacity + dt * fadeRate);
    }

    if (entity.isDragging) {
      entity.idleBreath += dt;
      continue;
    }

    if (entity.phase === "entering") {
      entity.phaseElapsed += dt;
      entity.idleBreath += dt;
      entity.opacity = clamp01(entity.opacity + dt * fadeRate);
      if (entity.opacity >= 1) {
        entity.opacity = 1;
        entity.phase = "idle";
        entity.phaseElapsed = 0;
        entity.hasGlanced = false;
        entity.stateDuration = randRange(sim.random, 0.9, 2.2);
      }
      continue;
    }

    if (entity.phase === "leaving") {
      entity.phaseElapsed += dt;
      entity.idleBreath += dt;
      entity.opacity = clamp01(entity.opacity - dt * fadeRate);
      if (entity.opacity <= 0) {
        sim.wanderers.splice(i, 1);
      }
      continue;
    }

    if (entity.phase === "idle") {
      entity.phaseElapsed += dt;
      entity.idleBreath += dt;

      // Occasional quiet glance to the other side midway through a longer pause
      if (
        !entity.hasGlanced &&
        entity.stateDuration > 3.2 &&
        entity.phaseElapsed >= entity.stateDuration * 0.55
      ) {
        entity.hasGlanced = true;
        if (sim.random() < 0.42) {
          entity.facing = entity.facing === 1 ? -1 : 1;
        }
      }

      // Soft horizontal separation: if crowded by another active wanderer,
      // gently nudge this wanderer to start a short stroll away instead of overlapping.
      if (span >= sim.separationRadiusPx * 1.25) {
        let nearestDx = Infinity;
        for (const other of sim.wanderers) {
          if (other.id === entity.id || other.phase === "leaving") continue;
          const dx = entity.x - other.x;
          if (Math.abs(dx) < Math.abs(nearestDx)) {
            nearestDx = dx;
          }
        }
        if (Math.abs(nearestDx) < sim.separationRadiusPx) {
          // Shorten remaining idle pause so crowded figures naturally disperse
          entity.phaseElapsed += dt * 2.2;
        }
      }

      if (entity.phaseElapsed >= entity.stateDuration) {
        if (span >= 18) {
          const nextTarget = pickSpacedPosition(
            sim,
            minX,
            maxX,
            entity.id,
            false,
            entity.x
          );
          if (Math.abs(nextTarget - entity.x) >= 6) {
            entity.targetX = nextTarget;
            entity.facing = nextTarget >= entity.x ? 1 : -1;
            entity.speed = randRange(sim.random, sim.minSpeedPx, sim.maxSpeedPx);
            entity.phase = "walking";
            entity.phaseElapsed = 0;
            entity.hasGlanced = false;
            continue;
          }
        }
        // Narrow viewport fallback: remain idle and occasionally turn
        entity.phaseElapsed = 0;
        entity.hasGlanced = false;
        entity.stateDuration = randRange(sim.random, sim.minIdleSec, sim.maxIdleSec);
        if (sim.random() < 0.5) {
          entity.facing = entity.facing === 1 ? -1 : 1;
        }
      }
      continue;
    }

    // phase === "walking"
    const dx = entity.targetX - entity.x;
    const absDx = Math.abs(dx);
    if (absDx <= 0.75) {
      entity.x = clamp(entity.targetX, minX, maxX);
      entity.phase = "idle";
      entity.phaseElapsed = 0;
      entity.hasGlanced = false;
      entity.stateDuration = randRange(sim.random, sim.minIdleSec, sim.maxIdleSec);
      continue;
    }

    const dir: WandererFacing = dx >= 0 ? 1 : -1;
    entity.facing = dir;
    const step = entity.speed * dt;
    if (step >= absDx) {
      entity.x = clamp(entity.targetX, minX, maxX);
      entity.phase = "idle";
      entity.phaseElapsed = 0;
      entity.hasGlanced = false;
      entity.stateDuration = randRange(sim.random, sim.minIdleSec, sim.maxIdleSec);
    } else {
      entity.x = clamp(entity.x + dir * step, minX, maxX);
      entity.walkCycle =
        (entity.walkCycle + dt * (entity.speed / 6.0)) % WALK_FRAME_COUNT;
    }
  }
}

// ---------------------------------------------------------------------------
// Pure Interactive Helpers (Hit-testing, Click Hop, Bounded Drag & Beckon)
// ---------------------------------------------------------------------------

/**
 * Hit-tests canvas-local `(x, y)` coordinates against active wanderers.
 * Prioritizes `isSelf` (rendered on top), then the horizontally closest figure.
 */
export function hitTestWanderer(
  sim: WandererSimulation,
  x: number,
  y: number,
  canvasHeight: number,
  scale = 1
): WandererEntity | null {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(canvasHeight) ||
    canvasHeight <= 0
  ) {
    return null;
  }

  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const groundY = canvasHeight - (safeScale < 0.9 ? 6 : 8);
  const halfW = SPRITE_W * 0.45 * safeScale;
  const spriteH = SPRITE_H * safeScale;

  let best: WandererEntity | null = null;
  let bestDist = Infinity;

  for (const entity of sim.wanderers) {
    if (entity.phase === "leaving" || entity.opacity <= 0.15) continue;

    const lift = entity.hopOffset + entity.liftY;
    const bottomY = groundY - lift + 6 * safeScale;
    const topY = groundY - lift - spriteH;
    const dx = Math.abs(x - entity.x);

    if (dx > halfW || y < topY || y > bottomY) continue;

    if (
      best === null ||
      (entity.isSelf && !best.isSelf) ||
      (entity.isSelf === best.isSelf && dx < bestDist)
    ) {
      best = entity;
      bestDist = dx;
    }
  }

  return best;
}

/**
 * Triggers a cute springy mini-hop + ASCII rune burst and flips facing on a wanderer.
 * Under `reducedMotion`, gently flips facing without spring animation or particles.
 */
export function triggerWandererHop(
  sim: WandererSimulation,
  id: string,
  _now?: number
): boolean {
  const entity = sim.wanderers.find(
    (w) => w.id === id && w.phase !== "leaving"
  );
  if (!entity) return false;

  entity.facing = entity.facing === 1 ? -1 : 1;

  if (sim.reducedMotion) {
    entity.hopElapsed = 0;
    entity.hopDuration = 0;
    entity.hopHeight = 0;
    entity.hopOffset = 0;
    return true;
  }

  entity.hopElapsed = 0;
  entity.hopDuration = HOP_DURATION_SEC;
  entity.hopHeight = HOP_HEIGHT_PX;
  entity.hopOffset = 0;
  spawnRuneBurst(sim, entity, 5);
  return true;
}

/**
 * Slides a wanderer horizontally during a pointer drag, strictly clamped to
 * `[bounds.minX, bounds.maxX]` so it can never enter the HUD safe zone or leave the promenade.
 */
export function dragWandererTo(
  sim: WandererSimulation,
  id: string,
  targetX: number,
  bounds: StageBounds,
  _now?: number
): boolean {
  const entity = sim.wanderers.find(
    (w) => w.id === id && w.phase !== "leaving"
  );
  if (!entity) return false;

  const { minX, maxX } = resolveWalkBounds(bounds);
  const clampedX = clamp(
    Number.isFinite(targetX) ? targetX : entity.x,
    minX,
    maxX
  );
  const dx = clampedX - entity.x;
  if (Math.abs(dx) >= 1.5) {
    entity.facing = dx > 0 ? 1 : -1;
  }

  entity.x = clampedX;
  entity.targetX = clampedX;
  entity.isDragging = true;
  entity.liftY = sim.reducedMotion ? 0 : DRAG_LIFT_PX;
  if (entity.phase === "walking") {
    entity.phase = "idle";
    entity.phaseElapsed = 0;
  }
  return true;
}

/**
 * Beckons the `isSelf` wanderer to stroll calmly toward `clamp(targetX, minX, maxX)`
 * and drops a subtle fading emerald ground waypoint marker at that position.
 */
export function beckonSelfTo(
  sim: WandererSimulation,
  targetX: number,
  bounds: StageBounds,
  _now?: number
): boolean {
  const self = sim.wanderers.find((w) => w.isSelf && w.phase !== "leaving");
  if (!self) return false;

  const { minX, maxX } = resolveWalkBounds(bounds);
  const clampedX = clamp(
    Number.isFinite(targetX) ? targetX : self.x,
    minX,
    maxX
  );
  const dx = clampedX - self.x;

  self.isDragging = false;
  self.liftY = 0;
  if (Math.abs(dx) >= 0.75) {
    self.facing = dx >= 0 ? 1 : -1;
  }

  if (sim.reducedMotion) {
    self.x = clampedX;
    self.targetX = clampedX;
    self.phase = "idle";
    sim.waypoint = null;
    return true;
  }

  sim.waypoint = {
    x: clampedX,
    age: 0,
    maxAge: WAYPOINT_DURATION_SEC,
  };
  self.targetX = clampedX;

  if (Math.abs(dx) > 0.75) {
    self.speed = BECKON_SPEED_PX;
    self.phase = "walking";
    self.phaseElapsed = 0;
    self.hasGlanced = false;
  }

  return true;
}

function releaseDraggedWanderer(
  sim: WandererSimulation,
  id: string,
  bounds: StageBounds
): boolean {
  const entity = sim.wanderers.find((w) => w.id === id);
  if (!entity) return false;

  const { minX, maxX } = resolveWalkBounds(bounds);
  entity.isDragging = false;
  entity.x = clamp(entity.x, minX, maxX);
  entity.targetX = entity.x;

  if (entity.phase === "leaving") {
    entity.liftY = 0;
    return true;
  }

  entity.phase = "idle";
  entity.phaseElapsed = 0;
  entity.hasGlanced = false;
  entity.stateDuration = randRange(sim.random, 1.2, 2.8);

  if (sim.reducedMotion) {
    entity.liftY = 0;
    entity.hopElapsed = 0;
    entity.hopDuration = 0;
    entity.hopOffset = 0;
  } else {
    entity.hopElapsed = 0;
    entity.hopDuration = LANDING_HOP_DURATION_SEC;
    entity.hopHeight = LANDING_HOP_HEIGHT_PX;
    entity.hopOffset = 0;
    spawnRuneBurst(sim, entity, 4);
  }

  return true;
}

function nudgeWandererStroll(
  sim: WandererSimulation,
  id: string,
  bounds: StageBounds
): void {
  if (sim.reducedMotion) return;
  const entity = sim.wanderers.find(
    (w) => w.id === id && w.phase !== "leaving"
  );
  if (!entity) return;

  const { minX, maxX } = resolveWalkBounds(bounds);
  const span = maxX - minX;
  if (span < 20) return;

  const stepDist = randRange(sim.random, 32, Math.min(76, span * 0.55));
  let target = clamp(entity.x + entity.facing * stepDist, minX, maxX);
  if (Math.abs(target - entity.x) < 12) {
    target = clamp(entity.x - entity.facing * stepDist, minX, maxX);
  }
  if (Math.abs(target - entity.x) < 8) return;

  entity.targetX = target;
  entity.facing = target >= entity.x ? 1 : -1;
  entity.speed = randRange(sim.random, sim.minSpeedPx, sim.maxSpeedPx);
  entity.phase = "walking";
  entity.phaseElapsed = 0;
  entity.hasGlanced = false;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    typeof Element !== "undefined" &&
    target instanceof Element &&
    target.closest(INTERACTIVE_TARGET_SELECTOR) !== null
  );
}

// ---------------------------------------------------------------------------
// 3D Isometric SDF Raymarcher & Lazy Pre-Baked ASCII Sprite Cache
// ---------------------------------------------------------------------------

const MAT_CLOAK = 0;
const MAT_HOOD_SHADOW = 1;
const MAT_MANTLE = 2;
const MAT_ACCENT = 3;
const MAT_WOOD_LEATHER = 4;

// Isometric 3/4 camera: turned slightly toward front-right so both profile & face cowl read cleanly
const ISO_YAW = 0.52;
const ISO_PITCH = 0.25;
const CAM_DIST = 5.2;
const COS_YAW = Math.cos(ISO_YAW);
const SIN_YAW = Math.sin(ISO_YAW);
const COS_PITCH = Math.cos(ISO_PITCH);
const SIN_PITCH = Math.sin(ISO_PITCH);

// Camera basis vectors matching `ascii-sculpture.ts`
const CAM_POS_X = SIN_YAW * COS_PITCH * CAM_DIST;
const CAM_POS_Y = SIN_PITCH * CAM_DIST;
const CAM_POS_Z = COS_YAW * COS_PITCH * CAM_DIST;

const CAM_FWD_X = -SIN_YAW * COS_PITCH;
const CAM_FWD_Y = -SIN_PITCH;
const CAM_FWD_Z = -COS_YAW * COS_PITCH;

const CAM_RIGHT_X = COS_YAW;
const CAM_RIGHT_Y = 0;
const CAM_RIGHT_Z = -SIN_YAW;

const CAM_UP_X = -SIN_YAW * SIN_PITCH;
const CAM_UP_Y = COS_PITCH;
const CAM_UP_Z = -COS_YAW * SIN_PITCH;

// Key light (upper-front-right) & dramatic rim light (upper-back-left along hood & cloak edge)
const KEY_LEN = Math.hypot(0.56, 0.72, 0.41);
const KEY_X = 0.56 / KEY_LEN;
const KEY_Y = 0.72 / KEY_LEN;
const KEY_Z = 0.41 / KEY_LEN;

const RIM_LEN = Math.hypot(-0.74, 0.58, -0.34);
const RIM_X = -0.74 / RIM_LEN;
const RIM_Y = 0.58 / RIM_LEN;
const RIM_Z = -0.34 / RIM_LEN;

const RAY_MAX_STEPS = 40;
const RAY_STEP_SCALE = 0.72;
const RAY_HIT_EPS = 0.0045;
const RAY_NORM_EPS = 0.003;
const BOUND_RADIUS_SQ = 1.45 * 1.45;

// SDF primitive math
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return (a < b ? a : b) - h * h * k * 0.25;
}

function smax(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return (a > b ? a : b) + h * h * k * 0.25;
}

function sdSphere(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number
): number {
  return Math.hypot(px - cx, py - cy, pz - cz) - r;
}

function sdCapsule(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  r: number
): number {
  const pax = px - ax;
  const pay = py - ay;
  const paz = pz - az;
  const bax = bx - ax;
  const bay = by - ay;
  const baz = bz - az;
  const denom = bax * bax + bay * bay + baz * baz;
  const h = denom > 1e-6 ? clamp01((pax * bax + pay * bay + paz * baz) / denom) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h, paz - baz * h) - r;
}

function sdCappedCone(
  rXZ: number,
  py: number,
  h: number,
  r1: number,
  r2: number
): number {
  const k1x = r2;
  const k1y = h;
  const k2x = r2 - r1;
  const k2y = 2 * h;
  const rCap = py < 0 ? r1 : r2;
  const cax = rXZ - (rXZ < rCap ? rXZ : rCap);
  const cay = Math.abs(py) - h;
  const denom = k2x * k2x + k2y * k2y;
  const t = denom > 1e-6 ? clamp01(((k1x - rXZ) * k2x + (k1y - py) * k2y) / denom) : 0;
  const cbx = rXZ - k1x + k2x * t;
  const cby = py - k1y + k2y * t;
  const s = cbx < 0 && cay < 0 ? -1 : 1;
  return (
    s *
    Math.sqrt(
      Math.min(cax * cax + cay * cay, cbx * cbx + cby * cby)
    )
  );
}

function sdRoundBox(
  px: number,
  py: number,
  pz: number,
  bx: number,
  by: number,
  bz: number,
  r: number
): number {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const qz = Math.abs(pz) - bz + r;
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  const oz = qz > 0 ? qz : 0;
  const maxQ = qx > qy ? (qx > qz ? qx : qz) : qy > qz ? qy : qz;
  return Math.hypot(ox, oy, oz) + (maxQ < 0 ? maxQ : 0) - r;
}

// Reusable pose state populated once per baked frame to keep SDF inner loop zero-GC
let poseArchetype: WandererArchetype = "pilgrim";
let poseStride = 0;
let poseStrideCos = 1;
let poseBob = 0;
let poseLean = 0;
let poseHemSway = 0;
let poseBreath = 0;
let hitMaterial = MAT_CLOAK;

function configurePose(
  archetype: WandererArchetype,
  frameIndex: number
): void {
  poseArchetype = archetype;
  if (frameIndex < WALK_FRAME_COUNT) {
    const theta = (frameIndex / WALK_FRAME_COUNT) * Math.PI * 2;
    poseStride = Math.sin(theta);
    poseStrideCos = Math.cos(theta);
    poseBob = Math.abs(poseStrideCos) * 0.048;
    poseLean = 0.06;
    poseHemSway = poseStride * 0.075;
    poseBreath = 0;
  } else {
    const idleIdx = frameIndex - WALK_FRAME_COUNT;
    poseStride = 0;
    poseStrideCos = 1;
    poseBreath = idleIdx === 1 ? 1 : 0;
    poseBob = poseBreath * 0.022;
    poseLean = 0;
    poseHemSway = poseBreath * 0.015;
  }
}

/** Evaluates the 3D medieval wanderer SDF at `(px, py, pz)` and writes `hitMaterial`. */
function sampleWandererSdf(px: number, py: number, pz: number): number {
  // Subtle walk bob + gentle forward torso lean
  const y = py - poseBob;
  const leanShift = (y + 0.85) * poseLean;
  const x = px - leanShift;
  const z = pz;

  // Articulated boots peeking below the cloak hem
  const lFootX = poseStride * 0.21;
  const lFootY = -0.84 + Math.max(0, poseStrideCos) * 0.095;
  const rFootX = -poseStride * 0.21;
  const rFootY = -0.84 + Math.max(0, -poseStrideCos) * 0.095;

  const dLeftBoot = sdCapsule(
    px,
    py,
    pz,
    lFootX - 0.04,
    lFootY,
    0.11,
    lFootX + 0.08,
    lFootY - 0.02,
    0.11,
    0.075
  );
  const dRightBoot = sdCapsule(
    px,
    py,
    pz,
    rFootX - 0.04,
    rFootY,
    -0.11,
    rFootX + 0.08,
    rFootY - 0.02,
    -0.11,
    0.075
  );
  const dBoots = Math.min(dLeftBoot, dRightBoot);

  let dMin = dBoots;
  let mat = MAT_WOOD_LEATHER;

  // Cloak vertical drapery folds
  const angle = Math.atan2(z, x);
  const foldFactor = clamp01((0.35 - y) / 1.15);
  const folds =
    (Math.sin(angle * 5.0 + y * 1.4) * 0.022 +
      Math.cos(angle * 3.0 - y * 0.9) * 0.014) *
    foldFactor;

  if (poseArchetype === "pilgrim") {
    // Sweeping A-line medieval traveler's cloak trailing gently backward
    const swayX = x + foldFactor * (0.08 + poseHemSway);
    const rCloak = Math.hypot(swayX * 0.94, z * 1.02);
    const dCloak =
      sdCappedCone(rCloak, y + 0.14, 0.68, 0.45, 0.21) + folds;

    // Draped shoulder mantle/cowl collar
    const dMantle =
      sdCappedCone(Math.hypot(x * 0.9, z * 0.9), y - 0.43, 0.17, 0.36, 0.21) -
      0.025;

    // Deep pointed medieval hood with recessed dark cowl face cavity
    const dHoodDome = sdSphere(x, y, z, 0.0, 0.67, 0.0, 0.245);
    const dHoodTail = sdCapsule(x, y, z, -0.02, 0.7, 0.0, -0.28, 0.56, 0.0, 0.095);
    const dHoodOuter = smin(dHoodDome, dHoodTail, 0.11);
    const dFaceCut = sdSphere(x, y, z, 0.19, 0.63, 0.0, 0.155);
    const dHood = smax(dHoodOuter, -dFaceCut, 0.03);
    const dFaceInner = sdSphere(x, y, z, 0.05, 0.63, 0.0, 0.13);

    // Walking staff held slightly ahead, swinging subtly with stride
    const staffSwing = -poseStride * 0.07;
    const dStaff = sdCapsule(
      px,
      py,
      pz,
      0.38 + staffSwing * 0.4,
      -0.88,
      0.24,
      0.47 + staffSwing,
      0.74 + poseBob * 0.6,
      0.24,
      0.038
    );
    // Glowing emerald lantern suspended from the crooked staff tip
    const dStaffHook = sdCapsule(
      px,
      py,
      pz,
      0.47 + staffSwing,
      0.74 + poseBob * 0.6,
      0.24,
      0.58 + staffSwing,
      0.67 + poseBob * 0.6,
      0.24,
      0.032
    );
    const dLantern = sdSphere(
      px,
      py,
      pz,
      0.58 + staffSwing,
      0.54 + poseBob * 0.6,
      0.24,
      0.098
    );

    const dBody = smin(dCloak, dHood, 0.07);
    if (dBody < dMin) {
      dMin = dBody;
      mat = MAT_CLOAK;
    }
    if (dMantle < dMin) {
      dMin = dMantle;
      mat = MAT_MANTLE;
    }
    if (dFaceInner < dMin) {
      dMin = dFaceInner;
      mat = MAT_HOOD_SHADOW;
    }
    const dWood = Math.min(dStaff, dStaffHook);
    if (dWood < dMin) {
      dMin = dWood;
      mat = MAT_WOOD_LEATHER;
    }
    if (dLantern < dMin) {
      dMin = dLantern;
      mat = MAT_ACCENT;
    }
  } else if (poseArchetype === "knight") {
    // Broad armored torso + surcoat skirt + flowing half-cape
    const dCuirass = sdRoundBox(x, y - 0.18, z, 0.19, 0.32, 0.24, 0.09);
    const dSurcoat =
      sdCappedCone(
        Math.hypot(x + foldFactor * 0.03, z * 1.05),
        y + 0.34,
        0.38,
        0.31,
        0.21
      ) + folds * 0.8;

    // Armored pauldrons
    const dPauldronL = sdSphere(x, y, z, 0.0, 0.44, 0.25, 0.155);
    const dPauldronR = sdSphere(x, y, z, 0.0, 0.44, -0.25, 0.155);
    const dArmor = smin(
      dCuirass,
      Math.min(dPauldronL, dPauldronR),
      0.06
    );

    // Sallet / greathelm with crest ridge + visor slit
    const dHelm = sdCapsule(x, y, z, 0.0, 0.59, 0.0, 0.01, 0.77, 0.0, 0.185);
    const dHelmCrest = sdRoundBox(x - 0.01, y - 0.84, z, 0.16, 0.06, 0.032, 0.02);
    const dVisorSlit = sdRoundBox(x - 0.17, y - 0.67, z, 0.06, 0.032, 0.13, 0.01);
    const dHelmFinal = smax(smin(dHelm, dHelmCrest, 0.03), -dVisorSlit, 0.012);
    const dVisorCore = sdRoundBox(x - 0.11, y - 0.67, z, 0.04, 0.028, 0.11, 0.01);

    // Billowing short traveler's cape trailing behind shoulders
    const capeSway = 0.08 + poseHemSway * 1.1;
    const dCape = sdCapsule(
      x,
      y,
      z,
      -0.16,
      0.44,
      0.0,
      -0.38 - capeSway,
      -0.46,
      0.0,
      0.16
    );

    // Diagonal scabbard & bright steel sword hilt at side/back
    const dScabbard = sdCapsule(
      x,
      y,
      z,
      -0.34,
      -0.56,
      0.24,
      0.16,
      0.02,
      0.25,
      0.036
    );
    const dHilt = sdCapsule(x, y, z, 0.14, 0.01, 0.25, 0.28, 0.17, 0.25, 0.034);
    const dCrossguard = sdCapsule(
      x,
      y,
      z,
      0.08,
      0.11,
      0.25,
      0.24,
      -0.05,
      0.25,
      0.032
    );
    const dSwordSteel = Math.min(dHilt, dCrossguard);

    const dCloth = Math.min(dSurcoat, dCape);
    if (dCloth < dMin) {
      dMin = dCloth;
      mat = MAT_CLOAK;
    }
    const dPlate = Math.min(dArmor, dHelmFinal);
    if (dPlate < dMin) {
      dMin = dPlate;
      mat = MAT_MANTLE;
    }
    if (dVisorCore < dMin) {
      dMin = dVisorCore;
      mat = MAT_HOOD_SHADOW;
    }
    if (dScabbard < dMin) {
      dMin = dScabbard;
      mat = MAT_WOOD_LEATHER;
    }
    if (dSwordSteel < dMin) {
      dMin = dSwordSteel;
      mat = MAT_ACCENT;
    }
  } else if (poseArchetype === "scholar") {
    // Tall columnar pleated robe with flowing draped hem
    const swayX = x + foldFactor * (0.05 + poseHemSway * 0.75);
    const dRobe =
      sdCappedCone(Math.hypot(swayX * 0.94, z), y + 0.16, 0.68, 0.42, 0.18) +
      folds * 1.15;

    // Tiered scholarly mantle over shoulders
    const dMantle =
      sdCappedCone(Math.hypot(x * 0.92, z), y - 0.38, 0.18, 0.37, 0.2) - 0.02;

    // Tall pointed archivist cowl/hood
    const dHoodBase = sdSphere(x, y, z, 0.0, 0.65, 0.0, 0.23);
    const dHoodSpire = sdCapsule(x, y, z, 0.0, 0.69, 0.0, -0.15, 0.99, 0.0, 0.082);
    const dHoodOuter = smin(dHoodBase, dHoodSpire, 0.09);
    const dFaceCut = sdSphere(x, y, z, 0.17, 0.62, 0.0, 0.14);
    const dHood = smax(dHoodOuter, -dFaceCut, 0.025);
    const dFaceInner = sdSphere(x, y, z, 0.04, 0.62, 0.0, 0.12);

    // Extended sleeve + floating luminous arcane orb / codex ahead of torso
    const dSleeve = sdCapsule(x, y, z, 0.08, 0.28, 0.14, 0.34, 0.18, 0.14, 0.088);
    const orbFloat = Math.sin(poseStride * 1.5 + poseBreath * Math.PI) * 0.045;
    const dOrb = sdSphere(
      px,
      py,
      pz,
      0.52,
      0.26 + orbFloat + poseBob * 0.4,
      0.14,
      0.118
    );

    const dCloth = smin(smin(dRobe, dHood, 0.07), dSleeve, 0.05);
    if (dCloth < dMin) {
      dMin = dCloth;
      mat = MAT_CLOAK;
    }
    if (dMantle < dMin) {
      dMin = dMantle;
      mat = MAT_MANTLE;
    }
    if (dFaceInner < dMin) {
      dMin = dFaceInner;
      mat = MAT_HOOD_SHADOW;
    }
    if (dOrb < dMin) {
      dMin = dOrb;
      mat = MAT_ACCENT;
    }
  } else {
    // "ranger": nimble asymmetric hooded cloak + diagonal scarf + bow & quiver on back
    const swayX = x + foldFactor * (0.1 + poseHemSway * 1.15);
    const dCloak =
      sdCappedCone(Math.hypot(swayX * 0.94, z * 1.04), y + 0.14, 0.65, 0.41, 0.19) +
      folds * 0.9;

    // Asymmetric diagonal shoulder wrap / wind-swept scarf
    const dWrap = sdCapsule(
      x,
      y,
      z,
      0.14,
      0.46,
      0.16,
      -0.31 - poseHemSway * 0.9,
      0.2,
      -0.14,
      0.155
    );

    // Sleek scout hood leaning subtly forward
    const dHoodBase = sdSphere(x, y, z, 0.03, 0.65, 0.0, 0.23);
    const dHoodBack = sdCapsule(x, y, z, 0.01, 0.67, 0.0, -0.25, 0.59, 0.0, 0.09);
    const dHoodOuter = smin(dHoodBase, dHoodBack, 0.09);
    const dFaceCut = sdSphere(x, y, z, 0.21, 0.62, 0.0, 0.145);
    const dHood = smax(dHoodOuter, -dFaceCut, 0.025);
    const dFaceInner = sdSphere(x, y, z, 0.06, 0.62, 0.0, 0.125);

    // Diagonal quiver on back + curved recurve bow arch rising above shoulder
    const dQuiver = sdCapsule(x, y, z, -0.28, 0.04, -0.14, -0.15, 0.66, -0.18, 0.068);
    const dBowUpper = sdCapsule(x, y, z, -0.19, 0.38, -0.22, -0.37, 0.88, -0.22, 0.038);
    const dBowLower = sdCapsule(x, y, z, -0.19, 0.38, -0.22, -0.38, -0.18, -0.22, 0.038);
    const dClasp = sdSphere(x, y, z, 0.18, 0.44, 0.13, 0.072);

    const dCloth = smin(dCloak, dHood, 0.07);
    if (dCloth < dMin) {
      dMin = dCloth;
      mat = MAT_CLOAK;
    }
    if (dWrap < dMin) {
      dMin = dWrap;
      mat = MAT_MANTLE;
    }
    if (dFaceInner < dMin) {
      dMin = dFaceInner;
      mat = MAT_HOOD_SHADOW;
    }
    const dGear = Math.min(dQuiver, Math.min(dBowUpper, dBowLower));
    if (dGear < dMin) {
      dMin = dGear;
      mat = MAT_WOOD_LEATHER;
    }
    if (dClasp < dMin) {
      dMin = dClasp;
      mat = MAT_ACCENT;
    }
  }

  hitMaterial = mat;
  return dMin;
}

/** 3-tap directional ambient occlusion along surface normal. */
function computeAo(
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number
): number {
  let occ = 0;
  let weight = 0.55;
  for (let i = 1; i <= 3; i++) {
    const dist = i * 0.075;
    const d = sampleWandererSdf(
      px + nx * dist,
      py + ny * dist,
      pz + nz * dist
    );
    occ += Math.max(0, dist - d) * weight;
    weight *= 0.55;
  }
  return clamp01(1 - occ * 2.1);
}

/** Lazily bakes one 3D isometric ASCII frame onto an offscreen canvas. */
function bakeSpriteFrame(
  archetype: WandererArchetype,
  frameIndex: number,
  dpr: number
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(SPRITE_W * dpr);
  canvas.height = Math.ceil(SPRITE_H * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, SPRITE_W, SPRITE_H);

  const palette = ARCHETYPE_PALETTES[archetype];
  const [ar, ag, ab] = palette.accentRgb;
  const [sr, sg, sb] = palette.softRgb;
  const [cr, cg, cb] = palette.clothRgb;

  // Subtle atmospheric aura glow behind the cloak/lantern/orb (zero hard box edges)
  const auraX = SPRITE_W * palette.auraXRatio;
  const auraY = SPRITE_H * palette.auraYRatio;
  const auraR = SPRITE_W * 0.42;
  const grad = ctx.createRadialGradient(auraX, auraY, 1, auraX, auraY, auraR);
  grad.addColorStop(0, `rgba(${ar}, ${ag}, ${ab}, ${palette.auraAlpha.toFixed(3)})`);
  grad.addColorStop(0.5, `rgba(${ar}, ${ag}, ${ab}, ${(palette.auraAlpha * 0.35).toFixed(3)})`);
  grad.addColorStop(1, `rgba(${ar}, ${ag}, ${ab}, 0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, SPRITE_W, SPRITE_H);

  // Configure SDF pose for this archetype & animation frame
  configurePose(archetype, frameIndex);

  ctx.font = SPRITE_FONT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  // Orthographic world framing: compact figure comfortably fills sprite canvas
  const worldHalfW = 0.72;
  const worldHalfH = 1.02;
  const worldCenterY = 0.04;

  for (let row = 0; row < GRID_ROWS; row++) {
    const v = (1 - ((row + 0.5) / GRID_ROWS) * 2) * worldHalfH + worldCenterY;
    const pyCanvas = (row + 0.5) * CELL_H;

    for (let col = 0; col < GRID_COLS; col++) {
      const u = (((col + 0.5) / GRID_COLS) * 2 - 1) * worldHalfW;
      const pxCanvas = (col + 0.5) * CELL_W;

      const roX = CAM_POS_X + CAM_RIGHT_X * u + CAM_UP_X * v;
      const roY = CAM_POS_Y + CAM_RIGHT_Y * u + CAM_UP_Y * v;
      const roZ = CAM_POS_Z + CAM_RIGHT_Z * u + CAM_UP_Z * v;

      // Bounding sphere reject for speed
      const b = roX * CAM_FWD_X + roY * CAM_FWD_Y + roZ * CAM_FWD_Z;
      const c = roX * roX + roY * roY + roZ * roZ - BOUND_RADIUS_SQ;
      const disc = b * b - c;
      if (disc < 0) continue;

      const sqrtDisc = Math.sqrt(disc);
      let t = Math.max(0, -b - sqrtDisc);
      const tMax = -b + sqrtDisc;
      let hit = false;

      for (let step = 0; step < RAY_MAX_STEPS && t <= tMax; step++) {
        const sx = roX + CAM_FWD_X * t;
        const sy = roY + CAM_FWD_Y * t;
        const sz = roZ + CAM_FWD_Z * t;
        const d = sampleWandererSdf(sx, sy, sz);
        if (d < RAY_HIT_EPS) {
          hit = true;
          break;
        }
        t += Math.max(d * RAY_STEP_SCALE, RAY_HIT_EPS);
      }

      if (!hit) continue;

      const hx = roX + CAM_FWD_X * t;
      const hy = roY + CAM_FWD_Y * t;
      const hz = roZ + CAM_FWD_Z * t;
      const mat = hitMaterial;

      // Central-difference surface normal (re-sample after saving `mat`)
      const e = RAY_NORM_EPS;
      const nxRaw =
        sampleWandererSdf(hx + e, hy, hz) - sampleWandererSdf(hx - e, hy, hz);
      const nyRaw =
        sampleWandererSdf(hx, hy + e, hz) - sampleWandererSdf(hx, hy - e, hz);
      const nzRaw =
        sampleWandererSdf(hx, hy, hz + e) - sampleWandererSdf(hx, hy, hz - e);
      const nLen = Math.hypot(nxRaw, nyRaw, nzRaw) || 1;
      const nx = nxRaw / nLen;
      const ny = nyRaw / nLen;
      const nz = nzRaw / nLen;

      // View vector pointing from surface toward orthographic camera
      const vx = -CAM_FWD_X;
      const vy = -CAM_FWD_Y;
      const vz = -CAM_FWD_Z;

      const ndotlKey = Math.max(0, nx * KEY_X + ny * KEY_Y + nz * KEY_Z);
      const ndotlRim = Math.max(0, nx * RIM_X + ny * RIM_Y + nz * RIM_Z);
      const ndotv = Math.max(0, nx * vx + ny * vy + nz * vz);
      const fresnel = Math.pow(1 - ndotv, 2.15);
      const ao = computeAo(hx, hy, hz, nx, ny, nz);

      // Compute luminance & palette mix by material
      let lum: number;
      let r: number;
      let g: number;
      let bCol: number;
      let alpha: number;

      if (mat === MAT_HOOD_SHADOW) {
        // Deep shadowed face cavity beneath the cowl
        lum = 0.1 + ndotlKey * 0.14;
        r = cr;
        g = cg;
        bCol = cb;
        alpha = 0.24;
      } else if (mat === MAT_ACCENT) {
        // Luminous lantern, sword fuller, arcane orb, or ranger clasp
        lum = clamp01(0.72 + ndotlKey * 0.28 + fresnel * 0.15);
        r = ar;
        g = ag;
        bCol = ab;
        alpha = 0.96;
      } else {
        const rimBoost = fresnel * (0.45 + ndotlRim * 0.9);
        const mantleBoost = mat === MAT_MANTLE ? 0.14 : 0;
        const leatherDim = mat === MAT_WOOD_LEATHER ? -0.12 : 0;

        lum = clamp01(
          (0.16 + ndotlKey * 0.62 + mantleBoost + leatherDim) * (0.42 + ao * 0.58) +
            rimBoost * 0.55
        );

        // Crisp rim-light tint in archetype accent color; key-lit folds in warm bone cream
        const rimMix = clamp01(rimBoost * 1.15);
        if (rimMix > 0.52) {
          r = ar;
          g = ag;
          bCol = ab;
          alpha = clamp(0.62 + lum * 0.36, 0.55, 0.96);
        } else if (rimMix > 0.24 || mat === MAT_MANTLE) {
          r = sr;
          g = sg;
          bCol = sb;
          alpha = clamp(0.36 + lum * 0.54, 0.34, 0.9);
        } else {
          r = cr;
          g = cg;
          bCol = cb;
          alpha = clamp(0.24 + lum * 0.56, 0.22, 0.82);
        }
      }

      const rampIdx = clamp(Math.round(lum * RAMP_LAST), 1, RAMP_LAST);
      const glyph = RAMP[rampIdx] ?? "·";
      ctx.fillStyle = `rgba(${r}, ${g}, ${bCol}, ${alpha.toFixed(3)})`;
      ctx.fillText(glyph, pxCanvas, pyCanvas);
    }
  }

  return canvas;
}

class ArchetypeSpriteCache {
  private readonly cache = new Map<string, HTMLCanvasElement[]>();
  private activeDprKey = "";

  getFrame(
    archetype: WandererArchetype,
    frameIndex: number,
    dpr: number
  ): HTMLCanvasElement | null {
    if (
      typeof document === "undefined" ||
      typeof document.createElement !== "function"
    ) {
      return null;
    }
    const quantizedDpr = clamp(Math.round(dpr * 2) / 2, 1, MAX_DPR);
    const dprKey = quantizedDpr.toFixed(1);
    if (this.activeDprKey !== dprKey) {
      this.cache.clear();
      this.activeDprKey = dprKey;
    }

    const key = `${archetype}@${dprKey}`;
    let frames = this.cache.get(key);
    if (!frames) {
      frames = new Array<HTMLCanvasElement>(TOTAL_SPRITE_FRAMES);
      for (let i = 0; i < TOTAL_SPRITE_FRAMES; i++) {
        frames[i] = bakeSpriteFrame(archetype, i, quantizedDpr);
      }
      this.cache.set(key, frames);
    }

    const safeIdx =
      ((Math.floor(frameIndex) % TOTAL_SPRITE_FRAMES) + TOTAL_SPRITE_FRAMES) %
      TOTAL_SPRITE_FRAMES;
    return frames[safeIdx] ?? null;
  }

  clear(): void {
    this.cache.clear();
  }
}

// ---------------------------------------------------------------------------
// Canvas Stage Renderer & DOM Lifecycle Mount
// ---------------------------------------------------------------------------

interface ActivePointerPress {
  pointerId: number;
  wandererId: string | null;
  startX: number;
  startY: number;
  grabOffsetX: number;
  isDragging: boolean;
  movedTooMuch: boolean;
}

type RootCursorOverride = "grab" | "grabbing" | null;

export function mountAsciiWanderers(
  options: AsciiWanderersOptions
): AsciiWanderersHandle {
  const { canvas, container, getSafeRightInset } = options;
  let selfLabel = options.selfLabel;
  let enabled = options.initialEnabled ?? true;
  let destroyed = false;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return {
      syncPeers: () => {},
      setSelfLabel: (label: string) => {
        selfLabel = label;
      },
      setEnabled: (nextEnabled: boolean) => {
        enabled = Boolean(nextEnabled);
      },
      destroy: () => {
        destroyed = true;
      },
    };
  }
  const renderCtx: CanvasRenderingContext2D = ctx;

  const reducedMotionQuery =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  const sim = createWandererSimulation({
    reducedMotion: reducedMotionQuery?.matches ?? false,
  });

  const sprites = new ArchetypeSpriteCache();

  let stageWidth = 0;
  let stageHeight = 0;
  let currentDpr = 1;
  let hasSyncedInLayout = false;
  let peersDirty = false;
  let rafId: number | null = null;
  let lastFrameMs: number | null = null;
  let latestPeers: readonly PeerPresence[] = [];

  let hoveredId: string | null = null;
  let activePress: ActivePointerPress | null = null;
  let pointerListenersAttached = false;
  let activeCursor: RootCursorOverride = null;
  let savedRootCursor: string | null = null;

  function setRootCursor(next: RootCursorOverride): void {
    if (activeCursor === next) return;
    if (typeof document === "undefined" || !document.documentElement) {
      activeCursor = next;
      return;
    }
    const rootStyle = document.documentElement.style;
    if (next === null) {
      if (activeCursor !== null) {
        rootStyle.cursor = savedRootCursor ?? "";
        savedRootCursor = null;
      }
    } else {
      if (activeCursor === null) {
        savedRootCursor = rootStyle.cursor;
      }
      rootStyle.cursor = next;
    }
    activeCursor = next;
  }

  function clearCanvas(): void {
    renderCtx.setTransform(1, 0, 0, 1, 0, 0);
    renderCtx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function cancelActiveInteraction(): void {
    if (activePress?.isDragging && activePress.wandererId) {
      const entity = sim.wanderers.find(
        (w) => w.id === activePress?.wandererId
      );
      if (entity) {
        entity.isDragging = false;
        entity.liftY = 0;
      }
    }
    activePress = null;
    hoveredId = null;
    setRootCursor(null);
  }

  function getSpriteScale(): number {
    return stageWidth > 0 && stageWidth < 640 ? 0.78 : 1.0;
  }

  function getBounds(): StageBounds {
    const rawInset = getSafeRightInset?.();
    const safeRight =
      rawInset !== undefined && Number.isFinite(rawInset)
        ? Math.max(0, rawInset)
        : DEFAULT_SAFE_RIGHT;
    return {
      width: stageWidth,
      safeLeft: stageWidth < 640 ? 22 : DEFAULT_SAFE_LEFT,
      safeRight,
    };
  }

  function getCanvasLocalPoint(
    clientX: number,
    clientY: number
  ): { x: number; y: number; width: number; height: number } | null {
    if (typeof canvas.getBoundingClientRect !== "function") return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
      width: rect.width,
      height: rect.height,
    };
  }

  function resize(): void {
    if (destroyed || !enabled) return;
    const rect = container.getBoundingClientRect();
    const rawW = Math.round(rect.width || canvas.clientWidth || 0);
    const rawH = Math.round(rect.height || canvas.clientHeight || 0);
    if (rawW <= 0 || rawH <= 0) return;

    const nextDpr = clamp(
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
      1,
      MAX_DPR
    );

    if (
      rawW === stageWidth &&
      rawH === stageHeight &&
      nextDpr === currentDpr
    ) {
      return;
    }

    stageWidth = rawW;
    stageHeight = rawH;
    currentDpr = nextDpr;

    canvas.width = Math.max(1, Math.round(stageWidth * currentDpr));
    canvas.height = Math.max(1, Math.round(stageHeight * currentDpr));
    renderCtx.setTransform(currentDpr, 0, 0, currentDpr, 0, 0);

    // If peers arrived before layout or while disabled, sync them cleanly now
    if (
      stageWidth > 0 &&
      (peersDirty || (!hasSyncedInLayout && latestPeers.length > 0))
    ) {
      hasSyncedInLayout = true;
      peersDirty = false;
      syncSimulationPeers(sim, latestPeers, getBounds(), Date.now());
      syncLoop();
    } else {
      // Clamp existing wanderers inside updated bounds immediately
      stepSimulation(sim, 0, getBounds());
    }
    renderFrame();
  }

  function renderFrame(): void {
    if (destroyed || !enabled || stageWidth <= 0 || stageHeight <= 0) return;

    renderCtx.setTransform(currentDpr, 0, 0, currentDpr, 0, 0);
    renderCtx.clearRect(0, 0, stageWidth, stageHeight);

    const isCompact = stageWidth < 640;
    const spriteScale = isCompact ? 0.78 : 1.0;
    const drawW = SPRITE_W * spriteScale;
    const drawH = SPRITE_H * spriteScale;
    const groundY = stageHeight - (isCompact ? 6 : 8);

    // Subtle fading emerald ground waypoint ring/dots (`· ∘ ·`) when beckoning `isSelf`
    if (!sim.reducedMotion && sim.waypoint) {
      const progress = clamp01(sim.waypoint.age / sim.waypoint.maxAge);
      const fadeIn = smoothstep(0, 0.14, progress);
      const fadeOut = 1 - smoothstep(0.35, 1, progress);
      const wpAlpha = fadeIn * fadeOut * 0.85;
      if (wpAlpha > 0.01) {
        const wpX = Math.round(sim.waypoint.x);
        renderCtx.save();
        if (typeof renderCtx.ellipse === "function") {
          renderCtx.beginPath();
          renderCtx.ellipse(
            wpX,
            groundY + 1,
            (6 + progress * 10) * spriteScale,
            (2 + progress * 3.2) * spriteScale,
            0,
            0,
            Math.PI * 2
          );
          renderCtx.strokeStyle = `rgba(74, 222, 128, ${(wpAlpha * 0.42).toFixed(3)})`;
          renderCtx.lineWidth = 1;
          renderCtx.stroke();
        }
        renderCtx.font = SHADOW_FONT;
        renderCtx.textAlign = "center";
        renderCtx.textBaseline = "middle";
        renderCtx.fillStyle = `rgba(74, 222, 128, ${wpAlpha.toFixed(3)})`;
        renderCtx.fillText("· ∘ ·", wpX, groundY + 1);
        renderCtx.restore();
      }
    }

    if (sim.wanderers.length === 0) return;

    // Draw non-self wanderers first so `isSelf` always renders crisply on top
    const ordered = [...sim.wanderers].sort((a, b) => {
      if (a.isSelf !== b.isSelf) return a.isSelf ? 1 : -1;
      return a.x - b.x;
    });

    for (const entity of ordered) {
      const alpha = smoothstep(0, 1, entity.opacity);
      if (alpha <= 0.005) continue;

      const palette = ARCHETYPE_PALETTES[entity.archetype];
      const [ar, ag, ab] = palette.accentRgb;
      const drawX = Math.round(entity.x);
      const isHovered = hoveredId === entity.id;

      // Slight vertical rise while materializing / dissolving + hop & drag lift
      const transitionLift =
        entity.phase === "entering" || entity.phase === "leaving"
          ? (1 - alpha) * 4
          : 0;
      const interactionLift = entity.hopOffset + entity.liftY;
      const feetY = groundY - transitionLift - interactionLift;

      // 1. Subtle dotted ground-plane shadow beneath boots (`· · ·`)
      const shadowScale = clamp(1 - interactionLift * 0.04, 0.52, 1);
      renderCtx.save();
      renderCtx.font = SHADOW_FONT;
      renderCtx.textAlign = "center";
      renderCtx.textBaseline = "middle";
      renderCtx.fillStyle = entity.isSelf
        ? `rgba(74, 222, 128, ${(alpha * 0.42 * shadowScale).toFixed(3)})`
        : `rgba(238, 238, 226, ${(alpha * 0.24 * shadowScale).toFixed(3)})`;
      renderCtx.fillText("· · ·", drawX, groundY + 1);
      renderCtx.restore();

      // 2. Subtle emerald halo pulse behind `isSelf` + extra hover/drag rim glow
      if (entity.isSelf || isHovered || entity.isDragging) {
        const pulse = sim.reducedMotion
          ? 0.5
          : 0.5 + 0.5 * Math.sin(sim.timeSec * 2.2);
        const baseHalo = entity.isSelf ? 0.09 + pulse * 0.06 : 0;
        const hoverBoost = entity.isDragging ? 0.17 : isHovered ? 0.1 : 0;
        const haloAlpha = alpha * Math.min(0.32, baseHalo + hoverBoost);
        const haloY = feetY - drawH * 0.48;
        const haloR = drawW * (entity.isSelf ? 0.58 : 0.54);
        const [hr, hg, hb] = entity.isSelf ? [74, 222, 128] : [ar, ag, ab];
        const grad = renderCtx.createRadialGradient(
          drawX,
          haloY,
          2,
          drawX,
          haloY,
          haloR
        );
        grad.addColorStop(0, `rgba(${hr}, ${hg}, ${hb}, ${haloAlpha.toFixed(3)})`);
        grad.addColorStop(1, `rgba(${hr}, ${hg}, ${hb}, 0)`);
        renderCtx.fillStyle = grad;
        renderCtx.beginPath();
        renderCtx.arc(drawX, haloY, haloR, 0, Math.PI * 2);
        renderCtx.fill();
      }

      // 3. Blit pre-baked 3D isometric ASCII sprite (horizontally flipped when facing left)
      let frameIdx: number;
      if (sim.reducedMotion) {
        frameIdx = WALK_FRAME_COUNT; // Crisp static idle pose
      } else if (entity.phase === "walking" && !entity.isDragging) {
        frameIdx = Math.floor(entity.walkCycle) % WALK_FRAME_COUNT;
      } else {
        // Gentle 2-frame breathing idle (~0.7Hz)
        frameIdx =
          WALK_FRAME_COUNT +
          (Math.floor(entity.idleBreath * 0.85) % IDLE_FRAME_COUNT);
      }

      const sprite = sprites.getFrame(entity.archetype, frameIdx, currentDpr);
      if (sprite) {
        renderCtx.save();
        renderCtx.globalAlpha = alpha;
        renderCtx.translate(drawX, feetY + 4 * spriteScale);
        if (entity.facing === -1) {
          renderCtx.scale(-1, 1);
        }
        renderCtx.drawImage(sprite, -drawW * 0.5, -drawH, drawW, drawH);
        renderCtx.restore();
      }

      // 4. Floating medieval ASCII rune motes (`^`, `·`, `°`, `)`)
      if (!sim.reducedMotion && entity.particles.length > 0) {
        renderCtx.save();
        renderCtx.font = PARTICLE_FONT;
        renderCtx.textAlign = "center";
        renderCtx.textBaseline = "middle";
        for (const p of entity.particles) {
          const life = clamp01(p.age / p.maxAge);
          const fadeIn = smoothstep(0, 0.2, life);
          const fadeOut = 1 - smoothstep(0.58, 1, life);
          const pAlpha = alpha * fadeIn * fadeOut * 0.72;
          if (pAlpha <= 0.01) continue;

          renderCtx.fillStyle = p.accent
            ? `rgba(${ar}, ${ag}, ${ab}, ${pAlpha.toFixed(3)})`
            : `rgba(238, 238, 226, ${(pAlpha * 0.85).toFixed(3)})`;
          renderCtx.fillText(
            p.char,
            drawX + p.x * spriteScale,
            feetY + p.y * spriteScale
          );
        }
        renderCtx.restore();
      }

      // 5. Crisp pixel-font floating `YOU` / `TÚ` indicator + 3px emerald pixel caret above `isSelf`
      if (entity.isSelf && selfLabel.trim().length > 0) {
        const floatY = sim.reducedMotion
          ? 0
          : Math.sin(sim.timeSec * 2.6) * 1.4;
        const caretY = Math.max(
          14,
          Math.round(feetY - drawH + 5 * spriteScale + floatY)
        );
        const labelY = Math.max(7, caretY - 8);

        renderCtx.save();
        renderCtx.globalAlpha = alpha;
        renderCtx.font = SELF_LABEL_FONT;
        renderCtx.textAlign = "center";
        renderCtx.textBaseline = "middle";

        // Subtle dark halo behind pixel text for effortless legibility over page content
        renderCtx.lineWidth = 2.5;
        renderCtx.lineJoin = "round";
        renderCtx.strokeStyle = "rgba(17, 17, 17, 0.9)";
        renderCtx.strokeText(selfLabel, drawX, labelY);

        renderCtx.fillStyle = "#4ade80";
        renderCtx.fillText(selfLabel, drawX, labelY);

        // Crisp 3-pixel-wide downward pixel caret (3×1 top + 1×1 tip)
        renderCtx.fillStyle = "rgba(17, 17, 17, 0.88)";
        renderCtx.fillRect(drawX - 2, caretY - 1, 5, 3);
        renderCtx.fillStyle = "#4ade80";
        renderCtx.fillRect(drawX - 1, caretY, 3, 1);
        renderCtx.fillRect(drawX, caretY + 1, 1, 1);
        renderCtx.restore();
      }
    }
  }

  function shouldAnimate(): boolean {
    if (destroyed || !enabled) return false;
    if (sim.reducedMotion) return false;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return false;
    }
    return sim.wanderers.length > 0 || sim.waypoint !== null;
  }

  function stopLoop(): void {
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
    }
    lastFrameMs = null;
  }

  function tick(nowMs: number): void {
    rafId = null;
    if (!shouldAnimate()) return;

    const dtSec =
      lastFrameMs === null ? 1 / 60 : clamp((nowMs - lastFrameMs) / 1000, 0, MAX_DT_SEC);
    lastFrameMs = nowMs;

    stepSimulation(sim, dtSec, getBounds(), nowMs);
    renderFrame();

    if (shouldAnimate() && typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(tick);
    }
  }

  function syncLoop(): void {
    if (shouldAnimate()) {
      if (rafId === null && typeof requestAnimationFrame === "function") {
        lastFrameMs = null;
        rafId = requestAnimationFrame(tick);
      }
    } else {
      stopLoop();
    }
  }

  function onPointerDown(event: PointerEvent): void {
    if (destroyed || !enabled) return;
    if (event.button !== 0) return;
    if (isInteractiveTarget(event.target)) return;

    const pt = getCanvasLocalPoint(event.clientX, event.clientY);
    if (!pt || pt.x < 0 || pt.x > pt.width || pt.y < 0 || pt.y > pt.height) {
      return;
    }

    const hit = hitTestWanderer(
      sim,
      pt.x,
      pt.y,
      stageHeight || pt.height,
      getSpriteScale()
    );

    if (hit) {
      activePress = {
        pointerId: event.pointerId,
        wandererId: hit.id,
        startX: pt.x,
        startY: pt.y,
        grabOffsetX: hit.x - pt.x,
        isDragging: false,
        movedTooMuch: false,
      };
      if (event.pointerType !== "touch") {
        hoveredId = hit.id;
        setRootCursor("grab");
      }
      return;
    }

    // Empty promenade space: potential beckon click
    activePress = {
      pointerId: event.pointerId,
      wandererId: null,
      startX: pt.x,
      startY: pt.y,
      grabOffsetX: 0,
      isDragging: false,
      movedTooMuch: false,
    };
  }

  function onPointerMove(event: PointerEvent): void {
    if (destroyed || !enabled) return;

    const pt = getCanvasLocalPoint(event.clientX, event.clientY);

    if (activePress && event.pointerId === activePress.pointerId) {
      if (!pt) return;
      const dx = pt.x - activePress.startX;
      const dy = pt.y - activePress.startY;

      if (activePress.wandererId !== null) {
        if (!activePress.isDragging && Math.abs(dx) >= DRAG_THRESHOLD_PX) {
          activePress.isDragging = true;
          hoveredId = activePress.wandererId;
          setRootCursor("grabbing");
        }
        if (activePress.isDragging) {
          dragWandererTo(
            sim,
            activePress.wandererId,
            pt.x + activePress.grabOffsetX,
            getBounds(),
            Date.now()
          );
          if (sim.reducedMotion) {
            renderFrame();
          } else {
            syncLoop();
          }
        }
      } else if (Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
        activePress.movedTooMuch = true;
      }
      return;
    }

    // Passive hover tracking (ignore touch pointers & interactive UI elements)
    if (event.pointerType === "touch") return;

    if (isInteractiveTarget(event.target) || !pt || pt.x < 0 || pt.x > pt.width || pt.y < 0 || pt.y > pt.height) {
      if (hoveredId !== null || activeCursor !== null) {
        hoveredId = null;
        setRootCursor(null);
        if (sim.reducedMotion) renderFrame();
      }
      return;
    }

    const hit = hitTestWanderer(
      sim,
      pt.x,
      pt.y,
      stageHeight || pt.height,
      getSpriteScale()
    );
    const nextHoverId = hit ? hit.id : null;
    if (hoveredId !== nextHoverId) {
      hoveredId = nextHoverId;
      if (sim.reducedMotion) renderFrame();
    }
    setRootCursor(nextHoverId ? "grab" : null);
  }

  function onPointerUp(event: PointerEvent): void {
    if (destroyed || !enabled) return;
    if (!activePress || event.pointerId !== activePress.pointerId) return;

    const press = activePress;
    activePress = null;

    const pt = getCanvasLocalPoint(event.clientX, event.clientY);
    const bounds = getBounds();
    const now = Date.now();

    if (press.wandererId !== null) {
      if (press.isDragging) {
        releaseDraggedWanderer(sim, press.wandererId, bounds);
      } else {
        const moved = pt
          ? Math.hypot(pt.x - press.startX, pt.y - press.startY)
          : 0;
        if (moved < DRAG_THRESHOLD_PX) {
          if (triggerWandererHop(sim, press.wandererId, now)) {
            nudgeWandererStroll(sim, press.wandererId, bounds);
          }
        }
      }

      if (event.pointerType === "touch") {
        hoveredId = null;
        setRootCursor(null);
      } else if (pt && !isInteractiveTarget(event.target) && pt.x >= 0 && pt.x <= pt.width && pt.y >= 0 && pt.y <= pt.height) {
        const stillHit = hitTestWanderer(
          sim,
          pt.x,
          pt.y,
          stageHeight || pt.height,
          getSpriteScale()
        );
        hoveredId = stillHit ? stillHit.id : null;
        setRootCursor(hoveredId ? "grab" : null);
      } else {
        hoveredId = null;
        setRootCursor(null);
      }

      renderFrame();
      syncLoop();
      return;
    }

    // Empty promenade click -> beckon `isSelf`
    if (
      !press.movedTooMuch &&
      pt &&
      !isInteractiveTarget(event.target) &&
      pt.x >= 0 &&
      pt.x <= pt.width &&
      pt.y >= 0 &&
      pt.y <= pt.height
    ) {
      const hitAtRelease = hitTestWanderer(
        sim,
        pt.x,
        pt.y,
        stageHeight || pt.height,
        getSpriteScale()
      );
      if (!hitAtRelease && beckonSelfTo(sim, pt.x, bounds, now)) {
        renderFrame();
        syncLoop();
      }
    }
  }

  function onPointerCancel(event: PointerEvent): void {
    if (!activePress || event.pointerId !== activePress.pointerId) return;
    const press = activePress;
    activePress = null;

    if (press.isDragging && press.wandererId !== null) {
      releaseDraggedWanderer(sim, press.wandererId, getBounds());
    }
    hoveredId = null;
    setRootCursor(null);
    if (enabled && !destroyed) {
      renderFrame();
      syncLoop();
    }
  }

  function onWindowBlur(): void {
    if (!activePress && hoveredId === null && activeCursor === null) return;
    const wasDraggingId = activePress?.isDragging ? activePress.wandererId : null;
    activePress = null;
    if (wasDraggingId) {
      releaseDraggedWanderer(sim, wasDraggingId, getBounds());
    }
    hoveredId = null;
    setRootCursor(null);
    if (enabled && !destroyed) {
      renderFrame();
      syncLoop();
    }
  }

  function attachPointerListeners(): void {
    if (pointerListenersAttached || destroyed || typeof window === "undefined") {
      return;
    }
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", onPointerCancel, { passive: true });
    window.addEventListener("blur", onWindowBlur);
    pointerListenersAttached = true;
  }

  function detachPointerListeners(): void {
    if (!pointerListenersAttached || typeof window === "undefined") return;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("blur", onWindowBlur);
    pointerListenersAttached = false;
  }

  function onVisibilityChange(): void {
    if (destroyed || !enabled) return;
    if (document.visibilityState === "hidden") {
      stopLoop();
      cancelActiveInteraction();
    } else {
      renderFrame();
      syncLoop();
    }
  }

  function onReducedMotionChange(event: MediaQueryListEvent): void {
    if (destroyed) return;
    sim.reducedMotion = event.matches;
    if (!enabled) return;
    if (sim.reducedMotion) {
      stopLoop();
      syncSimulationPeers(sim, latestPeers, getBounds());
      stepSimulation(sim, 0, getBounds());
      renderFrame();
    } else {
      syncLoop();
    }
  }

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(container);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", resize, { passive: true });
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  if (reducedMotionQuery && typeof reducedMotionQuery.addEventListener === "function") {
    reducedMotionQuery.addEventListener("change", onReducedMotionChange);
  }

  // Initial synchronous layout & pointer setup (only when enabled)
  if (enabled) {
    attachPointerListeners();
    resize();
  } else {
    clearCanvas();
  }

  return {
    syncPeers(peers: readonly PeerPresence[]): void {
      if (destroyed) return;
      latestPeers = peers;
      if (!enabled) {
        peersDirty = true;
        return;
      }
      if (stageWidth <= 0) {
        resize();
      }
      if (stageWidth <= 0) {
        peersDirty = true;
        return;
      }
      hasSyncedInLayout = true;
      peersDirty = false;
      syncSimulationPeers(sim, peers, getBounds(), Date.now());
      renderFrame();
      syncLoop();
    },

    setSelfLabel(label: string): void {
      if (destroyed || selfLabel === label) return;
      selfLabel = label;
      if (enabled) {
        renderFrame();
      }
    },

    setEnabled(nextEnabled: boolean): void {
      if (destroyed) return;
      const target = Boolean(nextEnabled);
      if (enabled === target) {
        if (!target) {
          stopLoop();
          cancelActiveInteraction();
          detachPointerListeners();
          clearCanvas();
        }
        return;
      }

      enabled = target;
      if (!enabled) {
        stopLoop();
        cancelActiveInteraction();
        detachPointerListeners();
        sim.waypoint = null;
        clearCanvas();
        return;
      }

      attachPointerListeners();
      resize();
      if (
        stageWidth > 0 &&
        (peersDirty || (!hasSyncedInLayout && latestPeers.length > 0))
      ) {
        hasSyncedInLayout = true;
        peersDirty = false;
        syncSimulationPeers(sim, latestPeers, getBounds(), Date.now());
      } else if (stageWidth > 0) {
        stepSimulation(sim, 0, getBounds());
      }
      renderFrame();
      syncLoop();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      stopLoop();
      cancelActiveInteraction();
      detachPointerListeners();
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      } else if (typeof window !== "undefined") {
        window.removeEventListener("resize", resize);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (
        reducedMotionQuery &&
        typeof reducedMotionQuery.removeEventListener === "function"
      ) {
        reducedMotionQuery.removeEventListener("change", onReducedMotionChange);
      }
      sprites.clear();
      clearCanvas();
    },
  };
}
