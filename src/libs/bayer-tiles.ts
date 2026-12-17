/**
 * Shared 2D Bayer-dithered dot-matrix tile renderer for project & post icons.
 *
 * Renders SVG paths (`simple-icons`), custom inline marks (`braces`, `oracle`,
 * `tyrell`), raster images (`contrast`, `luminance`, `gradient`), and fallback
 * initials with the exact same visual DNA as `bayer-social-icons.ts`:
 * - `MICRO_CELL_SIZE = 1.75` CSS px grid
 * - Always-on brand color at rest with 2.5D top-left bevel & gentle diagonal
 *   shimmer
 * - Vivid brightened brand tint + specular `+` accents + diagonal hover ripple
 *   on hover/focus
 * - Shared single-loop rAF scheduler across all tiles on the page
 * - Full `prefers-reduced-motion` and Astro `ClientRouter` teardown discipline
 */

import {
  HOVER_BLEND_RATE,
  MAX_DPR,
  MICRO_CELL_SIZE,
  REST_RGB,
  RIPPLE_DURATION_SEC,
  brightenRgb,
  clamp,
  clamp01,
  computeBevel,
  createBayerScratchBuffers,
  deriveSpecularRgb,
  ensureBayerScratchBuffers,
  parseHexRgb,
  registerBayerAnimation,
  renderBayerFrame,
  smoothstep,
  unregisterBayerAnimation,
  type BayerMask,
  type BayerPalette,
} from "./bayer-dot-matrix";

export type TileMaskMode = "contrast" | "luminance" | "gradient";

export type BayerTileSpec =
  | { kind: "path"; path: string; tint: string; specular?: string }
  | { kind: "braces"; tint: string; specular?: string }
  | { kind: "oracle"; tint: string; specular?: string }
  | { kind: "tyrell"; tint: string; specular?: string }
  | {
      kind: "image";
      src: string;
      mode?: TileMaskMode;
      tint: string;
      specular?: string;
    }
  | { kind: "initials"; text: string; tint?: string; specular?: string };

export type BayerTileOptions = {
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  spec: BayerTileSpec;
  phaseOffset?: number;
};

export type BayerTileHandle = {
  setActive: (active: boolean) => void;
  destroy: () => void;
};

const OFFSCREEN_SCALE = 4;

const BRACES_PATH =
  "M8.5 3.5H7.8C6.2 3.5 5.5 4.3 5.5 5.9v3.2c0 1.5-.6 2.3-2 2.9 1.4.6 2 1.4 2 2.9v3.2c0 1.6.7 2.4 2.3 2.4h.7M15.5 3.5h.7c1.6 0 2.3.8 2.3 2.4v3.2c0 1.5.6 2.3 2 2.9-1.4.6-2 1.4-2 2.9v3.2c0 1.6-.7 2.4-2.3 2.4h-.7";

const TYRELL_LEFT: readonly (readonly [number, number])[] = [
  [8, 22],
  [32, 36],
  [32, 60],
  [8, 46],
];
const TYRELL_RIGHT: readonly (readonly [number, number])[] = [
  [32, 36],
  [56, 22],
  [56, 46],
  [32, 60],
];
const TYRELL_TOP_L: readonly (readonly [number, number])[] = [
  [32, 8],
  [32, 36],
  [8, 22],
];
const TYRELL_TOP_R: readonly (readonly [number, number])[] = [
  [32, 8],
  [56, 22],
  [32, 36],
];

function emptyMask(cols = 0, rows = 0): BayerMask {
  const safeCols = Math.max(0, Math.floor(cols));
  const safeRows = Math.max(0, Math.floor(rows));
  const total = safeCols * safeRows;
  return {
    cols: safeCols,
    rows: safeRows,
    coverage: new Float32Array(total),
    bevel: new Float32Array(total),
  };
}

function perceptualLuminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function insideRoundedSquare(u: number, v: number, rx = 0.22): boolean {
  const qx = Math.abs(u - 0.5) - (0.5 - rx);
  const qy = Math.abs(v - 0.5) - (0.5 - rx);
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  const insideDist = Math.min(Math.max(qx, qy), 0);
  return Math.sqrt(ox * ox + oy * oy) + insideDist - rx <= 0;
}

