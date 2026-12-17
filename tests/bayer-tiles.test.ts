/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import sharp from "sharp";
import {
  BAYER_2X2,
  MICRO_CELL_SIZE,
  REST_RGB,
  brightenRgb,
  computeBevel,
  createBayerScratchBuffers,
  deriveSpecularRgb,
  getActiveBayerAnimationCount,
  parseHexRgb,
  renderBayerFrame,
  type BayerMask,
  type BayerPalette,
  type RGB,
} from "../src/libs/bayer-dot-matrix";
import {
  extractImageMask,
  initBayerTiles,
  mountBayerTile,
  rasterizeSpecToMask,
  type BayerTileSpec,
  type TileMaskMode,
} from "../src/libs/bayer-tiles";

function cellAt(mask: BayerMask, uNorm: number, vNorm: number): number {
  const c = Math.min(
    mask.cols - 1,
    Math.max(0, Math.round(uNorm * (mask.cols - 1)))
  );
  const r = Math.min(
    mask.rows - 1,
    Math.max(0, Math.round(vNorm * (mask.rows - 1)))
  );
  return mask.coverage[r * mask.cols + c]!;
}

function setPixel(
  rgba: Uint8ClampedArray,
  w: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a = 255
): void {
  const off = (y * w + x) * 4;
  rgba[off] = r;
  rgba[off + 1] = g;
  rgba[off + 2] = b;
  rgba[off + 3] = a;
}

describe("bayer-dot-matrix pure primitives", () => {
  test("exports shared grid constants matching social icons DNA", () => {
    expect(MICRO_CELL_SIZE).toBe(1.75);
    expect(Array.from(BAYER_2X2)).toEqual([0, 2, 3, 1]);
    expect(Array.from(REST_RGB)).toEqual([238, 238, 226]);
  });

  test("parseHexRgb supports #RGB and #RRGGBB and falls back to REST_RGB on invalid input", () => {
    expect(parseHexRgb("#00ADD8")).toEqual([0, 173, 216]);
    expect(parseHexRgb("#61dafb")).toEqual([97, 218, 251]);
    expect(parseHexRgb("  #f60  ")).toEqual([255, 102, 0]);
    expect(parseHexRgb("#FFF")).toEqual([255, 255, 255]);
    expect(parseHexRgb("#000")).toEqual([0, 0, 0]);

    // Invalid inputs fall back to REST_RGB
    expect(parseHexRgb("")).toEqual(REST_RGB);
    expect(parseHexRgb("bad")).toEqual(REST_RGB);
    expect(parseHexRgb("#12")).toEqual(REST_RGB);
    expect(parseHexRgb("#12345")).toEqual(REST_RGB);
    expect(parseHexRgb("#GGGGGG")).toEqual(REST_RGB);
    expect(parseHexRgb("rgb(1,2,3)")).toEqual(REST_RGB);
  });

  test("brightenRgb blends RGB toward white and clamps amount to [0, 1]", () => {
    expect(brightenRgb([0, 0, 0], 0)).toEqual([0, 0, 0]);
    expect(brightenRgb([0, 0, 0], 1)).toEqual([255, 255, 255]);
    expect(brightenRgb([199, 70, 52], 0.25)).toEqual([213, 116, 103]);
    expect(brightenRgb([56, 189, 248], 0.25)).toEqual([106, 206, 250]);
    expect(brightenRgb([100, 150, 200], -0.5)).toEqual([100, 150, 200]);
    expect(brightenRgb([100, 150, 200], 2.5)).toEqual([255, 255, 255]);
    expect(brightenRgb([0, 173, 216], 0.55)).toEqual(
      deriveSpecularRgb([0, 173, 216])
    );
  });

  test("deriveSpecularRgb blends brand tint 55% toward pure white", () => {
    expect(deriveSpecularRgb([255, 255, 255])).toEqual([255, 255, 255]);
    expect(deriveSpecularRgb([0, 0, 0])).toEqual([140, 140, 140]);
    expect(deriveSpecularRgb([0, 173, 216])).toEqual([140, 218, 237]);
  });

  test("computeBevel produces positive top-left highlights and negative bottom-right shadows", () => {
    const cols = 10;
    const rows = 10;
    const cov = new Float32Array(cols * rows);
    // Solid centered square in [3..6] x [3..6]
    for (let r = 3; r <= 6; r++) {
      for (let c = 3; c <= 6; c++) {
        cov[r * cols + c] = 1;
      }
    }

    const bevel = computeBevel(cov, cols, rows);

    // Top-left corner (3,3) faces the top-left key light -> positive bevel
    expect(bevel[3 * cols + 3]!).toBeGreaterThan(0.5);
    // Bottom-right corner (6,6) faces away -> negative bevel
    expect(bevel[6 * cols + 6]!).toBeLessThan(-0.5);
    // Uniform interior (4,4) has zero gradient -> 0 bevel
    expect(bevel[4 * cols + 4]!).toBe(0);
    // Exterior cells (0,0) have <= 0.05 coverage -> 0 bevel
    expect(bevel[0]!).toBe(0);

    // Empty grid safety
    expect(computeBevel(new Float32Array(0), 0, 0).length).toBe(0);
  });
});

