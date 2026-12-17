/**
 * Crisp 2D Bayer-dithered dot-matrix `<canvas>` micro-icons for inline social
 * links (X, GitHub Octocat, LinkedIn `in`).
 *
 * Matches the visual DNA of `ascii-sculpture.ts` (`renderMode: "micro"`):
 * - `MICRO_CELL_SIZE = 1.75` CSS px grid
 * - DPR-snapped 2×2 Bayer dot-matrix squares + selective mini `+` specular accents
 * - Cohesive editorial warm cream (`#EEEEE2`, ~0.78–0.92 peak opacity) at rest
 *   with a gentle diagonal ambient shimmer
 * - Smooth brand-tint blend + diagonal hover ripple on hover/focus, with full
 *   `prefers-reduced-motion` and Astro `ClientRouter` teardown discipline.
 */

export type SocialIconKind = "x" | "github" | "linkedin";

export type BayerSocialMask = {
  cols: number;
  rows: number;
  /** Normalized area coverage [0..1] per cell (row-major `r * cols + c`). */
  coverage: Float32Array;
  /** Top-left directional 2.5D bevel highlight [-1..1] per cell. */
  bevel: Float32Array;
};

export type BayerSocialIconOptions = {
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  icon: SocialIconKind;
};

export type BayerSocialIconHandle = {
  /** Sets hover/focus active state (triggers brand tint + diagonal ripple when motion is enabled). */
  setActive: (active: boolean) => void;
  /** Idempotently cancels rAF, ResizeObserver, IntersectionObserver, and listeners. */
  destroy: () => void;
};

export const MICRO_CELL_SIZE = 1.75;
export const BAYER_2X2 = [0, 2, 3, 1] as const;

const MAX_DPR = 2;
const DEFAULT_SUPERSAMPLE = 5;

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

const HOVER_BLEND_RATE = 12.0; // 1/s smooth exponential hover color transition
const RIPPLE_DURATION_SEC = 0.44;

type RGB = readonly [number, number, number];

const REST_RGB: RGB = [238, 238, 226]; // #EEEEE2

const BRAND_PALETTE: Record<
  SocialIconKind,
  {
    readonly tint: RGB;
    readonly specular: RGB;
    readonly phaseOffset: number;
  }
> = {
  x: {
    tint: [255, 255, 255], // #FFFFFF
    specular: [255, 255, 255],
    phaseOffset: 0,
  },
  github: {
    tint: [196, 181, 253], // #c4b5fd (soft lavender/violet)
    specular: [237, 233, 254], // #ede9fe
    phaseOffset: 2.1,
  },
  linkedin: {
    tint: [125, 211, 252], // #7dd3fc (sky blue)
    specular: [224, 242, 254], // #e0f2fe
    phaseOffset: 4.2,
  },
};

// Official X mark polygons in [0, 24] x [0, 24] (hollow TL->BR double bar + solid TR->BL bar)
const X_OUTER_BAR: readonly (readonly [number, number])[] = [
  [0.6, 1.2],
  [7.9, 1.2],
  [23.4, 22.8],
  [16.1, 22.8],
];
const X_INNER_SLOT: readonly (readonly [number, number])[] = [
  [3.55, 3.0],
  [6.55, 3.0],
  [20.45, 21.0],
  [17.45, 21.0],
];
const X_CROSS_BAR: readonly (readonly [number, number])[] = [
  [20.1, 1.2],
  [23.2, 1.2],
  [3.9, 22.8],
  [0.8, 22.8],
];

// Octocat pointed ears in [0, 24] x [0, 24]
const OCTO_LEFT_EAR: readonly (readonly [number, number])[] = [
  [6.0, 8.2],
  [5.4, 1.4],
  [10.8, 5.2],
];
const OCTO_RIGHT_EAR: readonly (readonly [number, number])[] = [
  [20.0, 8.2],
  [20.6, 1.4],
  [15.2, 5.2],
];

function clamp(value: number, min: number, max: number): number {
  return value <= min ? min : value >= max ? max : value;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function pointInPolygon(
  px: number,
  py: number,
  pts: readonly (readonly [number, number])[]
): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i]![0];
    const yi = pts[i]![1];
    const xj = pts[j]![0];
    const yj = pts[j]![1];
    if (
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): { dist: number; t: number } {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const t = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  const dx = pax - bax * t;
  const dy = pay - bay * t;
  return { dist: Math.sqrt(dx * dx + dy * dy), t };
}

