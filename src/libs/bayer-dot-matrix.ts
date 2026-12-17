/**
 * Shared 2D Bayer-dithered dot-matrix rendering primitives and single-loop rAF
 * scheduler used by both inline social badges (`bayer-social-icons.ts`) and
 * project/post icon tiles (`bayer-tiles.ts`).
 *
 * Visual DNA:
 * - `MICRO_CELL_SIZE = 1.75` CSS px grid
 * - DPR-snapped 2×2 Bayer dot-matrix squares + selective mini `+` specular accents
 * - Cohesive editorial warm cream (`#EEEEE2`) at rest with subtle 2.5D top-left
 *   bevel and gentle diagonal ambient shimmer
 * - Smooth brand-tint blend + diagonal hover ripple on hover/focus
 */

export const MICRO_CELL_SIZE = 1.75;
export const BAYER_2X2 = [0, 2, 3, 1] as const;
export const MAX_DPR = 2;

export type RGB = readonly [number, number, number];

export const REST_RGB: RGB = [238, 238, 226] as const; // #EEEEE2

export const HOVER_BLEND_RATE = 12.0; // 1/s smooth exponential hover color transition
export const RIPPLE_DURATION_SEC = 0.44;

// Dot & mini '+' cross dimensions scaled to MICRO_CELL_SIZE = 1.75px
// (matching ascii-sculpture.ts MICRO_CELL_SIZE = 2.3 * cellScale 0.76 ≈ 1.748px)
const DOT_DIM = 0.7;
const DOT_LOW = 0.82;
const DOT_MID = 0.98;
const DOT_BRIGHT = 1.18;
const CROSS_LEN = 1.46;
const CROSS_THICK = 0.58;

const HALF_DIM = DOT_DIM * 0.5;
const HALF_LOW = DOT_LOW * 0.5;
const HALF_MID = DOT_MID * 0.5;
const HALF_BRIGHT = DOT_BRIGHT * 0.5;
const HALF_CROSS_LEN = CROSS_LEN * 0.5;
const HALF_CROSS_THICK = CROSS_THICK * 0.5;

const BUCKET_COUNT = 5;

export type BayerMask = {
  cols: number;
  rows: number;
  /** Normalized area coverage [0..1] per cell (row-major `r * cols + c`). */
  coverage: Float32Array;
  /** Top-left directional 2.5D bevel highlight [-1..1] per cell. */
  bevel: Float32Array;
};

export type BayerPalette = {
  readonly tint: RGB;
  readonly specular: RGB;
  readonly rest?: RGB;
  readonly restSpecular?: RGB;
  readonly phaseOffset: number;
};

export type BayerScratchBuffers = {
  capacity: number;
  cellTier: Uint8Array;
  cellNext: Int32Array;
  bucketHead: Int32Array;
  cachedStyles: string[];
  cachedHoverMix: number;
  cachedPalette: BayerPalette | null;
};

export type BayerRenderState = {
  width: number;
  height: number;
  currentDpr: number;
  cols: number;
  rows: number;
  colX: Float32Array;
  rowY: Float32Array;
  mask: BayerMask;
  palette: BayerPalette;
  simTime: number;
  hoverMix: number;
  rippleAge: number;
  prefersReducedMotion: boolean;
};

export function clamp(value: number, min: number, max: number): number {
  return value <= min ? min : value >= max ? max : value;
}

export function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Parses a CSS hex color (`#RGB` or `#RRGGBB`) into an `[R, G, B]` tuple.
 * Falls back to `REST_RGB` (`#EEEEE2`) on any invalid input.
 */