describe("extractImageMask across contrast, luminance, and gradient modes", () => {
  test("contrast mode isolates cobalt-blue Vontrack V mark from noisy dark charcoal background", () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);

    // Fill dark charcoal (#1D2127) with deterministic subtle background grain
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const noise = ((x * 7 + y * 13) % 11) - 5; // -5..+5 grain
        setPixel(rgba, w, x, y, 29 + noise, 33 + noise, 39 + noise, 255);
      }
    }

    // Draw a crisp cobalt-blue (#2582E6) V shape across the interior
    for (let y = 12; y <= 52; y++) {
      const t = (y - 12) / 40;
      const leftX = Math.round(14 + t * 18);
      const rightX = Math.round(50 - t * 18);
      for (let dx = -3; dx <= 3; dx++) {
        setPixel(rgba, w, leftX + dx, y, 37, 130, 230, 255);
        setPixel(rgba, w, rightX + dx, y, 37, 130, 230, 255);
      }
    }

    const mask = extractImageMask(rgba, w, h, 16, 16, "contrast");
    expect(mask.cols).toBe(16);
    expect(mask.rows).toBe(16);

    // Noisy dark charcoal lower corners & top-center open wedge drop cleanly to 0
    expect(cellAt(mask, 0.05, 0.95)).toBe(0);
    expect(cellAt(mask, 0.95, 0.95)).toBe(0);
    expect(cellAt(mask, 0.5, 0.25)).toBe(0);

    // Cobalt-blue V vertex and arms reach crisp full-detail coverage (> 0.85)
    expect(cellAt(mask, 0.5, 0.84)).toBeGreaterThan(0.85);
    expect(cellAt(mask, 0.26, 0.35)).toBeGreaterThan(0.85);
    expect(cellAt(mask, 0.74, 0.35)).toBeGreaterThan(0.85);
  });

  test("contrast mode extracts medium-gray Superset brackets on black without sparse dropout", () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);

    // Pure black background
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        setPixel(rgba, w, x, y, 0, 0, 0, 255);
      }
    }

    // Medium-gray (#4E4E4E -> 78/255 ≈ 0.306) left & right bracket pillars with padding
    for (let y = 14; y <= 50; y++) {
      for (let x = 14; x <= 21; x++) {
        setPixel(rgba, w, x, y, 78, 78, 78, 255);
      }
      for (let x = 43; x <= 50; x++) {
        setPixel(rgba, w, x, y, 78, 78, 78, 255);
      }
    }

    const mask = extractImageMask(rgba, w, h, 16, 16, "contrast");

    // Open center between brackets stays clean 0
    expect(cellAt(mask, 0.5, 0.5)).toBe(0);
    // Medium-gray left & right pillars reach crisp high coverage (> 0.9)
    expect(cellAt(mask, 0.14, 0.5)).toBeGreaterThan(0.9);
    expect(cellAt(mask, 0.86, 0.5)).toBeGreaterThan(0.9);
  });

  test("contrast mode auto-crops padded Striker white marks to span the tile while preserving aspect ratio", () => {
    // 1. Heavily padded (~25% each side) Striker-like white dots + bottom-right sparkle on #0B0C10
    const w = 128;
    const h = 128;
    const strikerRgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        setPixel(strikerRgba, w, x, y, 11, 12, 16, 255);
      }
    }
    const drawDisc = (
      buf: Uint8ClampedArray,
      cx: number,
      cy: number,
      radius: number
    ) => {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const dx = x - cx;
          const dy = y - cy;
          if (dx * dx + dy * dy <= radius * radius) {
            setPixel(buf, w, x, y, 255, 255, 255, 255);
          }
        }
      }
    };
    // Marks confined inside [34..94] x [34..94] (~26% dead padding around edges)
    drawDisc(strikerRgba, 42, 42, 8);
    drawDisc(strikerRgba, 64, 42, 8);
    drawDisc(strikerRgba, 86, 42, 8);
    drawDisc(strikerRgba, 86, 86, 8); // bottom-right sparkle

    const strikerMask = extractImageMask(strikerRgba, w, h, 16, 16, "contrast");

    // Empty bottom-left quadrant stays 0
    expect(cellAt(strikerMask, 0.18, 0.82)).toBe(0);
    // Tight auto-crop expands marks well outside the old [0.26..0.74] padded box
    expect(cellAt(strikerMask, 0.18, 0.18)).toBeGreaterThan(0.85); // top-left dot expanded toward edge
    expect(cellAt(strikerMask, 0.5, 0.18)).toBeGreaterThan(0.85); // top-middle dot
    expect(cellAt(strikerMask, 0.82, 0.18)).toBeGreaterThan(0.85); // top-right dot
    expect(cellAt(strikerMask, 0.82, 0.82)).toBeGreaterThan(0.85); // bottom-right sparkle

    // 2. Narrow vertical bar stays narrow (aspect ratio preserved, never stretched horizontally)
    const barRgba = new Uint8ClampedArray(64 * 64 * 4);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const inBar = x >= 29 && x <= 34 && y >= 12 && y <= 51;
        setPixel(barRgba, 64, x, y, inBar ? 255 : 0, inBar ? 255 : 0, inBar ? 255 : 0, 255);
      }
    }
    const barMask = extractImageMask(barRgba, 64, 64, 16, 16, "contrast");
    expect(cellAt(barMask, 0.5, 0.5)).toBeGreaterThan(0.85);
    expect(cellAt(barMask, 0.25, 0.5)).toBe(0);
    expect(cellAt(barMask, 0.75, 0.5)).toBe(0);
  });

  test("luminance mode isolates Elyx white ribbon over bright cyan glow (40, 170, 230) with zero glow bleed", () => {
    const w = 64;
    const h = 64;
    const elyxRgba = new Uint8ClampedArray(w * h * 4);

    // Dark-blue top transitioning to bright saturated cyan glow (40, 170, 230) at bottom
    for (let y = 0; y < h; y++) {
      const t = y / (h - 1);
      const r = y >= 36 ? 40 : Math.round(10 + t * 30);
      const g = y >= 36 ? 170 : Math.round(18 + t * 152);
      const b = y >= 36 ? 230 : Math.round(32 + t * 198);
      for (let x = 0; x < w; x++) {
        const dx = x - 32;
        const dy = y - 28;
        const dist = Math.sqrt(dx * dx + dy * dy);
        // White-ish ribbon (245, 248, 252) ring in upper/middle zone
        if (dist >= 12 && dist <= 18) {
          setPixel(elyxRgba, w, x, y, 245, 248, 252, 255);
        } else {
          setPixel(elyxRgba, w, x, y, r, g, b, 255);
        }
      }
    }

    const elyxMask = extractImageMask(elyxRgba, w, h, 16, 16, "luminance");

    // Interior hole (which includes bright cyan (40, 170, 230) in its lower half) stays 0
    expect(cellAt(elyxMask, 0.5, 0.5)).toBe(0);
    expect(cellAt(elyxMask, 0.5, 0.6)).toBe(0);
    // Outer corners sitting directly on bright cyan glow (40, 170, 230) produce exact 0 coverage
    expect(cellAt(elyxMask, 0.05, 0.95)).toBe(0);
    expect(cellAt(elyxMask, 0.95, 0.95)).toBe(0);

    // White (245, 248, 252) top & bottom arcs of the auto-cropped ring reach > 0.85 coverage
    expect(cellAt(elyxMask, 0.5, 0.14)).toBeGreaterThan(0.85);
    expect(cellAt(elyxMask, 0.5, 0.86)).toBeGreaterThan(0.85);
  });

  test("gradient mode produces a rounded-square silhouette ramping smoothly from bright left to dark right", () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);

    // Horizontal cyan (#2FB2C8) -> deep purple (#4B1D78) ramp (Portfolio favicon)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const t = x / (w - 1);
        const r = Math.round(47 + (75 - 47) * t);
        const g = Math.round(178 + (29 - 178) * t);
        const b = Math.round(200 + (120 - 200) * t);
        setPixel(rgba, w, x, y, r, g, b, 255);
      }
    }

    const mask = extractImageMask(rgba, w, h, 16, 16, "gradient");

    // Outer rounded-square corners stay cleanly masked to 0
    expect(mask.coverage[0]!).toBe(0);
    expect(mask.coverage[15]!).toBe(0);
    expect(mask.coverage[15 * 16]!).toBe(0);
    expect(mask.coverage[15 * 16 + 15]!).toBe(0);

    // Interior horizontal midline ramps smoothly from bright left to dimmer right
    const leftCov = cellAt(mask, 0.15, 0.5);
    const midCov = cellAt(mask, 0.5, 0.5);
    const rightCov = cellAt(mask, 0.85, 0.5);

    expect(leftCov).toBeGreaterThan(0.8);
    expect(midCov).toBeGreaterThan(rightCov);
    expect(leftCov).toBeGreaterThan(midCov);
    expect(rightCov).toBeGreaterThanOrEqual(0.2);
    expect(rightCov).toBeLessThan(0.45);
  });

  test("returns empty mask safely on zero dimensions or truncated buffer", () => {
    const empty = extractImageMask(new Uint8ClampedArray(0), 0, 0, 16, 16, "contrast");
    expect(empty.cols).toBe(16);
    expect(empty.rows).toBe(16);
    expect(empty.coverage.every((v) => v === 0)).toBe(true);

    const truncated = extractImageMask(new Uint8ClampedArray(8), 16, 16, 8, 8, "luminance");
    expect(truncated.coverage.every((v) => v === 0)).toBe(true);
  });

  test("contrast mode preserves dark marks on transparent backgrounds without false squircle classification", () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4); // all transparent [0,0,0,0]

    // Centered opaque black disc (radius 14) on fully transparent background
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x - 32;
        const dy = y - 32;
        if (dx * dx + dy * dy <= 14 * 14) {
          setPixel(rgba, w, x, y, 0, 0, 0, 255);
        }
      }
    }

    const mask = extractImageMask(rgba, w, h, 16, 16, "contrast");
    expect(cellAt(mask, 0.5, 0.5)).toBeGreaterThan(0.9);
    expect(cellAt(mask, 0.05, 0.05)).toBe(0);
    expect(cellAt(mask, 0.95, 0.95)).toBe(0);
  });
});