/**
 * Evaluates exact 2D vector membership in normalized `[0, 24] x [0, 24]` icon space
 * for X, GitHub (Octocat silhouette), and LinkedIn (`in` monogram).
 */
export function sampleSocialIconVector(
  kind: SocialIconKind,
  x: number,
  y: number
): boolean {
  if (x < 0 || x > 24 || y < 0 || y > 24) return false;

  if (kind === "x") {
    const inDoubleBar =
      pointInPolygon(x, y, X_OUTER_BAR) && !pointInPolygon(x, y, X_INNER_SLOT);
    return inDoubleBar || pointInPolygon(x, y, X_CROSS_BAR);
  }

  if (kind === "github") {
    // Wide rounded Octocat head (squircle-blended cheeks)
    const hx = (x - 13.0) / 7.5;
    const hy = (y - 10.3) / 5.45;
    const r2 = hx * hx + hy * hy;
    const r4 = hx * hx * hx * hx + hy * hy * hy * hy;
    if (0.65 * r2 + 0.35 * Math.sqrt(r4) <= 1.0) return true;

    // Crisp pointed left & right cat ears
    if (
      pointInPolygon(x, y, OCTO_LEFT_EAR) ||
      pointInPolygon(x, y, OCTO_RIGHT_EAR)
    ) {
      return true;
    }

    // Neck pinch widening into shoulders with flat-bottomed torso
    if (y >= 15.2 && y <= 22.4) {
      const t = (y - 15.2) / (22.4 - 15.2);
      const halfW =
        2.65 + 1.15 * Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.5);
      if (Math.abs(x - 13.0) <= halfW) return true;
    }

    // S-curved Octocat tail curling out to the left with subtle tip taper
    const s1 = distToSegment(x, y, 10.2, 19.8, 6.0, 19.8);
    if (s1.dist <= 1.34) return true;
    const s2 = distToSegment(x, y, 6.0, 19.8, 3.6, 16.2);
    if (s2.dist <= 1.3 - 0.12 * s2.t) return true;
    const s3 = distToSegment(x, y, 3.6, 16.2, 1.6, 15.8);
    if (s3.dist <= 1.18 - 0.16 * s3.t) return true;

    return false;
  }

  // LinkedIn ("in" monogram)
  // 1. "i" circular dot
  const idx = x - 4.1;
  const idy = y - 4.3;
  if (idx * idx + idy * idy <= 2.2 * 2.2) return true;

  // 2. "i" vertical stem
  if (x >= 2.1 && x <= 6.1 && y >= 8.3 && y <= 21.8) return true;

  // 3. "n" left vertical stem
  if (x >= 9.0 && x <= 13.0 && y >= 8.3 && y <= 21.8) return true;

  // 4. "n" right vertical leg
  if (x >= 18.2 && x <= 22.2 && y >= 13.0 && y <= 21.8) return true;

  // 5. "n" top arch with open inner counter
  if (y <= 13.6 && x >= 11.2) {
    const ax = (x - 16.15) / 6.05;
    const ay = (y - 13.4) / 5.3;
    const ix = (x - 15.6) / 2.6;
    const iy = (y - 13.8) / 2.68;
    if (ax * ax + ay * ay <= 1.0 && ix * ix + iy * iy >= 1.0) return true;
  }

  return false;
}

/**
 * Supersamples the clean vector logo onto an offscreen cell-coverage & 2.5D bevel
 * mask of dimensions `cols x rows`, preserving square aspect ratio centered in the box.
 */