export function parseHexRgb(hex: string): RGB {
  if (typeof hex !== "string") return REST_RGB;
  const trimmed = hex.trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (!match) return REST_RGB;

  const raw = match[1]!;
  if (raw.length === 3) {
    const r = parseInt(raw[0]! + raw[0]!, 16);
    const g = parseInt(raw[1]! + raw[1]!, 16);
    const b = parseInt(raw[2]! + raw[2]!, 16);
    return [r, g, b];
  }

  const n = parseInt(raw, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Blends an RGB tuple toward pure white `[255, 255, 255]` by `clamp01(amount)`.
 */
export function brightenRgb(rgb: RGB, amount: number): RGB {
  const t = clamp01(amount);
  return [
    Math.round(rgb[0] + (255 - rgb[0]) * t),
    Math.round(rgb[1] + (255 - rgb[1]) * t),
    Math.round(rgb[2] + (255 - rgb[2]) * t),
  ];
}

/**
 * Blends a brand tint 55% toward pure white for crisp `+` specular highlights
 * when an explicit specular color is not supplied.
 */
export function deriveSpecularRgb(tint: RGB): RGB {
  return brightenRgb(tint, 0.55);
}

/**
 * Computes a directional top-left key-light 2.5D bevel normal from a cell
 * coverage grid (row-major `r * cols + c`).
 */
export function computeBevel(
  coverage: Float32Array,
  cols: number,
  rows: number
): Float32Array {
  const safeCols = Math.max(0, Math.floor(cols));
  const safeRows = Math.max(0, Math.floor(rows));
  const total = safeCols * safeRows;
  const bevel = new Float32Array(total);
  if (safeCols === 0 || safeRows === 0) return bevel;

  const KEY_X = -0.7071;
  const KEY_Y = -0.7071;
  for (let r = 0; r < safeRows; r++) {
    const rowOff = r * safeCols;
    const rPrev = r > 0 ? r - 1 : r;
    const rNext = r + 1 < safeRows ? r + 1 : r;
    for (let c = 0; c < safeCols; c++) {
      const idx = rowOff + c;
      if ((coverage[idx] ?? 0) <= 0.05) continue;
      const cPrev = c > 0 ? c - 1 : c;
      const cNext = c + 1 < safeCols ? c + 1 : c;
      // Outward normal points from high interior coverage toward lower exterior coverage
      const gx = (coverage[rowOff + cPrev] ?? 0) - (coverage[rowOff + cNext] ?? 0);
      const gy =
        (coverage[rPrev * safeCols + c] ?? 0) -
        (coverage[rNext * safeCols + c] ?? 0);
      const rawBevel = clamp((gx * KEY_X + gy * KEY_Y) * 0.85, -1, 1);
      bevel[idx] = rawBevel === 0 ? 0 : rawBevel;
    }
  }

  return bevel;
}

export function formatRgba(
  r0: number,
  g0: number,
  b0: number,
  r1: number,
  g1: number,
  b1: number,
  mix: number,
  alpha: number
): string {
  const r = Math.round(r0 + (r1 - r0) * mix);
  const g = Math.round(g0 + (g1 - g0) * mix);
  const b = Math.round(b0 + (b1 - b0) * mix);
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha).toFixed(3)})`;
}

export function createBayerScratchBuffers(): BayerScratchBuffers {
  return {
    capacity: 0,
    cellTier: new Uint8Array(0),
    cellNext: new Int32Array(0),
    bucketHead: new Int32Array(BUCKET_COUNT),
    cachedStyles: new Array<string>(BUCKET_COUNT).fill(""),
    cachedHoverMix: -1,
    cachedPalette: null,
  };
}

export function ensureBayerScratchBuffers(
  buffers: BayerScratchBuffers,
  total: number
): void {
  if (total <= buffers.capacity) return;
  buffers.capacity = total;
  buffers.cellTier = new Uint8Array(total);
  buffers.cellNext = new Int32Array(total);
}

/**
 * Renders one 5-bucket DPR-snapped Bayer dot-matrix frame with ambient diagonal
 * shimmer, brand-tint hover mix, diagonal specular hover ripple, and mini `+`
 * ridge highlights.
 */
export function renderBayerFrame(
  context: CanvasRenderingContext2D,
  state: BayerRenderState,
  buffers: BayerScratchBuffers
): void {
  const {
    width,
    height,
    currentDpr,
    cols,
    rows,
    colX,
    rowY,
    mask,
    palette,
    simTime,
    hoverMix,
    rippleAge,
    prefersReducedMotion,
  } = state;

  if (width === 0 || height === 0 || cols === 0 || rows === 0) return;

  const total = cols * rows;
  ensureBayerScratchBuffers(buffers, total);

  const { cellTier, cellNext, bucketHead } = buffers;

  context.clearRect(0, 0, width, height);
  bucketHead.fill(-1);

  const invCols = 1 / Math.max(cols - 1, 1);
  const invRows = 1 / Math.max(rows - 1, 1);
  const hasMotion = !prefersReducedMotion;
  const rippleCenter =
    hasMotion && rippleAge >= 0 && rippleAge <= RIPPLE_DURATION_SEC
      ? -0.18 + (rippleAge / RIPPLE_DURATION_SEC) * 1.42
      : -99;

  const covArr = mask.coverage;
  const bevArr = mask.bevel;

  for (let r = 0; r < rows; r++) {
    const ny = r * invRows;
    const rowOff = r * cols;

    for (let c = 0; c < cols; c++) {
      const idx = rowOff + c;
      const cov = covArr[idx]!;
      if (cov < 0.14) continue;

      const nx = c * invCols;
      const bev = bevArr[idx]!;

      // Gentle diagonal ambient shimmer + optional hover wavefront boost
      const shimmer = hasMotion
        ? Math.sin(nx * 2.5 + ny * 2.0 - simTime * 1.55 + palette.phaseOffset) *
          0.065
        : 0;

      let rippleBoost = 0;
      if (rippleCenter > -10) {
        const diag = (nx + ny) * 0.5;
        const dist = Math.abs(diag - rippleCenter);
        if (dist < 0.22) {
          const w = 1 - dist / 0.22;
          rippleBoost = w * w * 0.26;
        }
      }

      const lum = clamp01(
        cov * 0.72 + 0.16 + bev * 0.22 + shimmer + rippleBoost
      );

      // Tier mapping (preserves 100% cell continuity inside core strokes while
      // Bayer-dithering anti-aliased perimeters and weaving interior dot sizes):
      //   1: dim outer fringe (25% Bayer duty cycle)
      //   2: soft edge (50% Bayer duty cycle)
      //   3: woven Bayer 2x2 core (100% cells, alternating DOT_LOW / DOT_MID)
      //   4: bright lit ridge (100% cells, DOT_BRIGHT)
      //   5: crisp mini '+' specular accent on top-left crests & ripple peaks
      let tier: number;
      let bucket: number;
      if (cov < 0.26) {
        tier = 1;
        bucket = 0;
      } else if (cov < 0.42) {
        tier = 2;
        bucket = 1;
      } else if (lum > 0.91 && (bev > 0.14 || rippleBoost > 0.1)) {
        tier = 5;
        bucket = 4;
      } else if (lum > 0.77) {
        tier = 4;
        bucket = 3;
      } else {
        tier = 3;
        bucket = 2;
      }

      cellTier[idx] = tier;
      cellNext[idx] = bucketHead[bucket]!;
      bucketHead[bucket] = idx;
    }
  }

  // Blend from rest RGB (defaulting to warm cream #EEEEE2 when omitted)
  // toward hover tint/specular as `hoverMix` transitions 0 -> 1.
  // Cache formatted RGBA strings on `buffers` to avoid per-frame allocations
  // during idle ambient shimmer when hoverMix and palette are unchanged.
  const mix = clamp01(hoverMix);
  const styles = buffers.cachedStyles;
  if (mix !== buffers.cachedHoverMix || palette !== buffers.cachedPalette) {
    const [tr, tg, tb] = palette.tint;
    const [sr, sg, sb] = palette.specular;
    const [rr, rg, rb] = palette.rest ?? REST_RGB;
    const [rsr, rsg, rsb] =
      palette.restSpecular ?? (palette.rest ? palette.specular : REST_RGB);
    styles[0] = formatRgba(rr, rg, rb, tr, tg, tb, mix, 0.36 + 0.12 * mix);
    styles[1] = formatRgba(rr, rg, rb, tr, tg, tb, mix, 0.56 + 0.14 * mix);
    styles[2] = formatRgba(rr, rg, rb, tr, tg, tb, mix, 0.79 + 0.13 * mix);
    styles[3] = formatRgba(rr, rg, rb, tr, tg, tb, mix, 0.87 + 0.11 * mix);
    styles[4] = formatRgba(rsr, rsg, rsb, sr, sg, sb, mix, 0.92 + 0.08 * mix);
    buffers.cachedHoverMix = mix;
    buffers.cachedPalette = palette;
  }

  const snapDpr = currentDpr >= 2 ? currentDpr : 0;
  const invSnapDpr = snapDpr > 0 ? 1 / snapDpr : 0;

  for (let b = 0; b < BUCKET_COUNT; b++) {
    let idx = bucketHead[b]!;
    if (idx === -1) continue;
    context.fillStyle = styles[b]!;

    while (idx !== -1) {
      const r = (idx / cols) | 0;
      const c = idx - r * cols;
      const tier = cellTier[idx]!;
      const bayer = BAYER_2X2[((r & 1) << 1) | (c & 1)]!;
      const x = colX[c]!;
      const y = rowY[r]!;

      if (tier === 1) {
        if (bayer === 0) {
          const rx =
            snapDpr > 0
              ? Math.round((x - HALF_DIM) * snapDpr) * invSnapDpr
              : x - HALF_DIM;
          const ry =
            snapDpr > 0
              ? Math.round((y - HALF_DIM) * snapDpr) * invSnapDpr
              : y - HALF_DIM;
          context.fillRect(rx, ry, DOT_DIM, DOT_DIM);
        }
      } else if (tier === 2) {
        if (bayer <= 1) {
          const rx =
            snapDpr > 0
              ? Math.round((x - HALF_LOW) * snapDpr) * invSnapDpr
              : x - HALF_LOW;
          const ry =
            snapDpr > 0
              ? Math.round((y - HALF_LOW) * snapDpr) * invSnapDpr
              : y - HALF_LOW;
          context.fillRect(rx, ry, DOT_LOW, DOT_LOW);
        }
      } else if (tier === 3) {
        const oddSlot = bayer > 1;
        const size = oddSlot ? DOT_LOW : DOT_MID;
        const half = oddSlot ? HALF_LOW : HALF_MID;
        const rx =
          snapDpr > 0
            ? Math.round((x - half) * snapDpr) * invSnapDpr
            : x - half;
        const ry =
          snapDpr > 0
            ? Math.round((y - half) * snapDpr) * invSnapDpr
            : y - half;
        context.fillRect(rx, ry, size, size);
      } else if (tier === 4) {
        const rx =
          snapDpr > 0
            ? Math.round((x - HALF_BRIGHT) * snapDpr) * invSnapDpr
            : x - HALF_BRIGHT;
        const ry =
          snapDpr > 0
            ? Math.round((y - HALF_BRIGHT) * snapDpr) * invSnapDpr
            : y - HALF_BRIGHT;
        context.fillRect(rx, ry, DOT_BRIGHT, DOT_BRIGHT);
      } else {
        const cx = snapDpr > 0 ? Math.round(x * snapDpr) * invSnapDpr : x;
        const cy = snapDpr > 0 ? Math.round(y * snapDpr) * invSnapDpr : y;
        context.fillRect(
          cx - HALF_CROSS_LEN,
          cy - HALF_CROSS_THICK,
          CROSS_LEN,
          CROSS_THICK
        );
        context.fillRect(
          cx - HALF_CROSS_THICK,
          cy - HALF_CROSS_LEN,
          CROSS_THICK,
          CROSS_LEN
        );
      }

      idx = cellNext[idx]!;
    }
  }
}

/**
 * Shared single-loop rAF scheduler so pages with many Bayer dot-matrix tiles
 * share a single `requestAnimationFrame` callback and stop completely when
 * 0 instances are animating.
 */
export type BayerAnimationStep = (nowMs: number, dtSec: number) => void;

const activeSteps = new Set<BayerAnimationStep>();
let sharedRafId: number | null = null;
let sharedLastFrameMs = 0;

function runSharedFrame(nowMs: number): void {
  sharedRafId = null;
  if (activeSteps.size === 0) {
    sharedLastFrameMs = 0;
    return;
  }

  const dtSec =
    sharedLastFrameMs === 0
      ? 0.016
      : Math.min(Math.max((nowMs - sharedLastFrameMs) / 1000, 0), 0.05);
  sharedLastFrameMs = nowMs;

  // Direct Set iteration safely handles deletions during the frame without
  // allocating a snapshot array every tick.
  for (const step of activeSteps) {
    step(nowMs, dtSec);
  }

  if (activeSteps.size > 0) {
    sharedRafId = requestAnimationFrame(runSharedFrame);
  } else {
    sharedLastFrameMs = 0;
  }
}

export function registerBayerAnimation(step: BayerAnimationStep): void {
  activeSteps.add(step);
  if (sharedRafId === null) {
    sharedLastFrameMs = 0;
    sharedRafId = requestAnimationFrame(runSharedFrame);
  }
}

export function unregisterBayerAnimation(step: BayerAnimationStep): void {
  activeSteps.delete(step);
  if (activeSteps.size === 0 && sharedRafId !== null) {
    cancelAnimationFrame(sharedRafId);
    sharedRafId = null;
    sharedLastFrameMs = 0;
  }
}

export function getActiveBayerAnimationCount(): number {
  return activeSteps.size;
}