describe("extractImageMask against real repo tile assets decoded via sharp", () => {
  const REPO_ROOT = resolve(import.meta.dir, "..");

  async function decodeRealAssetMask(
    relPath: string,
    mode: TileMaskMode,
    cols = 20,
    rows = 20
  ) {
    const absPath = resolve(REPO_ROOT, relPath);
    const { data, info } = await sharp(absPath)
      .resize({ width: 96, height: 96, fit: "inside", withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const rgba = new Uint8ClampedArray(
      data.buffer,
      data.byteOffset,
      data.byteLength
    );
    const mask = extractImageMask(rgba, info.width, info.height, cols, rows, mode);

    let max = 0;
    let litCount = 0;
    let sumX = 0;
    let sumY = 0;
    let sumW = 0;
    for (let r = 0; r < mask.rows; r++) {
      for (let c = 0; c < mask.cols; c++) {
        const v = mask.coverage[r * mask.cols + c]!;
        if (v > max) max = v;
        if (v >= 0.2) litCount++;
        sumX += ((c + 0.5) / mask.cols) * v;
        sumY += ((r + 0.5) / mask.rows) * v;
        sumW += v;
      }
    }
    const litFraction = litCount / (mask.cols * mask.rows);
    const centroidX = sumW > 0 ? sumX / sumW : 0;
    const centroidY = sumW > 0 ? sumY / sumW : 0;

    return { mask, max, litFraction, centroidX, centroidY };
  }

  test("superset.png (contrast): crisp brackets with open center and empty dark squircle plaque", async () => {
    const { mask, max, litFraction } = await decodeRealAssetMask(
      "src/assets/tiles/superset.png",
      "contrast"
    );

    expect(max).toBeGreaterThan(0.85);
    expect(litFraction).toBeGreaterThanOrEqual(0.15);
    expect(litFraction).toBeLessThanOrEqual(0.65);

    // Open center gap between brackets
    expect(cellAt(mask, 0.5, 0.5)).toBeLessThan(0.1);
    // Dark top & bottom plaque background stays empty
    expect(cellAt(mask, 0.5, 0.1)).toBeLessThan(0.1);
    expect(cellAt(mask, 0.5, 0.9)).toBeLessThan(0.1);
    // Outer corners stay empty (never a solid blob)
    expect(cellAt(mask, 0, 0)).toBe(0);
    expect(cellAt(mask, 1, 1)).toBe(0);
  });

  test("t3code.png (contrast): crisp centered T3 glyphs with empty black plaque and rim bevel", async () => {
    const { mask, max, litFraction, centroidX, centroidY } =
      await decodeRealAssetMask("src/assets/tiles/t3code.png", "contrast");

    expect(max).toBeGreaterThan(0.85);
    expect(litFraction).toBeGreaterThanOrEqual(0.18);
    expect(litFraction).toBeLessThanOrEqual(0.65);

    // Centered glyph (rim bevel never drags auto-crop off-center)
    expect(centroidX).toBeGreaterThan(0.35);
    expect(centroidX).toBeLessThan(0.65);
    expect(centroidY).toBeGreaterThan(0.35);
    expect(centroidY).toBeLessThan(0.65);

    // Black plaque top/bottom & outer rim stay empty
    expect(cellAt(mask, 0.5, 0.05)).toBeLessThan(0.1);
    expect(cellAt(mask, 0.5, 0.95)).toBeLessThan(0.1);
    expect(cellAt(mask, 0, 0.5)).toBeLessThan(0.1);
    expect(cellAt(mask, 1, 0.5)).toBeLessThan(0.1);
    // Open counter under the T crossbar stays empty
    expect(cellAt(mask, 0.15, 0.65)).toBeLessThan(0.1);
  });

  test("striker.png (contrast): tight-cropped dots + bottom-right sparkle", async () => {
    const { mask, max, litFraction } = await decodeRealAssetMask(
      "src/assets/tiles/striker.png",
      "contrast"
    );

    expect(max).toBeGreaterThan(0.85);
    expect(litFraction).toBeGreaterThanOrEqual(0.1);
    expect(litFraction).toBeLessThanOrEqual(0.5);

    // Empty bottom-left quadrant
    expect(cellAt(mask, 0.15, 0.85)).toBeLessThan(0.1);
    // Top-left dot and bottom-right sparkle (centered around col 16, row 15-16) are clearly lit
    expect(cellAt(mask, 0.15, 0.15)).toBeGreaterThan(0.6);
    expect(cellAt(mask, 0.84, 0.8)).toBeGreaterThan(0.85);
  });

  test("vontrack.webp (contrast): crisp cobalt V + pin with empty charcoal background", async () => {
    const { mask, max, litFraction } = await decodeRealAssetMask(
      "src/assets/tiles/vontrack.webp",
      "contrast"
    );

    expect(max).toBeGreaterThan(0.85);
    expect(litFraction).toBeGreaterThanOrEqual(0.15);
    expect(litFraction).toBeLessThanOrEqual(0.65);

    // Charcoal background top-center wedge & lower-left empty
    expect(cellAt(mask, 0.5, 0.1)).toBeLessThan(0.1);
    expect(cellAt(mask, 0.1, 0.9)).toBeLessThan(0.1);
    expect(cellAt(mask, 0, 0)).toBeLessThan(0.1);
  });

  test("elyx.png (luminance): crisp white e ring with empty interior openings and zero cyan glow bleed", async () => {
    const { mask, max, litFraction } = await decodeRealAssetMask(
      "src/assets/tiles/elyx.png",
      "luminance"
    );

    expect(max).toBeGreaterThan(0.85);
    expect(litFraction).toBeGreaterThanOrEqual(0.15);
    expect(litFraction).toBeLessThanOrEqual(0.65);

    // Interior upper/lower openings and cyan bottom glow stay empty
    expect(cellAt(mask, 0.5, 0.3)).toBeLessThan(0.1);
    expect(cellAt(mask, 0.5, 0.68)).toBeLessThan(0.1);
    expect(cellAt(mask, 0.05, 0.95)).toBeLessThan(0.1);
    expect(cellAt(mask, 0.95, 0.95)).toBeLessThan(0.1);
  });

  test("favicon.png (gradient): bright left > darker right with empty rounded-square corners", async () => {
    const { mask } = await decodeRealAssetMask("public/favicon.png", "gradient");

    // Rounded-square corners strictly 0
    expect(mask.coverage[0]!).toBe(0);
    expect(mask.coverage[mask.cols - 1]!).toBe(0);
    expect(mask.coverage[(mask.rows - 1) * mask.cols]!).toBe(0);
    expect(mask.coverage[mask.rows * mask.cols - 1]!).toBe(0);

    // Bright cyan left > midpoint > darker purple right
    const leftCov = cellAt(mask, 0.15, 0.5);
    const midCov = cellAt(mask, 0.5, 0.5);
    const rightCov = cellAt(mask, 0.85, 0.5);
    expect(leftCov).toBeGreaterThan(midCov);
    expect(midCov).toBeGreaterThan(rightCov);
    expect(leftCov).toBeGreaterThan(0.75);
  });
});

type MockBrowserEnv = {
  rafCount: () => number;
  cafCount: () => number;
  flushFrame: (nowMs: number) => void;
  roDisconnected: () => number;
  ioDisconnected: () => number;
  triggerIntersection: (isIntersecting: boolean) => void;
  setDocumentHidden: (hidden: boolean) => void;
  setReducedMotion: (matches: boolean) => void;
  triggerResize: () => void;
  restore: () => void;
};

function installMockBrowserEnv(options: {
  reducedMotion: boolean;
  dpr?: number;
  imageMode?: "immediate-success" | "deferred" | "error" | "sync-error";
}): MockBrowserEnv {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevRO = globalThis.ResizeObserver;
  const prevIO = globalThis.IntersectionObserver;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevCAF = globalThis.cancelAnimationFrame;
  const prevImage = globalThis.Image;

  let rafCount = 0;
  let cafCount = 0;
  let roDisconnected = 0;
  let ioDisconnected = 0;
  let pendingRafCb: ((nowMs: number) => void) | null = null;
  let pendingRafId = 0;

  let reducedMotionMatches = options.reducedMotion;
  const mediaListeners = new Set<(event: { matches: boolean }) => void>();
  const docListeners = new Map<string, Set<() => void>>();
  const ioCallbacks = new Set<
    (entries: Array<{ isIntersecting: boolean }>) => void
  >();
  const roCallbacks = new Set<() => void>();

  (globalThis as unknown as Record<string, unknown>).window = {
    devicePixelRatio: options.dpr ?? 2,
    location: { href: "https://ga1az.com/", origin: "https://ga1az.com" },
    matchMedia: () => ({
      get matches() {
        return reducedMotionMatches;
      },
      addEventListener: (
        type: string,
        fn: (event: { matches: boolean }) => void
      ) => {
        if (type === "change") mediaListeners.add(fn);
      },
      removeEventListener: (
        type: string,
        fn: (event: { matches: boolean }) => void
      ) => {
        if (type === "change") mediaListeners.delete(fn);
      },
    }),
  };

  const mockDoc: Record<string, unknown> = {
    hidden: false,
    addEventListener: (type: string, fn: () => void) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      docListeners.get(type)?.delete(fn);
    },
  };
  (globalThis as unknown as Record<string, unknown>).document = mockDoc;

  (globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
    private cb: () => void;
    constructor(cb: () => void) {
      this.cb = cb;
      roCallbacks.add(cb);
    }
    observe() {}
    disconnect() {
      roCallbacks.delete(this.cb);
      roDisconnected++;
    }
  };

  (globalThis as unknown as Record<string, unknown>).IntersectionObserver = class {
    private cb: (entries: Array<{ isIntersecting: boolean }>) => void;
    constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
      this.cb = cb;
      ioCallbacks.add(cb);
      cb([{ isIntersecting: true }]);
    }
    observe() {}
    disconnect() {
      ioCallbacks.delete(this.cb);
      ioDisconnected++;
    }
  };

  (globalThis as unknown as Record<string, unknown>).requestAnimationFrame = (
    cb: (nowMs: number) => void
  ) => {
    rafCount++;
    pendingRafId = rafCount;
    pendingRafCb = cb;
    return pendingRafId;
  };

  (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame = (
    id: number
  ) => {
    cafCount++;
    if (id === pendingRafId) {
      pendingRafCb = null;
    }
  };

  if (options.imageMode) {
    const mode = options.imageMode;
    (globalThis as unknown as Record<string, unknown>).Image = class MockImage {
      decoding = "";
      crossOrigin = "";
      complete = false;
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = "";
      get src() {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        if (mode === "immediate-success") {
          this.complete = true;
          this.naturalWidth = 32;
          this.naturalHeight = 32;
        } else if (mode === "sync-error") {
          this.complete = true;
          this.naturalWidth = 0;
          this.naturalHeight = 0;
          this.onerror?.();
        } else if (mode === "error") {
          queueMicrotask(() => {
            this.onerror?.();
          });
        } else if (mode === "deferred") {
          queueMicrotask(() => {
            this.complete = true;
            this.naturalWidth = 32;
            this.naturalHeight = 32;
            this.onload?.();
          });
        }
      }
    };
  }

  return {
    rafCount: () => rafCount,
    cafCount: () => cafCount,
    flushFrame: (nowMs: number) => {
      const cb = pendingRafCb;
      pendingRafCb = null;
      cb?.(nowMs);
    },
    roDisconnected: () => roDisconnected,
    ioDisconnected: () => ioDisconnected,
    triggerIntersection: (isIntersecting: boolean) => {
      for (const cb of Array.from(ioCallbacks)) {
        cb([{ isIntersecting }]);
      }
    },
    setDocumentHidden: (hidden: boolean) => {
      mockDoc.hidden = hidden;
      for (const fn of Array.from(docListeners.get("visibilitychange") ?? [])) {
        fn();
      }
    },
    setReducedMotion: (matches: boolean) => {
      reducedMotionMatches = matches;
      for (const fn of Array.from(mediaListeners)) {
        fn({ matches });
      }
    },
    triggerResize: () => {
      for (const cb of Array.from(roCallbacks)) {
        cb();
      }
    },
    restore: () => {
      (globalThis as unknown as Record<string, unknown>).window = prevWindow;
      (globalThis as unknown as Record<string, unknown>).document = prevDocument;
      (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
      (globalThis as unknown as Record<string, unknown>).IntersectionObserver =
        prevIO;
      (globalThis as unknown as Record<string, unknown>).requestAnimationFrame =
        prevRAF;
      (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame =
        prevCAF;
      (globalThis as unknown as Record<string, unknown>).Image = prevImage;
    },
  };
}

function createFakeCanvas(width = 28, height = 28) {
  const fillStylesUsed: string[] = [];
  let rectCalls = 0;
  const fakeCtx = {
    fillStyle: "",
    setTransform() {},
    clearRect() {},
    fillRect() {
      rectCalls++;
      fillStylesUsed.push(this.fillStyle);
    },
  };

  const canvas = {
    width: 0,
    height: 0,
    getBoundingClientRect: () => ({ width, height }),
    getContext: () => fakeCtx,
  } as unknown as HTMLCanvasElement;

  return {
    canvas,
    fillStylesUsed,
    rectCalls: () => rectCalls,
    reset() {
      fillStylesUsed.length = 0;
      rectCalls = 0;
    },
  };
}

describe("mountBayerTile lifecycle, reduced-motion, and shared rAF scheduler", () => {
  test("renders brand color at rest, brightens synchronously under reduced motion with 0 rAFs, and destroys idempotently", () => {
    const env = installMockBrowserEnv({ reducedMotion: true });
    const rgbPrefix = ([r, g, b]: RGB) => `rgba(${r}, ${g}, ${b},`;

    try {
      const specs: Array<{ spec: BayerTileSpec; baseRgb: RGB }> = [
        {
          spec: { kind: "oracle", tint: "#C74634" },
          baseRgb: [199, 70, 52],
        },
        {
          spec: { kind: "tyrell", tint: "#9DBCF0" },
          baseRgb: [157, 188, 240],
        },
        {
          spec: { kind: "braces", tint: "#6D5DFC" },
          baseRgb: [109, 93, 252],
        },
        {
          spec: { kind: "path", path: "M0 0h24v24H0z", tint: "#00ADD8" },
          baseRgb: [0, 173, 216],
        },
        {
          spec: { kind: "initials", text: "GA", tint: "#4FF8D2" },
          baseRgb: [79, 248, 210],
        },
      ];

      for (const { spec, baseRgb } of specs) {
        const restPrefix = rgbPrefix(baseRgb);
        const specularPrefix = rgbPrefix(deriveSpecularRgb(baseRgb));
        const hoverPrefix = rgbPrefix(brightenRgb(baseRgb, 0.25));

        const fake = createFakeCanvas(28, 28);
        const handle = mountBayerTile({
          canvas: fake.canvas,
          container: {} as HTMLElement,
          spec,
        });

        expect(fake.canvas.width).toBe(56);
        expect(fake.canvas.height).toBe(56);
        expect(fake.rectCalls()).toBeGreaterThan(20);
        // At rest: always-on brand color (base tint + specular highlights), never monochrome cream
        expect(
          fake.fillStylesUsed.some((s) => s.startsWith(restPrefix))
        ).toBe(true);
        expect(
          fake.fillStylesUsed.every(
            (s) => s.startsWith(restPrefix) || s.startsWith(specularPrefix)
          )
        ).toBe(true);
        expect(
          fake.fillStylesUsed.some((s) => s.startsWith("rgba(238, 238, 226,"))
        ).toBe(false);

        // Hover/focus active under reduced motion: brightens immediately, 0 rAFs
        fake.reset();
        handle.setActive(true);
        expect(
          fake.fillStylesUsed.some((s) => s.startsWith(hoverPrefix))
        ).toBe(true);
        expect(
          fake.fillStylesUsed.every(
            (s) => s.startsWith(hoverPrefix) || s.startsWith(specularPrefix)
          )
        ).toBe(true);
        expect(env.rafCount()).toBe(0);

        // Returning to rest renders base brand color again
        fake.reset();
        handle.setActive(false);
        expect(
          fake.fillStylesUsed.some((s) => s.startsWith(restPrefix))
        ).toBe(true);
        expect(
          fake.fillStylesUsed.every(
            (s) => s.startsWith(restPrefix) || s.startsWith(specularPrefix)
          )
        ).toBe(true);

        handle.destroy();
        handle.destroy(); // idempotent
      }

      expect(env.roDisconnected()).toBe(specs.length);
      expect(env.ioDisconnected()).toBe(specs.length);
      expect(getActiveBayerAnimationCount()).toBe(0);
    } finally {
      env.restore();
    }
  });

  test("shares a single rAF loop across multiple tiles and cancels cleanly when all tiles destroy", () => {
    const env = installMockBrowserEnv({ reducedMotion: false });
    try {
      const f1 = createFakeCanvas(28, 28);
      const f2 = createFakeCanvas(28, 28);
      const f3 = createFakeCanvas(28, 28);

      const h1 = mountBayerTile({
        canvas: f1.canvas,
        container: {} as HTMLElement,
        spec: { kind: "oracle", tint: "#C74634" },
        phaseOffset: 0,
      });
      const h2 = mountBayerTile({
        canvas: f2.canvas,
        container: {} as HTMLElement,
        spec: { kind: "tyrell", tint: "#9DBCF0" },
        phaseOffset: 1.15,
      });
      const h3 = mountBayerTile({
        canvas: f3.canvas,
        container: {} as HTMLElement,
        spec: { kind: "braces", tint: "#6D5DFC" },
        phaseOffset: 2.3,
      });

      // All 3 instances share ONE requestAnimationFrame loop
      expect(getActiveBayerAnimationCount()).toBe(3);
      expect(env.rafCount()).toBe(1);

      f1.reset();
      f2.reset();
      f3.reset();
      env.flushFrame(16);
      expect(f1.rectCalls()).toBeGreaterThan(10);
      expect(f2.rectCalls()).toBeGreaterThan(10);
      expect(f3.rectCalls()).toBeGreaterThan(10);
      expect(env.rafCount()).toBe(2);

      // Destroying 2 of 3 keeps the shared loop running
      h1.destroy();
      h2.destroy();
      expect(getActiveBayerAnimationCount()).toBe(1);
      expect(env.cafCount()).toBe(0);

      // Destroying the final tile cancels the shared rAF immediately
      h3.destroy();
      expect(getActiveBayerAnimationCount()).toBe(0);
      expect(env.cafCount()).toBe(1);
    } finally {
      env.restore();
    }
  });

  test("falls back gracefully when canvas.getContext('2d') returns null", () => {
    const env = installMockBrowserEnv({ reducedMotion: true });
    try {
      const nullCanvas = {
        getContext: () => null,
      } as unknown as HTMLCanvasElement;

      const handle = mountBayerTile({
        canvas: nullCanvas,
        container: {} as HTMLElement,
        spec: { kind: "oracle", tint: "#C74634" },
      });

      expect(() => handle.setActive(true)).not.toThrow();
      expect(() => handle.destroy()).not.toThrow();
      expect(env.rafCount()).toBe(0);
    } finally {
      env.restore();
    }
  });

  test("handles broken image loads and destroy-before-load cleanly without throwing", async () => {
    const envErr = installMockBrowserEnv({
      reducedMotion: true,
      imageMode: "error",
    });
    try {
      const fake = createFakeCanvas(28, 28);
      const handle = mountBayerTile({
        canvas: fake.canvas,
        container: {} as HTMLElement,
        spec: {
          kind: "image",
          src: "/broken-tile.png",
          mode: "contrast",
          tint: "#3B82F6",
        },
      });
      await Promise.resolve();
      expect(fake.rectCalls()).toBe(0);
      expect(() => handle.destroy()).not.toThrow();
    } finally {
      envErr.restore();
    }

    const envDeferred = installMockBrowserEnv({
      reducedMotion: false,
      imageMode: "deferred",
    });
    try {
      const fake = createFakeCanvas(28, 28);
      const handle = mountBayerTile({
        canvas: fake.canvas,
        container: {} as HTMLElement,
        spec: {
          kind: "image",
          src: "/deferred-tile.png",
          mode: "luminance",
          tint: "#FFFFFF",
        },
      });
      // Destroy BEFORE image onload resolves
      handle.destroy();
      await Promise.resolve();
      expect(getActiveBayerAnimationCount()).toBe(0);
      expect(envDeferred.rafCount()).toBe(0);
    } finally {
      envDeferred.restore();
    }
  });

  test("caches decoded image tiles by src and renders extracted mask via offscreen canvas", async () => {
    const env = installMockBrowserEnv({
      reducedMotion: true,
      imageMode: "deferred",
    });

    let imageConstructions = 0;
    const OrigMockImage = (globalThis as unknown as Record<string, unknown>)
      .Image as new () => {
      src: string;
      complete: boolean;
      naturalWidth: number;
      naturalHeight: number;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    };

    try {
      (globalThis as unknown as Record<string, unknown>).Image = class extends OrigMockImage {
        constructor() {
          super();
          imageConstructions++;
        }
      };

      // Provide a mock offscreen canvas whose getImageData returns a white square on black
      const doc = globalThis.document as unknown as Record<string, unknown>;
      doc.createElement = (tag: string) => {
        if (tag !== "canvas") return {};
        let offW = 0;
        let offH = 0;
        return {
          get width() {
            return offW;
          },
          set width(v: number) {
            offW = v;
          },
          get height() {
            return offH;
          },
          set height(v: number) {
            offH = v;
          },
          getContext: () => ({
            clearRect() {},
            drawImage() {},
            getImageData: (_x: number, _y: number, w: number, h: number) => {
              const data = new Uint8ClampedArray(w * h * 4);
              for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                  const inMark =
                    x >= w * 0.25 &&
                    x <= w * 0.75 &&
                    y >= h * 0.25 &&
                    y <= h * 0.75;
                  setPixel(
                    data,
                    w,
                    x,
                    y,
                    inMark ? 255 : 10,
                    inMark ? 255 : 12,
                    inMark ? 255 : 16,
                    255
                  );
                }
              }
              return { data };
            },
          }),
        };
      };

      const f1 = createFakeCanvas(28, 28);
      const f2 = createFakeCanvas(28, 28);
      const spec: BayerTileSpec = {
        kind: "image",
        src: "/cached-striker-tile.png",
        mode: "luminance",
        tint: "#38BDF8",
      };

      const h1 = mountBayerTile({
        canvas: f1.canvas,
        container: {} as HTMLElement,
        spec,
      });
      const h2 = mountBayerTile({
        canvas: f2.canvas,
        container: {} as HTMLElement,
        spec,
      });

      // Shared image cache constructs only ONE Image for both mounts
      expect(imageConstructions).toBe(1);

      await Promise.resolve();
      await Promise.resolve();

      expect(f1.rectCalls()).toBeGreaterThan(20);
      expect(f2.rectCalls()).toBeGreaterThan(20);
      // Always-on brand color (#38BDF8) at rest
      const [sr, sg, sb] = deriveSpecularRgb([56, 189, 248]);
      const [hr, hg, hb] = brightenRgb([56, 189, 248], 0.25);
      expect(
        f1.fillStylesUsed.some((s) => s.startsWith("rgba(56, 189, 248,"))
      ).toBe(true);
      expect(
        f1.fillStylesUsed.every(
          (s) =>
            s.startsWith("rgba(56, 189, 248,") ||
            s.startsWith(`rgba(${sr}, ${sg}, ${sb},`)
        )
      ).toBe(true);

      f1.reset();
      h1.setActive(true);
      expect(
        f1.fillStylesUsed.some((s) => s.startsWith(`rgba(${hr}, ${hg}, ${hb},`))
      ).toBe(true);

      h1.destroy();
      h2.destroy();
    } finally {
      env.restore();
    }
  });

  test("rasterizeSpecToMask produces valid masks for oracle and tyrell even without browser Canvas2D", () => {
    const oracle = rasterizeSpecToMask(
      { kind: "oracle", tint: "#C74634" },
      16,
      16
    );
    expect(cellAt(oracle, 0.5, 0.5)).toBe(0); // open center of Oracle pill
    expect(cellAt(oracle, 0.5, 0.27)).toBeGreaterThan(0.5); // top stroke

    const tyrell = rasterizeSpecToMask(
      { kind: "tyrell", tint: "#9DBCF0" },
      16,
      16
    );
    // Top roof facet is brighter than lower-right face
    expect(cellAt(tyrell, 0.38, 0.35)).toBeGreaterThan(
      cellAt(tyrell, 0.65, 0.65)
    );
    expect(cellAt(tyrell, 0.05, 0.05)).toBe(0);
  });

  test("handles SecurityError thrown by ctx.getImageData safely on image (empty mask) and oracle (analytical fallback)", () => {
    const env = installMockBrowserEnv({ reducedMotion: true });
    try {
      const doc = globalThis.document as unknown as Record<string, unknown>;
      doc.createElement = (tag: string) => {
        if (tag !== "canvas") return {};
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            clearRect() {},
            drawImage() {},
            save() {},
            restore() {},
            translate() {},
            scale() {},
            beginPath() {},
            moveTo() {},
            lineTo() {},
            quadraticCurveTo() {},
            closePath() {},
            stroke() {},
            fill() {},
            getImageData() {
              throw new DOMException(
                "The canvas has been tainted by cross-origin data.",
                "SecurityError"
              );
            },
          }),
        };
      };

      const fakeImg = {
        naturalWidth: 64,
        naturalHeight: 64,
      } as HTMLImageElement;

      // kind: "image" fails closed with empty mask and does not throw
      const imgMask = rasterizeSpecToMask(
        { kind: "image", src: "https://cdn.example.com/tainted.png", mode: "contrast", tint: "#3B82F6" },
        16,
        16,
        fakeImg
      );
      expect(imgMask.cols).toBe(16);
      expect(imgMask.rows).toBe(16);
      expect(imgMask.coverage.every((v) => v === 0)).toBe(true);

      // kind: "oracle" falls back cleanly to analytical mask
      const oracleMask = rasterizeSpecToMask(
        { kind: "oracle", tint: "#C74634" },
        16,
        16
      );
      expect(cellAt(oracleMask, 0.5, 0.5)).toBe(0);
      expect(cellAt(oracleMask, 0.5, 0.27)).toBeGreaterThan(0.5);
    } finally {
      env.restore();
    }
  });

  test("cancels and resumes shared rAF on IntersectionObserver, visibilitychange, and prefers-reduced-motion changes", () => {
    const env = installMockBrowserEnv({ reducedMotion: false });
    try {
      const fake = createFakeCanvas(28, 28);
      const handle = mountBayerTile({
        canvas: fake.canvas,
        container: {} as HTMLElement,
        spec: { kind: "oracle", tint: "#C74634" },
      });

      expect(getActiveBayerAnimationCount()).toBe(1);
      expect(env.rafCount()).toBe(1);
      expect(env.cafCount()).toBe(0);

      // 1. IntersectionObserver transitions out of view -> cancels rAF
      env.triggerIntersection(false);
      expect(getActiveBayerAnimationCount()).toBe(0);
      expect(env.cafCount()).toBe(1);

      // Transitions back into view -> resumes rAF
      env.triggerIntersection(true);
      expect(getActiveBayerAnimationCount()).toBe(1);
      expect(env.rafCount()).toBe(2);

      // 2. document.hidden becomes true via visibilitychange -> cancels rAF
      env.setDocumentHidden(true);
      expect(getActiveBayerAnimationCount()).toBe(0);
      expect(env.cafCount()).toBe(2);

      // document becomes visible again -> resumes rAF
      env.setDocumentHidden(false);
      expect(getActiveBayerAnimationCount()).toBe(1);
      expect(env.rafCount()).toBe(3);

      // 3. matchMedia prefers-reduced-motion changes to true -> cancels rAF and renders static frame
      fake.reset();
      env.setReducedMotion(true);
      expect(getActiveBayerAnimationCount()).toBe(0);
      expect(env.cafCount()).toBe(3);
      expect(fake.rectCalls()).toBeGreaterThan(10);

      // Turning reduced-motion back off -> resumes rAF
      env.setReducedMotion(false);
      expect(getActiveBayerAnimationCount()).toBe(1);
      expect(env.rafCount()).toBe(4);

      handle.destroy();
      expect(getActiveBayerAnimationCount()).toBe(0);
      expect(env.cafCount()).toBe(4);
    } finally {
      env.restore();
    }
  });

  test("synchronous image load failure does not poison imageCache and allows subsequent mount to retry cleanly", async () => {
    const env = installMockBrowserEnv({ reducedMotion: true });
    let attempt = 0;

    try {
      const doc = globalThis.document as unknown as Record<string, unknown>;
      doc.createElement = (tag: string) => {
        if (tag !== "canvas") return {};
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            clearRect() {},
            drawImage() {},
            getImageData: (_x: number, _y: number, w: number, h: number) => {
              const data = new Uint8ClampedArray(w * h * 4);
              for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                  const inMark =
                    x >= w * 0.25 &&
                    x <= w * 0.75 &&
                    y >= h * 0.25 &&
                    y <= h * 0.75;
                  setPixel(
                    data,
                    w,
                    x,
                    y,
                    inMark ? 255 : 0,
                    inMark ? 255 : 0,
                    inMark ? 255 : 0,
                    255
                  );
                }
              }
              return { data };
            },
          }),
        };
      };

      // First mount fails synchronously (complete=true, naturalWidth=0 + sync onerror);
      // second mount for the exact same src succeeds synchronously!
      (globalThis as unknown as Record<string, unknown>).Image = class FlakySyncImage {
        decoding = "";
        crossOrigin = "";
        complete = false;
        naturalWidth = 0;
        naturalHeight = 0;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_val: string) {
          attempt++;
          if (attempt === 1) {
            this.complete = true;
            this.naturalWidth = 0;
            this.naturalHeight = 0;
            this.onerror?.();
          } else {
            this.complete = true;
            this.naturalWidth = 32;
            this.naturalHeight = 32;
          }
        }
      };

      const spec: BayerTileSpec = {
        kind: "image",
        src: "/flaky-sync-retry-tile.png",
        mode: "contrast",
        tint: "#38BDF8",
      };

      const f1 = createFakeCanvas(28, 28);
      const h1 = mountBayerTile({
        canvas: f1.canvas,
        container: {} as HTMLElement,
        spec,
      });
      await Promise.resolve();
      expect(attempt).toBe(1);
      expect(f1.rectCalls()).toBe(0);
      h1.destroy();

      // Second mount retries instead of hitting a poisoned null cache entry
      const f2 = createFakeCanvas(28, 28);
      const h2 = mountBayerTile({
        canvas: f2.canvas,
        container: {} as HTMLElement,
        spec,
      });
      await Promise.resolve();
      expect(attempt).toBe(2);
      expect(f2.rectCalls()).toBeGreaterThan(20);
      h2.destroy();
    } finally {
      env.restore();
    }
  });

  test("caps imageCache at 64 entries using FIFO eviction", () => {
    const env = installMockBrowserEnv({
      reducedMotion: true,
    });
    const loadedSrcs: string[] = [];
    try {
      (globalThis as unknown as Record<string, unknown>).Image = class TrackingImage {
        decoding = "";
        crossOrigin = "";
        complete = false;
        naturalWidth = 0;
        naturalHeight = 0;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        private _src = "";
        get src() {
          return this._src;
        }
        set src(val: string) {
          this._src = val;
          loadedSrcs.push(val);
          this.complete = true;
          this.naturalWidth = 32;
          this.naturalHeight = 32;
        }
      };

      const mountOnce = (src: string) => {
        const fake = createFakeCanvas(28, 28);
        const h = mountBayerTile({
          canvas: fake.canvas,
          container: {} as HTMLElement,
          spec: { kind: "image", src, mode: "contrast", tint: "#38BDF8" },
        });
        h.destroy();
      };

      // Insert 65 distinct srcs -> evicts the oldest entry (cap-0.png)
      for (let i = 0; i < 65; i++) {
        mountOnce(`/cache-cap-test-${i}.png`);
      }
      expect(loadedSrcs.length).toBe(65);

      // Recent entry (cap-64.png) is still cached (no new Image construction)
      mountOnce("/cache-cap-test-64.png");
      expect(loadedSrcs.length).toBe(65);

      // Oldest entry (cap-0.png) was evicted and must be reconstructed
      mountOnce("/cache-cap-test-0.png");
      expect(loadedSrcs.length).toBe(66);
    } finally {
      env.restore();
    }
  });

  test("resize early-returns when dimensions and DPR are unchanged and mask is already built", () => {
    const env = installMockBrowserEnv({ reducedMotion: true, dpr: 2 });
    try {
      const fake = createFakeCanvas(28, 28);
      const handle = mountBayerTile({
        canvas: fake.canvas,
        container: {} as HTMLElement,
        spec: { kind: "oracle", tint: "#C74634" },
      });

      expect(fake.rectCalls()).toBeGreaterThan(20);
      fake.reset();

      // Duplicate ResizeObserver firing with unchanged size & DPR skips re-render
      env.triggerResize();
      expect(fake.rectCalls()).toBe(0);

      handle.destroy();
    } finally {
      env.restore();
    }
  });

  test("renderBayerFrame caches formatted style strings across idle frames and refreshes on hoverMix/palette changes", () => {
    const fake = createFakeCanvas(14, 14);
    const buffers = createBayerScratchBuffers();
    const mask = rasterizeSpecToMask({ kind: "oracle", tint: "#C74634" }, 8, 8);
    const colX = new Float32Array(8).map((_, i) => i * 1.75 + 0.875);
    const rowY = new Float32Array(8).map((_, i) => i * 1.75 + 0.875);
    const paletteA: BayerPalette = {
      rest: [199, 70, 52],
      restSpecular: [230, 172, 164],
      tint: [213, 116, 103],
      specular: [230, 172, 164],
      phaseOffset: 0,
    };
    const paletteB: BayerPalette = {
      rest: [56, 189, 248],
      restSpecular: [165, 225, 252],
      tint: [106, 206, 250],
      specular: [165, 225, 252],
      phaseOffset: 1,
    };

    const ctx = fake.canvas.getContext("2d")!;
    renderBayerFrame(
      ctx,
      {
        width: 14,
        height: 14,
        currentDpr: 2,
        cols: 8,
        rows: 8,
        colX,
        rowY,
        mask,
        palette: paletteA,
        simTime: 0,
        hoverMix: 0,
        rippleAge: -1,
        prefersReducedMotion: false,
      },
      buffers
    );

    const firstStyleSnapshot = [...buffers.cachedStyles];
    expect(buffers.cachedHoverMix).toBe(0);
    expect(buffers.cachedPalette).toBe(paletteA);

    // Idle shimmer frame (simTime advances, hoverMix & palette unchanged) reuses exact cached strings
    renderBayerFrame(
      ctx,
      {
        width: 14,
        height: 14,
        currentDpr: 2,
        cols: 8,
        rows: 8,
        colX,
        rowY,
        mask,
        palette: paletteA,
        simTime: 0.5,
        hoverMix: 0,
        rippleAge: -1,
        prefersReducedMotion: false,
      },
      buffers
    );
    expect(buffers.cachedStyles).toEqual(firstStyleSnapshot);

    // hoverMix change refreshes cached styles
    renderBayerFrame(
      ctx,
      {
        width: 14,
        height: 14,
        currentDpr: 2,
        cols: 8,
        rows: 8,
        colX,
        rowY,
        mask,
        palette: paletteA,
        simTime: 0.6,
        hoverMix: 1,
        rippleAge: -1,
        prefersReducedMotion: false,
      },
      buffers
    );
    expect(buffers.cachedHoverMix).toBe(1);
    expect(buffers.cachedStyles[2]).not.toBe(firstStyleSnapshot[2]);

    // palette change refreshes cached styles
    renderBayerFrame(
      ctx,
      {
        width: 14,
        height: 14,
        currentDpr: 2,
        cols: 8,
        rows: 8,
        colX,
        rowY,
        mask,
        palette: paletteB,
        simTime: 0.7,
        hoverMix: 1,
        rippleAge: -1,
        prefersReducedMotion: false,
      },
      buffers
    );
    expect(buffers.cachedPalette).toBe(paletteB);
    expect(buffers.cachedStyles[2]!.startsWith("rgba(106, 206, 250,")).toBe(true);
  });

  test("initials rasterizer slices Unicode astral code points without splitting surrogate pairs", () => {
    const env = installMockBrowserEnv({ reducedMotion: true });
    let drawnText = "";
    try {
      const doc = globalThis.document as unknown as Record<string, unknown>;
      doc.createElement = (tag: string) => {
        if (tag !== "canvas") return {};
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            clearRect() {},
            save() {},
            restore() {},
            fillText(text: string) {
              drawnText = text;
            },
            getImageData: (_x: number, _y: number, w: number, h: number) => ({
              data: new Uint8ClampedArray(w * h * 4),
            }),
          }),
        };
      };

      rasterizeSpecToMask({ kind: "initials", text: "🚀✨🔥" }, 16, 16);
      expect(drawnText).toBe("🚀✨");
    } finally {
      env.restore();
    }
  });
});