export function rasterizeSocialMask(
  kind: SocialIconKind,
  cols: number,
  rows: number,
  supersample = DEFAULT_SUPERSAMPLE
): BayerSocialMask {
  const safeCols = Math.max(0, Math.floor(cols));
  const safeRows = Math.max(0, Math.floor(rows));
  const total = safeCols * safeRows;
  const coverage = new Float32Array(total);
  const bevel = new Float32Array(total);

  if (safeCols === 0 || safeRows === 0) {
    return { cols: safeCols, rows: safeRows, coverage, bevel };
  }

  const ss = clamp(Math.round(supersample), 1, 8);
  const invSamples = 1 / (ss * ss);

  // Fit 24x24 vector frame cleanly inside cols x rows with a hairline 0.35-cell breathing margin
  const fitCells = Math.max(1, Math.min(safeCols, safeRows) - 0.7);
  const padX = (safeCols - fitCells) * 0.5;
  const padY = (safeRows - fitCells) * 0.5;
  const unitsPerCell = 24 / fitCells;

  for (let r = 0; r < safeRows; r++) {
    const rowOff = r * safeCols;
    for (let c = 0; c < safeCols; c++) {
      let hits = 0;
      for (let sy = 0; sy < ss; sy++) {
        const v = (r + (sy + 0.5) / ss - padY) * unitsPerCell;
        for (let sx = 0; sx < ss; sx++) {
          const u = (c + (sx + 0.5) / ss - padX) * unitsPerCell;
          if (sampleSocialIconVector(kind, u, v)) {
            hits++;
          }
        }
      }
      coverage[rowOff + c] = hits * invSamples;
    }
  }

  // Compute subtle top-left key-light 2.5D bevel normal from local coverage gradient
  const KEY_X = -0.7071;
  const KEY_Y = -0.7071;
  for (let r = 0; r < safeRows; r++) {
    const rowOff = r * safeCols;
    const rPrev = r > 0 ? r - 1 : r;
    const rNext = r + 1 < safeRows ? r + 1 : r;
    for (let c = 0; c < safeCols; c++) {
      const idx = rowOff + c;
      if (coverage[idx]! <= 0.05) continue;
      const cPrev = c > 0 ? c - 1 : c;
      const cNext = c + 1 < safeCols ? c + 1 : c;
      // Outward normal points from high interior coverage toward lower exterior coverage
      const gx = coverage[rowOff + cPrev]! - coverage[rowOff + cNext]!;
      const gy = coverage[rPrev * safeCols + c]! - coverage[rNext * safeCols + c]!;
      bevel[idx] = clamp((gx * KEY_X + gy * KEY_Y) * 0.85, -1, 1);
    }
  }

  return { cols: safeCols, rows: safeRows, coverage, bevel };
}