/**
 * Extracts a supersampled Bayer dot-matrix coverage + 2.5D bevel mask from raw
 * RGBA pixel data using the specified foreground extraction mode:
 * - `"contrast"`: separates colored, gray, or bright foreground marks from
 *   solid/noisy corner backgrounds using max-channel + RMS contrast and
 *   aspect-preserving tight foreground auto-crop (e.g. Vontrack, Superset, Striker).
 * - `"luminance"`: isolates neutral white/light marks via achromatic whiteness
 *   (`min(R, G, B)`) + aspect-preserving tight auto-crop so saturated colored
 *   glows (e.g. Elyx cyan bottom glow) drop cleanly to zero.
 * - `"gradient"`: masks to a rounded-square silhouette (`rx = 0.22`) without
 *   auto-cropping, ramping smoothly with perceptual luminance (e.g. Portfolio).
 */
export function extractImageMask(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  cols: number,
  rows: number,
  mode: TileMaskMode
): BayerMask {
  const safeCols = Math.max(0, Math.floor(cols));
  const safeRows = Math.max(0, Math.floor(rows));
  const safeW = Math.max(0, Math.floor(imgW));
  const safeH = Math.max(0, Math.floor(imgH));

  if (
    safeCols === 0 ||
    safeRows === 0 ||
    safeW === 0 ||
    safeH === 0 ||
    rgba.length < safeW * safeH * 4
  ) {
    return emptyMask(safeCols, safeRows);
  }

  const coverage = new Float32Array(safeCols * safeRows);

  // Tight hairline inset margin so rounded corners and strokes never clip
  const margin = Math.min(0.35, Math.min(safeCols, safeRows) * 0.04);
  const fitCells = Math.max(1, Math.min(safeCols, safeRows) - margin * 2);
  const padX = (safeCols - fitCells) * 0.5;
  const padY = (safeRows - fitCells) * 0.5;

  // Corner background estimate for "contrast" mode, with pre-masked squircle
  // plaque detection (rounded-square / macOS squircle PNGs whose outer corners
  // are transparent while their opaque interior plaque forms the true
  // background behind the glyph).
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgA = 0;
  let bgLum = 0;
  let isSquirclePlaque = false;
  let rimMargin = 0;
  if (mode === "contrast") {
    const cornerIndices = [
      0,
      safeW - 1,
      (safeH - 1) * safeW,
      (safeH - 1) * safeW + (safeW - 1),
    ];
    let outerR = 0;
    let outerG = 0;
    let outerB = 0;
    let outerAlpha = 0;
    for (let i = 0; i < 4; i++) {
      const off = cornerIndices[i]! * 4;
      outerR += rgba[off]!;
      outerG += rgba[off + 1]!;
      outerB += rgba[off + 2]!;
      outerAlpha += rgba[off + 3]! / 255;
    }
    outerR *= 0.25;
    outerG *= 0.25;
    outerB *= 0.25;
    outerAlpha *= 0.25;

    if (outerAlpha < 0.25) {
      const insetCoords: readonly (readonly [number, number])[] = [
        [0.125, 0.125],
        [0.875, 0.125],
        [0.125, 0.875],
        [0.875, 0.875],
        [0.5, 0.065],
        [0.5, 0.935],
        [0.065, 0.5],
        [0.935, 0.5],
      ];
      const opaqueProbes: Array<{
        r: number;
        g: number;
        b: number;
        a: number;
        lum: number;
      }> = [];
      for (let i = 0; i < insetCoords.length; i++) {
        const [u, v] = insetCoords[i]!;
        const px = Math.min(safeW - 1, Math.max(0, Math.floor(u * safeW)));
        const py = Math.min(safeH - 1, Math.max(0, Math.floor(v * safeH)));
        const off = (py * safeW + px) * 4;
        const pa = rgba[off + 3]! / 255;
        if (pa >= 0.85) {
          const pr = rgba[off]!;
          const pg = rgba[off + 1]!;
          const pb = rgba[off + 2]!;
          opaqueProbes.push({
            r: pr,
            g: pg,
            b: pb,
            a: pa,
            lum: perceptualLuminance(pr, pg, pb),
          });
        }
      }

      if (opaqueProbes.length >= 6) {
        isSquirclePlaque = true;
        rimMargin = Math.max(2, Math.ceil(Math.min(safeW, safeH) * 0.055));
        opaqueProbes.sort((a, b) => a.lum - b.lum);
        const halfCount = Math.max(1, Math.floor(opaqueProbes.length / 2));
        for (let i = 0; i < halfCount; i++) {
          const p = opaqueProbes[i]!;
          bgR += p.r;
          bgG += p.g;
          bgB += p.b;
          bgA += p.a;
        }
        bgR /= halfCount;
        bgG /= halfCount;
        bgB /= halfCount;
        bgA /= halfCount;
      } else {
        bgR = outerR;
        bgG = outerG;
        bgB = outerB;
        bgA = outerAlpha;
      }
    } else {
      bgR = outerR;
      bgG = outerG;
      bgB = outerB;
      bgA = outerAlpha;
    }

    bgLum = perceptualLuminance(bgR, bgG, bgB);
  }

  const sampleForegroundWeight = (
    px: number,
    py: number,
    pr: number,
    pg: number,
    pb: number,
    pa: number
  ): number => {
    if (pa <= 0.01) return 0;
    if (mode === "contrast") {
      if (isSquirclePlaque) {
        if (
          px < rimMargin ||
          px + rimMargin >= safeW ||
          py < rimMargin ||
          py + rimMargin >= safeH
        ) {
          return 0;
        }
        const rowOff = py * safeW;
        if (
          rgba[(rowOff + px - rimMargin) * 4 + 3]! < 240 ||
          rgba[(rowOff + px + rimMargin) * 4 + 3]! < 240 ||
          rgba[((py - rimMargin) * safeW + px) * 4 + 3]! < 240 ||
          rgba[((py + rimMargin) * safeW + px) * 4 + 3]! < 240
        ) {
          return 0;
        }
      }
      const dr = (pr - bgR) / 255;
      const dg = (pg - bgG) / 255;
      const db = (pb - bgB) / 255;
      const maxChannelDiff =
        Math.max(Math.abs(pr - bgR), Math.abs(pg - bgG), Math.abs(pb - bgB)) /
        255;
      const colorDist = Math.sqrt((dr * dr + dg * dg + db * db) / 3);
      const lum = perceptualLuminance(pr, pg, pb);
      const lumExcess = Math.max(0, lum - bgLum);
      const alphaDelta = Math.max(0, pa - bgA);
      const raw = Math.max(maxChannelDiff, colorDist, lumExcess, alphaDelta);
      return pa * smoothstep(0.1, 0.28, raw);
    }
    // "luminance": achromatic whiteness (min RGB channel) preserves white marks
    // while suppressing saturated colored glows (e.g. cyan bottom glow).
    const minChannel = Math.min(pr, pg, pb) / 255;
    return pa * smoothstep(0.45, 0.78, minChannel);
  };

  // Aspect-preserving tight foreground auto-crop for "contrast" and "luminance"
  // modes so icons with dark padding fill their dot-matrix box crisply.
  let cropX0 = 0;
  let cropY0 = 0;
  let cropW = safeW;
  let cropH = safeH;

  if (mode === "contrast" || mode === "luminance") {
    const maxDim = Math.max(safeW, safeH);
    const stride = maxDim <= 128 ? 1 : Math.floor(maxDim / 128);
    let minX = safeW;
    let minY = safeH;
    let maxX = -1;
    let maxY = -1;

    for (let py = 0; py < safeH; py += stride) {
      const pyOff = py * safeW;
      for (let px = 0; px < safeW; px += stride) {
        const off = (pyOff + px) * 4;
        const pa = rgba[off + 3]! / 255;
        if (pa <= 0.01) continue;
        const w = sampleForegroundWeight(
          px,
          py,
          rgba[off]!,
          rgba[off + 1]!,
          rgba[off + 2]!,
          pa
        );
        if (w >= 0.25) {
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      const boxEndX = Math.min(safeW, maxX + stride);
      const boxEndY = Math.min(safeH, maxY + stride);
      const bw = boxEndX - minX;
      const bh = boxEndY - minY;
      if (Math.max(bw, bh) >= 2) {
        const side = Math.max(bw, bh) * 1.08;
        const cx = (minX + boxEndX) * 0.5;
        const cy = (minY + boxEndY) * 0.5;
        cropX0 = cx - side * 0.5;
        cropY0 = cy - side * 0.5;
        cropW = side;
        cropH = side;
      }
    }
  }

  const ss = clamp(
    Math.ceil(Math.max(cropW / fitCells, cropH / fitCells)),
    4,
    8
  );
  const invSamples = 1 / (ss * ss);

  // Luminance range for "gradient" mode so ramps span [0.22..0.95] cleanly
  let minLum = 1;
  let maxLum = 0;
  let lumSpan = 0;
  if (mode === "gradient") {
    const stepX = Math.max(1, Math.floor(safeW / 32));
    const stepY = Math.max(1, Math.floor(safeH / 32));
    for (let py = 0; py < safeH; py += stepY) {
      for (let px = 0; px < safeW; px += stepX) {
        const off = (py * safeW + px) * 4;
        if (rgba[off + 3]! < 26) continue;
        const l = perceptualLuminance(rgba[off]!, rgba[off + 1]!, rgba[off + 2]!);
        if (l < minLum) minLum = l;
        if (l > maxLum) maxLum = l;
      }
    }
    lumSpan = maxLum - minLum;
  }

  for (let r = 0; r < safeRows; r++) {
    const rowOff = r * safeCols;
    for (let c = 0; c < safeCols; c++) {
      let accum = 0;

      for (let sy = 0; sy < ss; sy++) {
        const sv = (r + (sy + 0.5) / ss - padY) / fitCells;
        if (sv < 0 || sv >= 1) continue;
        const py = Math.floor(cropY0 + sv * cropH);
        if (py < 0 || py >= safeH) continue;
        const pyOff = py * safeW;

        for (let sx = 0; sx < ss; sx++) {
          const su = (c + (sx + 0.5) / ss - padX) / fitCells;
          if (su < 0 || su >= 1) continue;

          if (mode === "gradient" && !insideRoundedSquare(su, sv, 0.22)) {
            continue;
          }

          const px = Math.floor(cropX0 + su * cropW);
          if (px < 0 || px >= safeW) continue;
          const off = (pyOff + px) * 4;
          const pr = rgba[off]!;
          const pg = rgba[off + 1]!;
          const pb = rgba[off + 2]!;
          const pa = rgba[off + 3]! / 255;
          if (pa <= 0.01) continue;

          if (mode === "contrast" || mode === "luminance") {
            accum += sampleForegroundWeight(px, py, pr, pg, pb, pa);
          } else {
            const lum = perceptualLuminance(pr, pg, pb);
            const norm =
              lumSpan > 0.05
                ? clamp01((lum - minLum) / lumSpan)
                : clamp01(1 - su);
            accum += pa * (0.22 + 0.73 * norm);
          }
        }
      }

      coverage[rowOff + c] = clamp01(accum * invSamples);
    }
  }

  const bevel = computeBevel(coverage, safeCols, safeRows);
  return { cols: safeCols, rows: safeRows, coverage, bevel };
}

function extractAlphaCoverage(
  rgba: Uint8ClampedArray,
  offW: number,
  offH: number,
  cols: number,
  rows: number
): BayerMask {
  const coverage = new Float32Array(cols * rows);
  const scaleX = offW / cols;
  const scaleY = offH / rows;

  for (let r = 0; r < rows; r++) {
    const py0 = Math.floor(r * scaleY);
    const py1 = Math.min(offH, Math.max(py0 + 1, Math.ceil((r + 1) * scaleY)));
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const px0 = Math.floor(c * scaleX);
      const px1 = Math.min(offW, Math.max(px0 + 1, Math.ceil((c + 1) * scaleX)));
      let sum = 0;
      let count = 0;
      for (let py = py0; py < py1; py++) {
        const pRow = py * offW;
        for (let px = px0; px < px1; px++) {
          sum += rgba[(pRow + px) * 4 + 3]! / 255;
          count++;
        }
      }
      coverage[rowOff + c] = count > 0 ? clamp01(sum / count) : 0;
    }
  }

  const bevel = computeBevel(coverage, cols, rows);
  return { cols, rows, coverage, bevel };
}

function createOffscreenContext(
  width: number,
  height: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function"
  ) {
    return null;
  }
  const offCanvas = document.createElement("canvas");
  if (!offCanvas || typeof offCanvas.getContext !== "function") return null;
  offCanvas.width = width;
  offCanvas.height = height;
  const ctx = offCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || typeof ctx.getImageData !== "function") return null;
  return { canvas: offCanvas, ctx };
}