describe("initBayerTiles discovery, safe JSON parsing, and hover/focus teardown", () => {
  type Listener = (event: unknown) => void;

  function makeMockElement(options?: {
    dataset?: Record<string, string>;
    canvas?: HTMLCanvasElement | null;
    closestTrigger?: unknown;
    containedNodes?: Set<unknown>;
  }) {
    const listeners = new Map<string, Set<Listener>>();
    const el = {
      dataset: options?.dataset ?? {},
      querySelector: (selector: string) =>
        selector === "[data-bayer-tile-canvas]" ? options?.canvas ?? null : null,
      closest: () => options?.closestTrigger ?? null,
      contains: (node: unknown) =>
        node === el || (options?.containedNodes?.has(node) ?? false),
      addEventListener(type: string, fn: Listener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: Listener) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type: string, event: unknown = {}) {
        for (const fn of Array.from(listeners.get(type) ?? [])) {
          fn(event);
        }
      },
      listenerCount(type: string) {
        return listeners.get(type)?.size ?? 0;
      },
    };
    return el;
  }

  test("skips malformed JSON/invalid specs, binds mouse hover & focus on trigger, and cleans up idempotently", () => {
    const env = installMockBrowserEnv({ reducedMotion: true });
    try {
      const fakeValid = createFakeCanvas(28, 28);
      const fakeMalformed = createFakeCanvas(28, 28);
      const childNode = { id: "inner-label" };
      const triggerRow = makeMockElement({
        containedNodes: new Set([childNode]),
      });

      const validStage = makeMockElement({
        dataset: {
          bayerTile: JSON.stringify({ kind: "oracle", tint: "#C74634" }),
        },
        canvas: fakeValid.canvas,
        closestTrigger: triggerRow,
      });

      const malformedStage = makeMockElement({
        dataset: { bayerTile: "{not valid json" },
        canvas: fakeMalformed.canvas,
      });

      const invalidKindStage = makeMockElement({
        dataset: { bayerTile: JSON.stringify({ kind: "unknown", tint: "#fff" }) },
        canvas: fakeMalformed.canvas,
      });

      const missingCanvasStage = makeMockElement({
        dataset: {
          bayerTile: JSON.stringify({ kind: "tyrell", tint: "#9DBCF0" }),
        },
        canvas: null,
      });

      const mockRoot = {
        querySelectorAll: (selector: string) =>
          selector === "[data-bayer-tile-stage]"
            ? [malformedStage, invalidKindStage, missingCanvasStage, validStage]
            : [],
      } as unknown as ParentNode;

      const cleanup = initBayerTiles(mockRoot);
      const [sr, sg, sb] = deriveSpecularRgb([199, 70, 52]);
      const [hr, hg, hb] = brightenRgb([199, 70, 52], 0.25);
      const restPrefix = "rgba(199, 70, 52,";
      const hoverPrefix = `rgba(${hr}, ${hg}, ${hb},`;
      const specularPrefix = `rgba(${sr}, ${sg}, ${sb},`;

      // Valid stage rendered in brand color at rest; malformed stages untouched
      expect(fakeValid.rectCalls()).toBeGreaterThan(20);
      expect(
        fakeValid.fillStylesUsed.some((s) => s.startsWith(restPrefix))
      ).toBe(true);
      expect(fakeMalformed.rectCalls()).toBe(0);
      expect(triggerRow.listenerCount("pointerenter")).toBe(1);
      expect(triggerRow.listenerCount("pointerleave")).toBe(1);
      expect(triggerRow.listenerCount("focusin")).toBe(1);
      expect(triggerRow.listenerCount("focusout")).toBe(1);

      // Touch pointerenter does NOT activate hover brighten
      fakeValid.reset();
      triggerRow.dispatch("pointerenter", { pointerType: "touch" });
      expect(fakeValid.rectCalls()).toBe(0);

      // Mouse pointerenter brightens brand tint
      triggerRow.dispatch("pointerenter", { pointerType: "mouse" });
      expect(
        fakeValid.fillStylesUsed.some((s) => s.startsWith(hoverPrefix))
      ).toBe(true);

      // pointerleave returns to rest brand color
      fakeValid.reset();
      triggerRow.dispatch("pointerleave");
      expect(
        fakeValid.fillStylesUsed.some((s) => s.startsWith(restPrefix))
      ).toBe(true);
      expect(
        fakeValid.fillStylesUsed.every(
          (s) => s.startsWith(restPrefix) || s.startsWith(specularPrefix)
        )
      ).toBe(true);

      // focusin brightens brand tint; focusout to child inside trigger keeps it active
      fakeValid.reset();
      triggerRow.dispatch("focusin");
      expect(
        fakeValid.fillStylesUsed.some((s) => s.startsWith(hoverPrefix))
      ).toBe(true);

      fakeValid.reset();
      triggerRow.dispatch("focusout", { relatedTarget: childNode });
      expect(fakeValid.rectCalls()).toBe(0); // still active, no re-render to rest

      // focusout outside trigger returns to rest brand color
      triggerRow.dispatch("focusout", { relatedTarget: { id: "outside" } });
      expect(
        fakeValid.fillStylesUsed.some((s) => s.startsWith(restPrefix))
      ).toBe(true);
      expect(
        fakeValid.fillStylesUsed.every(
          (s) => s.startsWith(restPrefix) || s.startsWith(specularPrefix)
        )
      ).toBe(true);

      // Cleanup removes all listeners and destroys handles idempotently
      cleanup();
      cleanup();
      expect(triggerRow.listenerCount("pointerenter")).toBe(0);
      expect(triggerRow.listenerCount("pointerleave")).toBe(0);
      expect(triggerRow.listenerCount("focusin")).toBe(0);
      expect(triggerRow.listenerCount("focusout")).toBe(0);
      expect(env.roDisconnected()).toBe(1);
      expect(env.ioDisconnected()).toBe(1);
    } finally {
      env.restore();
    }
  });

  test("prefers explicit [data-bayer-tile-trigger] ancestor over closer a / .flat-archive-row", () => {
    const env = installMockBrowserEnv({ reducedMotion: true });
    try {
      const fake = createFakeCanvas(28, 28);
      const explicitTrigger = makeMockElement();
      const anchorTrigger = makeMockElement();

      const stage = {
        ...makeMockElement({
          dataset: {
            bayerTile: JSON.stringify({ kind: "oracle", tint: "#C74634" }),
          },
          canvas: fake.canvas,
        }),
        closest: (selector: string) => {
          if (selector === "[data-bayer-tile-trigger]") return explicitTrigger;
          if (selector === "a, .flat-archive-row") return anchorTrigger;
          return null;
        },
      };

      const mockRoot = {
        querySelectorAll: () => [stage],
      } as unknown as ParentNode;

      const cleanup = initBayerTiles(mockRoot);
      expect(explicitTrigger.listenerCount("pointerenter")).toBe(1);
      expect(anchorTrigger.listenerCount("pointerenter")).toBe(0);
      cleanup();
      expect(explicitTrigger.listenerCount("pointerenter")).toBe(0);
    } finally {
      env.restore();
    }
  });
});
