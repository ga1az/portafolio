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

import {
  BAYER_2X2,
  HOVER_BLEND_RATE,
  MAX_DPR,
  MICRO_CELL_SIZE,
  RIPPLE_DURATION_SEC,
  clamp,
  clamp01,
  computeBevel,
  createBayerScratchBuffers,
  ensureBayerScratchBuffers,
  registerBayerAnimation,
  renderBayerFrame,
  unregisterBayerAnimation,
  type BayerMask,
  type BayerPalette,
} from "./bayer-dot-matrix";

export { BAYER_2X2, MICRO_CELL_SIZE };

export type SocialIconKind = "x" | "github" | "linkedin";

export type BayerSocialMask = BayerMask;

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

const DEFAULT_SUPERSAMPLE = 5;

const BRAND_PALETTE: Record<SocialIconKind, BayerPalette> = {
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

  if (safeCols === 0 || safeRows === 0) {
    return { cols: safeCols, rows: safeRows, coverage, bevel: new Float32Array(0) };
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

  const bevel = computeBevel(coverage, safeCols, safeRows);
  return { cols: safeCols, rows: safeRows, coverage, bevel };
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
  const scratch = createBayerScratchBuffers();

  const reducedMotionQuery = window.matchMedia(
    "(prefers-reduced-motion: reduce)"
  );

  let destroyed = false;
  let prefersReducedMotion = reducedMotionQuery.matches;
  let isVisible = false;
  let isDocumentVisible = !document.hidden;
  let isRegistered = false;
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
    ensureBayerScratchBuffers(scratch, nextCols * nextRows);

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
    renderBayerFrame(
      context,
      {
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
      },
      scratch
    );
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
    if (isRegistered) {
      isRegistered = false;
      unregisterBayerAnimation(step);
    }
  }

  function step(_nowMs: number, dt: number) {
    if (!shouldAnimate()) {
      stopLoop();
      return;
    }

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
  }

  function syncLoop() {
    if (shouldAnimate()) {
      if (!isRegistered) {
        isRegistered = true;
        registerBayerAnimation(step);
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