function tracePolygon(
  ctx: CanvasRenderingContext2D,
  pts: readonly (readonly [number, number])[]
): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i]![0], pts[i]![1]);
  }
  ctx.closePath();
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

// Pure analytical fallbacks used ONLY when offscreen Canvas2D / Path2D is unavailable
// (e.g. minimal headless JS test environments without a browser Canvas2D backend).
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
): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const t = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  const dx = pax - bax * t;
  const dy = pay - bay * t;
  return Math.sqrt(dx * dx + dy * dy);
}

function rasterizeAnalyticalFallback(
  spec: Exclude<BayerTileSpec, { kind: "image" }>,
  cols: number,
  rows: number
): BayerMask {
  const coverage = new Float32Array(cols * rows);
  const ss = 4;
  const invSamples = 1 / (ss * ss);
  const margin = Math.min(0.35, Math.min(cols, rows) * 0.04);
  const fitCells = Math.max(1, Math.min(cols, rows) - margin * 2);
  const padX = (cols - fitCells) * 0.5;
  const padY = (rows - fitCells) * 0.5;

  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      let sum = 0;
      for (let sy = 0; sy < ss; sy++) {
        const v = (r + (sy + 0.5) / ss - padY) / fitCells;
        if (v < 0 || v > 1) continue;
        for (let sx = 0; sx < ss; sx++) {
          const u = (c + (sx + 0.5) / ss - padX) / fitCells;
          if (u < 0 || u > 1) continue;

          if (spec.kind === "oracle") {
            const x = u * 26;
            const y = v * 26;
            // Distance to rounded rect x=2..24, y=7..19, rx=6 (center 13,13, half 11,6)
            const qx = Math.abs(x - 13) - 5;
            const qy = Math.abs(y - 13) - 0;
            const ox = qx > 0 ? qx : 0;
            const oy = qy > 0 ? qy : 0;
            const d = Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - 6;
            if (Math.abs(d) <= 1.6) sum += 1;
          } else if (spec.kind === "tyrell") {
            const x = u * 64;
            const y = v * 64;
            let a = 0;
            if (pointInPolygon(x, y, TYRELL_LEFT)) a = 0.68;
            else if (pointInPolygon(x, y, TYRELL_RIGHT)) a = 0.46;
            if (distToSegment(x, y, 32, 36, 32, 60) <= 1.0) a *= 0.35;
            if (pointInPolygon(x, y, TYRELL_TOP_L)) a = 0.95;
            else if (pointInPolygon(x, y, TYRELL_TOP_R)) a = 0.82;
            if (
              distToSegment(x, y, 8, 22, 32, 36) <= 1.0 ||
              distToSegment(x, y, 32, 36, 56, 22) <= 1.0
            ) {
              a = 1.0;
            }
            sum += a;
          } else if (spec.kind === "initials" && spec.text.trim().length === 0) {
            sum += 0;
          } else {
            // Rounded emblem silhouette fallback for headless test environments
            if (insideRoundedSquare(u, v, 0.24)) sum += 1;
          }
        }
      }
      coverage[rowOff + c] = clamp01(sum * invSamples);
    }
  }

  return { cols, rows, coverage, bevel: computeBevel(coverage, cols, rows) };
}