function formatRgba(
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

export function mountBayerSocialIcon({
  canvas,
  container,
  icon,
}: BayerSocialIconOptions): BayerSocialIconHandle {
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) {
    return {
      setActive: () => {},
      destroy: () => {},
    };
  }
  const context = ctx;
  const palette = BRAND_PALETTE[icon];

  const reducedMotionQuery = window.matchMedia(
    "(prefers-reduced-motion: reduce)"
  );

  let destroyed = false;
  let prefersReducedMotion = reducedMotionQuery.matches;
  let isVisible = false;
  let isDocumentVisible = !document.hidden;
  let rafId: number | null = null;
  let lastFrameMs = 0;
  let simTime = 0;

  let isActive = false;
  let hoverMix = 0;
  let rippleAge = -1; // >= 0 while a hover/focus ripple wave is sweeping across

  let width = 0;
  let height = 0;
  let currentDpr = 1;
  let cols = 0;
  let rows = 0;
  let colX = new Float32Array(0);
  let rowY = new Float32Array(0);
  let mask: BayerSocialMask = {
    cols: 0,
    rows: 0,
    coverage: new Float32Array(0),
    bevel: new Float32Array(0),
  };

  // 5 discrete brightness/style buckets per frame (max 5 fillStyle assignments, zero GC arrays)
  const BUCKET_COUNT = 5;
  let cellCapacity = 0;
  let cellTier = new Uint8Array(0);
  let cellNext = new Int32Array(0);
  const bucketHead = new Int32Array(BUCKET_COUNT);

  function ensureBuffers(total: number) {
    if (total <= cellCapacity) return;
    cellCapacity = total;
    cellTier = new Uint8Array(total);
    cellNext = new Int32Array(total);
  }

  function resize() {
    if (destroyed) return;
    const rect = canvas.getBoundingClientRect();
    const nextWidth = Math.max(0, Math.round(rect.width));
    const nextHeight = Math.max(0, Math.round(rect.height));

    if (nextWidth === 0 || nextHeight === 0) {
      width = 0;
      height = 0;
      syncLoop();
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const backingW = Math.max(1, Math.round(nextWidth * dpr));
    const backingH = Math.max(1, Math.round(nextHeight * dpr));

    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    width = nextWidth;
    height = nextHeight;
    currentDpr = dpr;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    const nextCols = Math.ceil(width / MICRO_CELL_SIZE);
    const nextRows = Math.ceil(height / MICRO_CELL_SIZE);
    ensureBuffers(nextCols * nextRows);

    if (nextCols !== cols || nextRows !== rows) {
      cols = nextCols;
      rows = nextRows;
      mask = rasterizeSocialMask(icon, cols, rows);
    }

    const startX = (width - cols * MICRO_CELL_SIZE) * 0.5 + MICRO_CELL_SIZE * 0.5;
    const startY = (height - rows * MICRO_CELL_SIZE) * 0.5 + MICRO_CELL_SIZE * 0.5;

    if (colX.length !== cols) colX = new Float32Array(cols);
    if (rowY.length !== rows) rowY = new Float32Array(rows);
    for (let c = 0; c < cols; c++) colX[c] = startX + c * MICRO_CELL_SIZE;
    for (let r = 0; r < rows; r++) rowY[r] = startY + r * MICRO_CELL_SIZE;

    renderFrame();
    syncLoop();
  }

  function renderFrame() {
    if (width === 0 || height === 0 || cols === 0 || rows === 0) return;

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
          ? Math.sin(
              nx * 2.5 + ny * 2.0 - simTime * 1.55 + palette.phaseOffset
            ) * 0.065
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

    // Editorial warm cream (#EEEEE2, ~0.78–0.92 peak opacity) at rest,
    // smoothly tinting toward brand color on hover/focus.
    const mix = clamp01(hoverMix);
    const [tr, tg, tb] = palette.tint;
    const [sr, sg, sb] = palette.specular;
    const styles = [
      formatRgba(238, 238, 226, tr, tg, tb, mix, 0.36 + 0.12 * mix),
      formatRgba(238, 238, 226, tr, tg, tb, mix, 0.56 + 0.14 * mix),
      formatRgba(238, 238, 226, tr, tg, tb, mix, 0.79 + 0.13 * mix),
      formatRgba(238, 238, 226, tr, tg, tb, mix, 0.87 + 0.11 * mix),
      formatRgba(REST_RGB[0], REST_RGB[1], REST_RGB[2], sr, sg, sb, mix, 0.92 + 0.08 * mix),
    ];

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

  function shouldAnimate(): boolean {
    return (
      !destroyed &&
      !prefersReducedMotion &&
      isVisible &&
      isDocumentVisible &&
      width > 0 &&
      height > 0
    );
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function tick(nowMs: number) {
    rafId = null;
    if (!shouldAnimate()) return;

    const dt =
      lastFrameMs === 0 ? 0.016 : Math.min((nowMs - lastFrameMs) / 1000, 0.05);
    lastFrameMs = nowMs;
    simTime += dt;

    const targetMix = isActive ? 1 : 0;
    const k = 1 - Math.exp(-dt * HOVER_BLEND_RATE);
    hoverMix += (targetMix - hoverMix) * k;
    if (Math.abs(targetMix - hoverMix) < 0.001) {
      hoverMix = targetMix;
    }

    if (rippleAge >= 0) {
      rippleAge += dt;
      if (rippleAge > RIPPLE_DURATION_SEC) {
        rippleAge = -1;
      }
    }

    renderFrame();
    rafId = requestAnimationFrame(tick);
  }

  function syncLoop() {
    if (shouldAnimate()) {
      if (rafId === null) {
        lastFrameMs = 0;
        rafId = requestAnimationFrame(tick);
      }
    } else {
      stopLoop();
    }
  }

  function onVisibilityChange() {
    isDocumentVisible = !document.hidden;
    syncLoop();
  }

  function onReducedMotionChange(event: MediaQueryListEvent) {
    prefersReducedMotion = event.matches;
    if (prefersReducedMotion) {
      stopLoop();
      hoverMix = isActive ? 1 : 0;
      rippleAge = -1;
      renderFrame();
    } else {
      syncLoop();
    }
  }

  function setActive(active: boolean) {
    if (destroyed || isActive === active) return;
    isActive = active;

    if (prefersReducedMotion) {
      hoverMix = active ? 1 : 0;
      rippleAge = -1;
      renderFrame();
      return;
    }

    if (active) {
      rippleAge = 0;
    }
    syncLoop();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopLoop();
    resizeObserver.disconnect();
    intersectionObserver.disconnect();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    reducedMotionQuery.removeEventListener("change", onReducedMotionChange);
  }

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);

  const intersectionObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      isVisible = entry.isIntersecting;
      syncLoop();
    },
    { rootMargin: "80px 0px" }
  );
  intersectionObserver.observe(container);

  document.addEventListener("visibilitychange", onVisibilityChange);
  reducedMotionQuery.addEventListener("change", onReducedMotionChange);

  resize();

  return {
    setActive,
    destroy,
  };
}