/**
 * Rasterizes any `BayerTileSpec` onto a `cols × rows` Bayer coverage & bevel
 * mask using an offscreen `4×` supersampled Canvas2D surface (or analytical
 * fallback when offscreen Canvas2D is unavailable).
 */
export function rasterizeSpecToMask(
  spec: BayerTileSpec,
  cols: number,
  rows: number,
  loadedImage?: HTMLImageElement | null
): BayerMask {
  const safeCols = Math.max(0, Math.floor(cols));
  const safeRows = Math.max(0, Math.floor(rows));
  if (safeCols === 0 || safeRows === 0) return emptyMask(safeCols, safeRows);

  const offW = safeCols * OFFSCREEN_SCALE;
  const offH = safeRows * OFFSCREEN_SCALE;

  if (spec.kind === "image") {
    if (!loadedImage) return emptyMask(safeCols, safeRows);
    const natW = loadedImage.naturalWidth || offW;
    const natH = loadedImage.naturalHeight || offH;
    const targetMax = clamp(Math.max(offW, offH, 128), 64, 256);
    const scale = targetMax / Math.max(natW, natH, 1);
    const sampleW = Math.max(1, Math.round(natW * scale));
    const sampleH = Math.max(1, Math.round(natH * scale));
    const surface = createOffscreenContext(sampleW, sampleH);
    if (!surface) return emptyMask(safeCols, safeRows);
    const { ctx } = surface;
    try {
      ctx.clearRect(0, 0, sampleW, sampleH);
      ctx.drawImage(loadedImage, 0, 0, sampleW, sampleH);
      const imgData = ctx.getImageData(0, 0, sampleW, sampleH);
      return extractImageMask(
        imgData.data,
        sampleW,
        sampleH,
        safeCols,
        safeRows,
        spec.mode ?? "contrast"
      );
    } catch {
      return emptyMask(safeCols, safeRows);
    }
  }

  const surface = createOffscreenContext(offW, offH);
  if (!surface) {
    return rasterizeAnalyticalFallback(spec, safeCols, safeRows);
  }

  const { ctx } = surface;
  ctx.clearRect(0, 0, offW, offH);

  if (spec.kind === "path") {
    if (typeof Path2D === "undefined") {
      return rasterizeAnalyticalFallback(spec, safeCols, safeRows);
    }
    const margin = 0.04;
    const fit = Math.min(offW, offH) * (1 - 2 * margin);
    const ox = (offW - fit) * 0.5;
    const oy = (offH - fit) * 0.5;
    const scale = fit / 24;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    ctx.fillStyle = "#ffffff";
    ctx.fill(new Path2D(spec.path));
    ctx.restore();
  } else if (spec.kind === "braces") {
    if (typeof Path2D === "undefined") {
      return rasterizeAnalyticalFallback(spec, safeCols, safeRows);
    }
    const margin = 0.06;
    const fit = Math.min(offW, offH) * (1 - 2 * margin);
    const ox = (offW - fit) * 0.5;
    const oy = (offH - fit) * 0.5;
    const scale = fit / 24;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(new Path2D(BRACES_PATH));
    ctx.restore();
  } else if (spec.kind === "oracle") {
    const margin = 0.06;
    const fit = Math.min(offW, offH) * (1 - 2 * margin);
    const ox = (offW - fit) * 0.5;
    const oy = (offH - fit) * 0.5;
    const scale = fit / 26;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    traceRoundedRect(ctx, 2, 7, 22, 12, 6);
    ctx.stroke();
    ctx.restore();
  } else if (spec.kind === "tyrell") {
    const fit = Math.min(offW, offH);
    const ox = (offW - fit) * 0.5;
    const oy = (offH - fit) * 0.5;
    const scale = fit / 64;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);

    // Lower left & right faces
    tracePolygon(ctx, TYRELL_LEFT);
    ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
    ctx.fill();

    tracePolygon(ctx, TYRELL_RIGHT);
    ctx.fillStyle = "rgba(255, 255, 255, 0.46)";
    ctx.fill();

    // Subtle vertical seam cut between lower faces so facets stay distinct
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.moveTo(32, 36);
    ctx.lineTo(32, 60);
    ctx.strokeStyle = "rgba(0, 0, 0, 0.65)";
    ctx.lineWidth = 2.0;
    ctx.lineCap = "butt";
    ctx.stroke();
    ctx.globalCompositeOperation = "source-over";

    // Top-left & top-right roof facets
    tracePolygon(ctx, TYRELL_TOP_L);
    ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
    ctx.fill();

    tracePolygon(ctx, TYRELL_TOP_R);
    ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
    ctx.fill();

    // Crisp top rim polyline
    ctx.beginPath();
    ctx.moveTo(8, 22);
    ctx.lineTo(32, 36);
    ctx.lineTo(56, 22);
    ctx.strokeStyle = "rgba(255, 255, 255, 1)";
    ctx.lineWidth = 2.0;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    ctx.restore();
  } else {
    // kind === "initials"
    const chars = Array.from(spec.text.trim()).slice(0, 2);
    const label = chars.join("").toUpperCase();
    if (!label) return emptyMask(safeCols, safeRows);
    const fontSize = Math.min(offW, offH) * (chars.length === 1 ? 0.66 : 0.54);
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.font = `700 ${fontSize}px ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, offW * 0.5, offH * 0.53);
    ctx.restore();
  }

  try {
    const imgData = ctx.getImageData(0, 0, offW, offH);
    return extractAlphaCoverage(imgData.data, offW, offH, safeCols, safeRows);
  } catch {
    return rasterizeAnalyticalFallback(spec, safeCols, safeRows);
  }
}

// Shared decoded HTMLImageElement cache keyed by src
type CachedImageEntry = {
  promise: Promise<HTMLImageElement | null>;
  image: HTMLImageElement | null;
  settled: boolean;
};

const MAX_IMAGE_CACHE_SIZE = 64;
const imageCache = new Map<string, CachedImageEntry>();

function loadCachedImage(src: string): CachedImageEntry {
  const existing = imageCache.get(src);
  if (existing) return existing;

  if (typeof Image === "undefined" || !src) {
    return {
      promise: Promise.resolve(null),
      image: null,
      settled: true,
    };
  }

  const entry: CachedImageEntry = {
    promise: Promise.resolve(null),
    image: null,
    settled: false,
  };

  entry.promise = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.decoding = "async";

    if (
      /^https?:\/\//i.test(src) &&
      typeof window !== "undefined" &&
      window.location
    ) {
      try {
        const url = new URL(src, window.location.href);
        if (url.origin !== window.location.origin) {
          img.crossOrigin = "anonymous";
        }
      } catch {
        // Ignore malformed URL; let browser attempt normal load
      }
    }

    let finished = false;
    const finish = (result: HTMLImageElement | null) => {
      if (finished) return;
      finished = true;
      img.onload = null;
      img.onerror = null;
      entry.image = result;
      entry.settled = true;
      if (result === null && imageCache.get(src) === entry) {
        imageCache.delete(src);
      }
      resolve(result);
    };

    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        finish(img);
      } else {
        finish(null);
      }
    };
    img.onerror = () => {
      finish(null);
    };

    img.src = src;

    if (img.complete) {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        finish(img);
      } else {
        finish(null);
      }
    }
  });

  if (!entry.settled || entry.image !== null) {
    if (imageCache.size >= MAX_IMAGE_CACHE_SIZE) {
      const oldestKey = imageCache.keys().next().value;
      if (oldestKey !== undefined) {
        imageCache.delete(oldestKey);
      }
    }
    imageCache.set(src, entry);
  }
  return entry;
}

function resolvePalette(
  spec: BayerTileSpec,
  phaseOffset: number
): BayerPalette {
  const baseTint = spec.tint ? parseHexRgb(spec.tint) : REST_RGB;
  const specular = spec.specular
    ? parseHexRgb(spec.specular)
    : deriveSpecularRgb(baseTint);
  return {
    rest: baseTint,
    restSpecular: specular,
    tint: brightenRgb(baseTint, 0.25),
    specular,
    phaseOffset,
  };
}

export function mountBayerTile({
  canvas,
  container,
  spec,
  phaseOffset = 0,
}: BayerTileOptions): BayerTileHandle {
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) {
    return {
      setActive: () => {},
      destroy: () => {},
    };
  }
  const context = ctx;
  const palette = resolvePalette(spec, phaseOffset);
  const scratch = createBayerScratchBuffers();

  const reducedMotionQuery =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  let destroyed = false;
  let prefersReducedMotion = reducedMotionQuery?.matches ?? false;
  let isVisible = typeof IntersectionObserver === "undefined";
  let isDocumentVisible =
    typeof document !== "undefined" ? !document.hidden : true;
  let isRegistered = false;
  let simTime = 0;

  let isActive = false;
  let hoverMix = 0;
  let rippleAge = -1;

  let width = 0;
  let height = 0;
  let currentDpr = 1;
  let cols = 0;
  let rows = 0;
  let colX = new Float32Array(0);
  let rowY = new Float32Array(0);
  let mask: BayerMask = emptyMask();
  let loadedImage: HTMLImageElement | null = null;
  let imageReady = spec.kind !== "image";

  function rebuildMask() {
    if (cols === 0 || rows === 0) {
      mask = emptyMask();
      return;
    }
    mask = rasterizeSpecToMask(spec, cols, rows, loadedImage);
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

    const nextDpr = Math.min(
      (typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1,
      MAX_DPR
    );

    if (
      nextWidth === width &&
      nextHeight === height &&
      nextDpr === currentDpr &&
      mask.cols > 0
    ) {
      return;
    }

    const backingW = Math.max(1, Math.round(nextWidth * nextDpr));
    const backingH = Math.max(1, Math.round(nextHeight * nextDpr));

    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    width = nextWidth;
    height = nextHeight;
    currentDpr = nextDpr;
    context.setTransform(nextDpr, 0, 0, nextDpr, 0, 0);

    const nextCols = Math.ceil(width / MICRO_CELL_SIZE);
    const nextRows = Math.ceil(height / MICRO_CELL_SIZE);
    ensureBayerScratchBuffers(scratch, nextCols * nextRows);

    if (nextCols !== cols || nextRows !== rows) {
      cols = nextCols;
      rows = nextRows;
      if (imageReady) {
        rebuildMask();
      }
    }

    const startX =
      (width - cols * MICRO_CELL_SIZE) * 0.5 + MICRO_CELL_SIZE * 0.5;
    const startY =
      (height - rows * MICRO_CELL_SIZE) * 0.5 + MICRO_CELL_SIZE * 0.5;

    if (colX.length !== cols) colX = new Float32Array(cols);
    if (rowY.length !== rows) rowY = new Float32Array(rows);
    for (let c = 0; c < cols; c++) colX[c] = startX + c * MICRO_CELL_SIZE;
    for (let r = 0; r < rows; r++) rowY[r] = startY + r * MICRO_CELL_SIZE;

    renderFrame();
    syncLoop();
  }

  function renderFrame() {
    if (!imageReady) return;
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
      imageReady &&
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
    isDocumentVisible = typeof document !== "undefined" ? !document.hidden : true;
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
    resizeObserver?.disconnect();
    intersectionObserver?.disconnect();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    reducedMotionQuery?.removeEventListener("change", onReducedMotionChange);
  }

  const resizeObserver =
    typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
  resizeObserver?.observe(canvas);

  const intersectionObserver =
    typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(
          (entries) => {
            const entry = entries[entries.length - 1];
            if (!entry) return;
            isVisible = entry.isIntersecting;
            syncLoop();
          },
          { rootMargin: "80px 0px" }
        )
      : null;
  intersectionObserver?.observe(container);

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  reducedMotionQuery?.addEventListener("change", onReducedMotionChange);

  if (spec.kind === "image") {
    const entry = loadCachedImage(spec.src);
    if (entry.settled) {
      loadedImage = entry.image;
      imageReady = entry.image !== null;
    } else {
      void entry.promise.then((img) => {
        if (destroyed || !img) return;
        loadedImage = img;
        imageReady = true;
        rebuildMask();
        renderFrame();
        syncLoop();
      });
    }
  }

  resize();

  return {
    setActive,
    destroy,
  };
}

function isValidMaskMode(value: unknown): value is TileMaskMode {
  return value === "contrast" || value === "luminance" || value === "gradient";
}

function parseBayerTileSpec(raw: string | undefined): BayerTileSpec | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.specular !== undefined && typeof obj.specular !== "string") {
    return null;
  }

  const specular = obj.specular as string | undefined;

  switch (obj.kind) {
    case "path":
      if (typeof obj.path !== "string" || typeof obj.tint !== "string") {
        return null;
      }
      return { kind: "path", path: obj.path, tint: obj.tint, specular };
    case "braces":
    case "oracle":
    case "tyrell":
      if (typeof obj.tint !== "string") return null;
      return { kind: obj.kind, tint: obj.tint, specular };
    case "image":
      if (typeof obj.src !== "string" || typeof obj.tint !== "string") {
        return null;
      }
      if (obj.mode !== undefined && !isValidMaskMode(obj.mode)) {
        return null;
      }
      return {
        kind: "image",
        src: obj.src,
        mode: obj.mode as TileMaskMode | undefined,
        tint: obj.tint,
        specular,
      };
    case "initials":
      if (typeof obj.text !== "string") return null;
      if (obj.tint !== undefined && typeof obj.tint !== "string") return null;
      return {
        kind: "initials",
        text: obj.text,
        tint: obj.tint as string | undefined,
        specular,
      };
    default:
      return null;
  }
}

/**
 * Discovers every `[data-bayer-tile-stage]` inside `root`, mounts a Bayer tile
 * on its `[data-bayer-tile-canvas]`, wires mouse hover & keyboard focus on the
 * nearest trigger element, and returns an idempotent teardown function.
 */
export function initBayerTiles(root?: ParentNode): () => void {
  const scope: ParentNode | null =
    root ?? (typeof document !== "undefined" ? document : null);
  if (!scope || typeof scope.querySelectorAll !== "function") {
    return () => {};
  }

  const stages = Array.from(
    scope.querySelectorAll<HTMLElement>("[data-bayer-tile-stage]")
  );
  const cleanups: Array<() => void> = [];

  for (let index = 0; index < stages.length; index++) {
    const stage = stages[index]!;
    const spec = parseBayerTileSpec(stage.dataset?.bayerTile);
    if (!spec) continue;

    const canvas = stage.querySelector<HTMLCanvasElement>(
      "[data-bayer-tile-canvas]"
    );
    if (!canvas) continue;

    const handle = mountBayerTile({
      canvas,
      container: stage,
      spec,
      phaseOffset: index * 1.15,
    });

    const trigger =
      (typeof stage.closest === "function"
        ? stage.closest<HTMLElement>("[data-bayer-tile-trigger]") ??
          stage.closest<HTMLElement>("a, .flat-archive-row")
        : null) ?? stage;

    const onPointerEnter = (event: Event) => {
      if ((event as PointerEvent).pointerType === "mouse") {
        handle.setActive(true);
      }
    };
    const onPointerLeave = () => {
      handle.setActive(false);
    };
    const onFocusIn = () => {
      handle.setActive(true);
    };
    const onFocusOut = (event: Event) => {
      const related = (event as FocusEvent).relatedTarget as Node | null;
      if (
        !related ||
        typeof trigger.contains !== "function" ||
        !trigger.contains(related)
      ) {
        handle.setActive(false);
      }
    };

    trigger.addEventListener("pointerenter", onPointerEnter);
    trigger.addEventListener("pointerleave", onPointerLeave);
    trigger.addEventListener("focusin", onFocusIn);
    trigger.addEventListener("focusout", onFocusOut);

    cleanups.push(() => {
      trigger.removeEventListener("pointerenter", onPointerEnter);
      trigger.removeEventListener("pointerleave", onPointerLeave);
      trigger.removeEventListener("focusin", onFocusIn);
      trigger.removeEventListener("focusout", onFocusOut);
      handle.destroy();
    });
  }

  let tornDown = false;
  return () => {
    if (tornDown) return;
    tornDown = true;
    for (const cleanup of cleanups) {
      cleanup();
    }
    cleanups.length = 0;
  };
}
