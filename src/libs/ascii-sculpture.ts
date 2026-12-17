/**
 * High-definition 3D orthographic ASCII renderer for an Ancient Roman Fluted Column
 * with real-time continuous 3D SDF morphing into sculptural brand/section/social forms
 * ("tyrell" 3D 5-spheres + 4-pointed star logo, "blog" 3D open book, "works" 3D open folder,
 * "x" 3D beveled hollow-beam X emblem, "github" 3D sculpted Octocat, "linkedin" 3D beveled
 * sky-blue plaque with raised cream `in` monogram).
 *
 * Pure Canvas 2D SDF raymarcher with zero runtime dependencies and zero per-frame
 * heap allocations: visible cells are bucketed into discrete palette/alpha levels
 * via an intrusive flat linked list so `ctx.fillStyle` changes at most once per
 * active bucket per frame.
 */

export type SculptureHighlight =
  | "pillar"
  | "blog"
  | "works"
  | "tyrell"
  | "x"
  | "github"
  | "linkedin"
  | null;

export type AsciiSculptureOptions = {
  /** <canvas> element to render the 3D ASCII column into. */
  canvas: HTMLCanvasElement;
  /** Hero container observed for visibility and pointer parallax. */
  container: HTMLElement;
  /** Start immediately on a specific 3D form (e.g., "blog" or "works") without morphing from the Roman pillar. */
  initialTarget?: SculptureHighlight;
  /** Optional cell grid density multiplier (default 1; e.g. 0.78 for finer HD glyphs in compact archive headers). */
  cellScale?: number;
  /** Optional orthographic zoom multiplier (default 1; e.g. 1.55 so compact Book/Folder fill ~80% of an archive header box). */
  zoom?: number;
  /** "glyph" draws monospace ASCII characters; "micro" draws pixel-aligned Bayer-dithered dot-matrix micro-glyphs for sharp icon-scale 3D stages (~44x36px). */
  renderMode?: "glyph" | "micro";
  /** Whether pointer drag-to-orbit listeners are attached to the canvas (default true). Set false for non-blocking icons inside links. */
  interactive?: boolean;
};

export type AsciiSculptureHandle = {
  /** Smoothly morphs the 3D sculpture and highlight wash for any target or back to the Roman pillar (`null` / `"pillar"`). */
  setHighlight: (target: SculptureHighlight) => void;
  /** Adds a bounded yaw angular-velocity impulse so hover/focus can trigger a crisp inertial 3D spin. */
  nudgeSpin: (yawVelocity?: number) => void;
  /** Idempotently tears down rAF, observers, and all event listeners. */
  destroy: () => void;
};

const RAMP = " .·:-=+*x#%@";
const RAMP_LAST = RAMP.length - 1;
const GLYPH_MIDDOT = 2; // '·'

const CELL_W = 5.4;
const CELL_H = 7.4;
const MICRO_CELL_SIZE = 2.3;
const BAYER_2X2 = [0, 2, 3, 1] as const;
const MAX_DPR = 2;
const FONT =
  '600 7.5px ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace';

// Classical 3/4 architectural orthographic camera defaults (~40° yaw, ~13.75° pitch)
const BASE_YAW = Math.PI * 0.22;
const BASE_PITCH = 0.24;
const CAM_DIST = 6.6;

// Auto-framing half-extents: encloses full pillar [-1.56, +1.52] + plinth corners even at ±0.58 rad pitch
const WORLD_HALF_H = 1.85;
const WORLD_HALF_W = 1.0;

// Continuous orbit motion, non-drag hover parallax, and click-and-drag inertia tuning
const TWO_PI = Math.PI * 2;
const STATIC_TIME = 0;
const MORPH_RATE = 8.0; // 1/s exponential morph convergence (~380-450ms silky transition)
const SHOWCASE_YAW_BASE = 0.16;
const SHOWCASE_YAW_SWAY = 0.14;
const SHOWCASE_PITCH = 0.14;

// Per-target front-3/4 showcase poses so each 3D emblem reads immediately without ever stalling edge-on
const SHOWCASE_YAW_X = 0.13;
const SHOWCASE_SWAY_X = 0.095;
const SHOWCASE_PITCH_X = 0.105;

const SHOWCASE_YAW_GITHUB = 0.12;
const SHOWCASE_SWAY_GITHUB = 0.105;
const SHOWCASE_PITCH_GITHUB = 0.11;

const SHOWCASE_YAW_LINKEDIN = 0.135;
const SHOWCASE_SWAY_LINKEDIN = 0.095;
const SHOWCASE_PITCH_LINKEDIN = 0.11;
const IDLE_YAW_SPEED = 0.24; // rad/s gentle continuous rotation
const MAX_ORBIT_PITCH = 0.58; // rad persistent vertical orbit clamp
const MIN_FINAL_PITCH = -0.45; // allows tilting gently upward to view capital underside
const MAX_FINAL_PITCH = 0.96; // elevated view over square abacus and stepped plinth
const HOVER_YAW_AMP = 0.14; // rad subtle non-drag horizontal cursor parallax
const HOVER_PITCH_AMP = 0.08; // rad subtle non-drag vertical cursor parallax
const DRAG_YAW_SENSITIVITY = 0.0085; // rad/px horizontal drag sensitivity
const DRAG_PITCH_SENSITIVITY = 0.0065; // rad/px vertical drag sensitivity
const MICRO_DRAG_YAW_SENSITIVITY = 0.014; // rad/px boosted yaw sensitivity for compact icon stages
const MICRO_DRAG_PITCH_SENSITIVITY = 0.011; // rad/px boosted pitch sensitivity for compact icon stages
const INERTIA_YAW_DAMPING = 5.2; // 1/s release momentum damping (yaw)
const INERTIA_PITCH_DAMPING = 5.8; // 1/s release momentum damping (pitch)
const MAX_INERTIA_VEL = 10.0; // rad/s cap against synthetic pointer spikes

// Tight bounding sphere enclosing the full Roman column (corners max r ≈ 1.78)
const BOUND_R = 1.92;
const BOUND_R_SQ = BOUND_R * BOUND_R;

// Raymarch configuration (0.70 step scale guarantees zero overstepping across deep flutes)
const MAX_STEPS = 44;
const STEP_SCALE = 0.7;
const HIT_EPS = 0.0036;
const NORMAL_EPS = 0.0024;

// Ground blueprint plane aligned flush with the bottom of the stepped Roman plinth
const GROUND_Y = -1.56;
const GRID_STEP = 0.34;

// Fluted shaft parameters: 16 crisp concave vertical flutes (acanaladuras)
const FLUTE_HALF_COUNT = 8;
const FLUTE_DEPTH = 0.032;

// Precomputed geometry for the 3D 5-spheres + 4-pointed star ("tyrell") logo
const LOGO_SPHERE_R = 0.215;
const LOGO_FLOAT_AMP = 0.025;
const STAR_CX = 0.56;
const STAR_CY = -0.64;
const STAR_R = 0.32;
const STAR_W = 0.092;
const STAR_H = 0.12;
const STAR_RIDGE_BEVEL = 0.018;
const STAR_NU = STAR_H * STAR_W;
const STAR_NV = STAR_H * (STAR_R - STAR_W);
const STAR_NZ = STAR_R * STAR_W;
const STAR_INV_LEN =
  1 / Math.sqrt(STAR_NU * STAR_NU + STAR_NV * STAR_NV + STAR_NZ * STAR_NZ);
const STAR_NX = STAR_NU * STAR_INV_LEN;
const STAR_NY = STAR_NV * STAR_INV_LEN;
const STAR_NZ_N = STAR_NZ * STAR_INV_LEN;
const STAR_D = STAR_R * STAR_W * STAR_H * STAR_INV_LEN;

// Precomputed presentation tilts for the 3D Open Book ("blog") and 3D Open Folder ("works")
const BOOK_TILT = 0.52;
const BOOK_COS = Math.cos(BOOK_TILT);
const BOOK_SIN = Math.sin(BOOK_TILT);

const FLAP_TILT = 0.25;
const FLAP_COS = Math.cos(FLAP_TILT);
const FLAP_SIN = Math.sin(FLAP_TILT);

// Zero-GC per-frame trig caches keyed by simulation time `t` so hot SDF steps avoid redundant trig
let tyrellCacheT = Number.NaN;
let tyFloat0 = 0;
let tyFloat1 = 0;
let tyFloat2 = 0;
let tyFloat3 = 0;
let tyFloat4 = 0;
let tyFloatStar = 0;

let bookCacheT = Number.NaN;
let bookFloatY = 0;
let bookPageWave = 0;

let folderCacheT = Number.NaN;
let folderFloatY = 0;
let folderC1 = Math.cos(0.35);
let folderS1 = Math.sin(0.35);
let folderC2 = 1;
let folderS2 = 0;
let folderC3 = Math.cos(-0.35);
let folderS3 = Math.sin(-0.35);

let xCacheT = Number.NaN;
let xFloatY = 0;

let githubCacheT = Number.NaN;
let githubFloatY = 0;
let githubTailWave = 0;

let linkedinCacheT = Number.NaN;
let linkedinFloatY = 0;

// Curated secondary atmospheric palette buckets (warm travertine cream #EEEEE2):
// - Primary buckets 0..1: ultra-faint blueprint ground dots (<= 0.05 max alpha).
// - Primary buckets 2..11: atmospheric stone shading (0.065..0.52) with crisp flute
//   ridge / bevel highlights peaking at 0.58 so the column complements foreground type.
// - Accent wash buckets (soft blend + full accent) enable smooth zero-GC lerping when
//   hovering "blog" (#4ade80), "works" (#60a5fa), "x" (#F6F6F2 -> #FFFFFF),
//   "github" (#a78bfa -> #c4b5fd + #EEEEE2 crests), or "linkedin" (#38bdf8 -> #7dd3fc
//   tile + high-contrast #EEEEE2 raised `in` monogram).
// - Luminous cream specular pop buckets (0.62..0.70) highlight the bright spherical
//   crests and beveled 4-pointed star ridges of "tyrell" & "github" in #EEEEE2.
const PRIMARY_ALPHAS = [
  0.028, 0.048, 0.065, 0.11, 0.16, 0.22, 0.28, 0.34, 0.4, 0.46, 0.52, 0.58,
] as const;
const ACCENT_ALPHAS = [0.22, 0.3, 0.38, 0.46, 0.53, 0.6] as const;
const BRIGHT_ACCENT_ALPHAS = [0.28, 0.36, 0.45, 0.54, 0.62, 0.68] as const;
const CREAM_SPEC_ALPHAS = [0.62, 0.66, 0.7] as const;
const PLATINUM_ALPHAS = [0.24, 0.33, 0.42, 0.51, 0.6, 0.68] as const;
const WHITE_SPEC_ALPHAS = [0.72, 0.78, 0.84] as const;
const MONOGRAM_CREAM_ALPHAS = [0.66, 0.74, 0.81, 0.88] as const;

const PRIMARY_BUCKETS = PRIMARY_ALPHAS.length; // 12
const ACCENT_BUCKETS = ACCENT_ALPHAS.length; // 6
const CREAM_SPEC_BUCKETS = CREAM_SPEC_ALPHAS.length; // 3
const WHITE_SPEC_BUCKETS = WHITE_SPEC_ALPHAS.length; // 3
const MONOGRAM_CREAM_BUCKETS = MONOGRAM_CREAM_ALPHAS.length; // 4

const BLOG_SOFT_OFFSET = PRIMARY_BUCKETS;
const BLOG_FULL_OFFSET = BLOG_SOFT_OFFSET + ACCENT_BUCKETS;
const WORKS_SOFT_OFFSET = BLOG_FULL_OFFSET + ACCENT_BUCKETS;
const WORKS_FULL_OFFSET = WORKS_SOFT_OFFSET + ACCENT_BUCKETS;
const CREAM_SPEC_OFFSET = WORKS_FULL_OFFSET + ACCENT_BUCKETS;
const X_PLATINUM_OFFSET = CREAM_SPEC_OFFSET + CREAM_SPEC_BUCKETS;
const X_WHITE_SPEC_OFFSET = X_PLATINUM_OFFSET + ACCENT_BUCKETS;
const GITHUB_SOFT_OFFSET = X_WHITE_SPEC_OFFSET + WHITE_SPEC_BUCKETS;
const GITHUB_DEEP_OFFSET = GITHUB_SOFT_OFFSET + ACCENT_BUCKETS;
const GITHUB_BRIGHT_OFFSET = GITHUB_DEEP_OFFSET + ACCENT_BUCKETS;
const LINKEDIN_SOFT_OFFSET = GITHUB_BRIGHT_OFFSET + ACCENT_BUCKETS;
const LINKEDIN_DEEP_OFFSET = LINKEDIN_SOFT_OFFSET + ACCENT_BUCKETS;
const LINKEDIN_BRIGHT_OFFSET = LINKEDIN_DEEP_OFFSET + ACCENT_BUCKETS;
const LINKEDIN_CREAM_OFFSET = LINKEDIN_BRIGHT_OFFSET + ACCENT_BUCKETS;
const TOTAL_BUCKETS = LINKEDIN_CREAM_OFFSET + MONOGRAM_CREAM_BUCKETS;

const BUCKET_STYLES: readonly string[] = [
  ...PRIMARY_ALPHAS.map((a) => `rgba(238, 238, 226, ${a.toFixed(3)})`),
  // Warm-to-emerald transitional blend (#9CE6B1) & full emerald (#4ade80)
  ...ACCENT_ALPHAS.map((a) => `rgba(156, 230, 177, ${a.toFixed(3)})`),
  ...ACCENT_ALPHAS.map((a) => `rgba(74, 222, 128, ${a.toFixed(3)})`),
  // Warm-to-sky transitional blend (#A7CAEE) & full sky (#60a5fa)
  ...ACCENT_ALPHAS.map((a) => `rgba(167, 202, 238, ${a.toFixed(3)})`),
  ...ACCENT_ALPHAS.map((a) => `rgba(96, 165, 250, ${a.toFixed(3)})`),
  // Luminous warm cream (#EEEEE2) specular pop for "tyrell" & "github" highlights
  ...CREAM_SPEC_ALPHAS.map((a) => `rgba(238, 238, 226, ${a.toFixed(3)})`),
  // "x": crisp platinum (#F6F6F2) & pure white (#FFFFFF) specular bevels
  ...PLATINUM_ALPHAS.map((a) => `rgba(246, 246, 242, ${a.toFixed(3)})`),
  ...WHITE_SPEC_ALPHAS.map((a) => `rgba(255, 255, 255, ${a.toFixed(3)})`),
  // "github": warm-lavender wash (#D9D2F0), sculpted violet (#a78bfa) & soft lavender (#c4b5fd)
  ...ACCENT_ALPHAS.map((a) => `rgba(217, 210, 240, ${a.toFixed(3)})`),
  ...ACCENT_ALPHAS.map((a) => `rgba(167, 139, 250, ${a.toFixed(3)})`),
  ...BRIGHT_ACCENT_ALPHAS.map((a) => `rgba(196, 181, 253, ${a.toFixed(3)})`),
  // "linkedin": warm-sky wash (#B0DCF2), deep sky (#38bdf8), bright sky (#7dd3fc) & raised cream `in` (#EEEEE2)
  ...ACCENT_ALPHAS.map((a) => `rgba(176, 220, 242, ${a.toFixed(3)})`),
  ...ACCENT_ALPHAS.map((a) => `rgba(56, 189, 248, ${a.toFixed(3)})`),
  ...BRIGHT_ACCENT_ALPHAS.map((a) => `rgba(125, 211, 252, ${a.toFixed(3)})`),
  ...MONOGRAM_CREAM_ALPHAS.map((a) => `rgba(238, 238, 226, ${a.toFixed(3)})`),
];

// Boosted-contrast palette for "micro" dot-matrix mode (~44x36 / ~48x38 icon stages on #111111)
// Compensates for the airy ~30-45% spatial duty cycle of Bayer dots & mini '+' crosses so the
// emerald Open Book ("blog") and sky-blue Open Folder + cream fanned cards ("works") pop crisply.
const MICRO_PRIMARY_ALPHAS = [
  0.04, 0.08, 0.16, 0.24, 0.34, 0.44, 0.54, 0.66, 0.76, 0.84, 0.92, 0.98,
] as const;
const MICRO_ACCENT_ALPHAS = [0.38, 0.5, 0.64, 0.76, 0.88, 0.98] as const;
const MICRO_CREAM_SPEC_ALPHAS = [0.88, 0.94, 1.0] as const;
const MICRO_MONOGRAM_CREAM_ALPHAS = [0.86, 0.92, 0.97, 1.0] as const;

const MICRO_BUCKET_STYLES: readonly string[] = [
  ...MICRO_PRIMARY_ALPHAS.map((a) => `rgba(238, 238, 226, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(156, 230, 177, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(74, 222, 128, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(167, 202, 238, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(96, 165, 250, ${a.toFixed(3)})`),
  ...MICRO_CREAM_SPEC_ALPHAS.map((a) => `rgba(238, 238, 226, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(246, 246, 242, ${a.toFixed(3)})`),
  ...MICRO_CREAM_SPEC_ALPHAS.map((a) => `rgba(255, 255, 255, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(217, 210, 240, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(167, 139, 250, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(196, 181, 253, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(176, 220, 242, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(56, 189, 248, ${a.toFixed(3)})`),
  ...MICRO_ACCENT_ALPHAS.map((a) => `rgba(125, 211, 252, ${a.toFixed(3)})`),
  ...MICRO_MONOGRAM_CREAM_ALPHAS.map(
    (a) => `rgba(238, 238, 226, ${a.toFixed(3)})`
  ),
];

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

/** Wraps an angle delta in radians into [-PI, +PI) for shortest-arc camera blending. */
function wrapAngle(rad: number): number {
  let a = (rad + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a - Math.PI;
}

/** Quadratic polynomial smooth minimum for architectural fillet transitions. */
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return (a < b ? a : b) - h * h * k * 0.25;
}

/** Quadratic polynomial smooth maximum for organic weathered stone subtraction. */
function smax(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return (a > b ? a : b) + h * h * k * 0.25;
}

/** Exact Euclidean SDF for an axis-aligned rounded/beveled box of outer half-extents (bx, by, bz). */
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
  const outside = Math.sqrt(ox * ox + oy * oy + oz * oz);
  const maxQ = qx > qy ? (qx > qz ? qx : qz) : qy > qz ? qy : qz;
  const inside = maxQ < 0 ? maxQ : 0;
  return outside + inside - r;
}

/** Exact Euclidean SDF for a vertical cylinder centered at y=0 with radius r and half-height h. */
function sdCylinder(rXZ: number, py: number, r: number, h: number): number {
  const dx = rXZ - r;
  const dy = Math.abs(py) - h;
  const ox = dx > 0 ? dx : 0;
  const oy = dy > 0 ? dy : 0;
  const inside = dx > dy ? dx : dy;
  return (inside < 0 ? inside : 0) + Math.sqrt(ox * ox + oy * oy);
}

/** Exact Euclidean SDF for a horizontal torus ring around the Y axis. */
function sdTorus(
  rXZ: number,
  py: number,
  majorR: number,
  minorR: number
): number {
  const qx = rXZ - majorR;
  return Math.sqrt(qx * qx + py * py) - minorR;
}

/** Exact Euclidean SDF for a vertical capped frustum/cone from -h (radius r1) to +h (radius r2). */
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
  const t = clamp01(
    ((k1x - rXZ) * k2x + (k1y - py) * k2y) / (k2x * k2x + k2y * k2y)
  );
  const cbx = rXZ - k1x + k2x * t;
  const cby = py - k1y + k2y * t;
  const s = cbx < 0 && cay < 0 ? -1 : 1;
  const d1 = cax * cax + cay * cay;
  const d2 = cbx * cbx + cby * cby;
  return s * Math.sqrt(d1 < d2 ? d1 : d2);
}

/**
 * Ancient Roman Fluted Column SDF (y in [-1.56, +1.52]):
 * - Stepped square plinth base (-1.56 .. -1.38)
 * - Attic molded base: lower torus, concave scotia waist, upper torus (-1.38 .. -1.16)
 * - 16-flute tapered shaft with classical entasis (-1.18 .. +1.10)
 * - Astragal necking collar + annulet ring (+1.10 .. +1.18)
 * - Flared Roman-Doric echinus cushion + square abacus slab (+1.18 .. +1.52)
 * - Organic ancient marble weathering (abacus corner fracture, plinth notch, stone patina)
 */
function sdRomanPillar(px: number, py: number, pz: number): number {
  const rXZ = Math.sqrt(px * px + pz * pz);

  // 1. Stepped Square Plinth Base (y: -1.56 to -1.38)
  let d = sdRoundBox(px, py + 1.5, pz, 0.6, 0.06, 0.6, 0.02);
  const plinthStep = sdRoundBox(px, py + 1.41, pz, 0.54, 0.035, 0.54, 0.016);
  if (plinthStep < d) d = plinthStep;

  // 2. Attic Molded Base (y: -1.38 to -1.16): lower torus + concave scotia + upper torus
  const lowerTorus = sdTorus(rXZ, py + 1.335, 0.455, 0.052);
  const scotiaT = clamp((py + 1.265) / 0.085, -1, 1);
  const scotiaR = 0.402 + 0.045 * scotiaT * scotiaT;
  const scotia = sdCylinder(rXZ, py + 1.265, scotiaR, 0.085);
  const upperTorus = sdTorus(rXZ, py + 1.195, 0.405, 0.038);

  let attic = smin(lowerTorus, scotia, 0.015);
  attic = smin(attic, upperTorus, 0.015);
  d = smin(d, attic, 0.012);

  // 3. Fluted Tapered Shaft (y: -1.18 to +1.10) with classical entasis and 16 flutes
  const shaftT = clamp01((py + 1.18) * (1 / 2.28));
  const entasis = 4 * shaftT * (1 - shaftT) * (1.2 - 0.4 * shaftT) * 0.015;
  let shaftR = 0.382 - 0.056 * shaftT + entasis;

  const fluteMask = smoothstep(-1.14, -1.03, py) * smoothstep(1.08, 0.97, py);
  if (fluteMask > 0.001 && rXZ > 0.001) {
    const angle = Math.atan2(pz, px);
    const s = Math.sin(angle * FLUTE_HALF_COUNT);
    // Narrow smoothly-rounded arris ridge (s≈0 -> 0) and concave scalloped flute (|s|=1 -> 1)
    const scallop = (Math.sqrt(s * s + 0.025) - 0.15811388) * 1.170537;
    shaftR -= FLUTE_DEPTH * fluteMask * scallop;
  }

  const shaft = sdCylinder(rXZ, py + 0.04, shaftR, 1.14);
  d = smin(d, shaft, 0.02);

  // 4. Necking Collar / Astragal + Annulet Ring (y: +1.10 to +1.18)
  const astragal = sdTorus(rXZ, py - 1.12, 0.342, 0.033);
  const annulet = sdTorus(rXZ, py - 1.175, 0.365, 0.025);
  const collarCore = sdCylinder(rXZ, py - 1.14, 0.342, 0.065);
  let collar = astragal < annulet ? astragal : annulet;
  if (collarCore < collar) collar = collarCore;
  d = smin(d, collar, 0.015);

  // 5. Classical Capital (y: +1.18 to +1.52): flared echinus cushion + square abacus slab
  const echinusCone = sdCappedCone(rXZ, py - 1.285, 0.105, 0.345, 0.545);
  const echinusRim = sdTorus(rXZ, py - 1.345, 0.485, 0.055);
  const echinus = smin(echinusCone, echinusRim, 0.04);
  const abacus = sdRoundBox(px, py - 1.45, pz, 0.57, 0.068, 0.57, 0.022);
  const capital = smin(echinus, abacus, 0.012);
  d = smin(d, capital, 0.014);

  // 6. Subtle Ancient Stone Character: weathered abacus corner fracture, plinth notch & shaft graze
  // Only evaluate localized chips near their regions to keep the hot loop lean
  if (py > 1.29 && px > 0.25 && pz > 0.25) {
    const cx1 = px - 0.56;
    const cy1 = py - 1.525;
    const cz1 = pz - 0.56;
    const chip1 = Math.sqrt(cx1 * cx1 + cy1 * cy1 + cz1 * cz1) - 0.155;

    const cx2 = px - 0.46;
    const cy2 = py - 1.535;
    const cz2 = pz - 0.58;
    const chip2 = Math.sqrt(cx2 * cx2 + cy2 * cy2 + cz2 * cz2) - 0.095;

    d = smax(d, -(chip1 < chip2 ? chip1 : chip2), 0.016);
  } else if (py < -1.38 && px < -0.4) {
    const plinthNotch = sdRoundBox(
      px + 0.615,
      py + 1.495,
      pz - 0.24,
      0.062,
      0.055,
      0.082,
      0.022
    );
    d = smax(d, -plinthNotch, 0.014);
  } else if (py > -0.42 && py < -0.02 && px > 0.2) {
    const sx = px - 0.38;
    const sy = py + 0.22;
    const sz = pz + 0.14;
    const shaftChip = Math.sqrt(sx * sx + sy * sy * 0.65 + sz * sz) - 0.068;
    d = smax(d, -shaftChip, 0.012);
  }

  // Ultra-subtle deterministic travertine stone surface micro-variation
  const patina =
    (Math.sin(px * 7.3 + py * 5.1) * Math.cos(pz * 6.7 - py * 4.3) +
      Math.sin(py * 12.6 + px * 3.9 - pz * 4.1) * 0.4) *
    0.0028;

  return d + patina;
}

/**
 * 3D 5-Spheres (3-over-2 constellation) + Sculpted 4-Pointed Sparkle Star SDF ("tyrell"):
 * - Top row (y = +0.52): (-0.56, +0.52, 0), (0, +0.52, 0), (+0.56, +0.52, 0), r = 0.215
 * - Mid row (y = -0.02): (-0.28, -0.02, 0), (+0.28, -0.02, 0), r = 0.215
 * - Bottom-right 4-pointed 3D faceted star (✦) at (+0.56, -0.64, 0) with crisp beveled
 *   front/back ridges formed by the exact 8-fold symmetric union of two beveled octahedra.
 */
function sdTyrellLogo(px: number, py: number, pz: number, t: number): number {
  if (t !== tyrellCacheT) {
    tyrellCacheT = t;
    if (t === 0) {
      tyFloat0 = 0;
      tyFloat1 = 0;
      tyFloat2 = 0;
      tyFloat3 = 0;
      tyFloat4 = 0;
      tyFloatStar = 0;
    } else {
      const t2 = t * 2;
      tyFloat0 = Math.sin(t2) * LOGO_FLOAT_AMP;
      tyFloat1 = Math.sin(t2 + 1.2) * LOGO_FLOAT_AMP;
      tyFloat2 = Math.sin(t2 + 2.4) * LOGO_FLOAT_AMP;
      tyFloat3 = Math.sin(t2 + 0.7) * LOGO_FLOAT_AMP;
      tyFloat4 = Math.sin(t2 + 1.9) * LOGO_FLOAT_AMP;
      tyFloatStar = Math.sin(t2 + 3.1) * LOGO_FLOAT_AMP;
    }
  }

  const pzSq = pz * pz;

  // Top row: 3 volumetric spheres at y = +0.52
  const dx0 = px + 0.56;
  const dy0 = py - (0.52 + tyFloat0);
  let d = Math.sqrt(dx0 * dx0 + dy0 * dy0 + pzSq) - LOGO_SPHERE_R;

  const dy1 = py - (0.52 + tyFloat1);
  const s1 = Math.sqrt(px * px + dy1 * dy1 + pzSq) - LOGO_SPHERE_R;
  if (s1 < d) d = s1;

  const dx2 = px - 0.56;
  const dy2 = py - (0.52 + tyFloat2);
  const s2 = Math.sqrt(dx2 * dx2 + dy2 * dy2 + pzSq) - LOGO_SPHERE_R;
  if (s2 < d) d = s2;

  // Mid row: 2 volumetric spheres at y = -0.02
  const dx3 = px + 0.28;
  const dy3 = py - (-0.02 + tyFloat3);
  const s3 = Math.sqrt(dx3 * dx3 + dy3 * dy3 + pzSq) - LOGO_SPHERE_R;
  if (s3 < d) d = s3;

  const dx4 = px - 0.28;
  const dy4 = py - (-0.02 + tyFloat4);
  const s4 = Math.sqrt(dx4 * dx4 + dy4 * dy4 + pzSq) - LOGO_SPHERE_R;
  if (s4 < d) d = s4;

  // Bottom-right sculpted 4-pointed 3D sparkle star (✦) with crisp beveled front/back ridges
  const sx = Math.abs(px - STAR_CX);
  const sy = Math.abs(py - (STAR_CY + tyFloatStar));
  const sz = Math.abs(pz);
  const u = sx > sy ? sx : sy;
  const v = sx > sy ? sy : sx;
  const vBevel =
    Math.sqrt(v * v + STAR_RIDGE_BEVEL * STAR_RIDGE_BEVEL) - STAR_RIDGE_BEVEL;
  const dStar = STAR_NX * u + STAR_NY * vBevel + STAR_NZ_N * sz - STAR_D;
  if (dStar < d) d = dStar;

  return d;
}

/**
 * 3D Open Hardcover Book SDF ("blog"):
 * - Gently pitched forward so both gull-wing arched pages and the central spine gutter read clearly
 * - Layered page block, wider hardcover boards underneath, rounded central spine, and a subtle
 *   curling page sheet lifting above the right wing
 */
function sdOpenBook(px: number, py: number, pz: number, t: number): number {
  if (t !== bookCacheT) {
    bookCacheT = t;
    bookFloatY = t === 0 ? 0 : Math.sin(t * 1.75) * 0.032;
    bookPageWave = t === 0 ? 0 : Math.sin(t * 2.1) * 0.026;
  }

  const fy = py - bookFloatY;

  // Pitch book forward toward viewer so both the gull-wing arch and open spread read unmistakably
  const bx = px;
  const bl = fy * BOOK_COS - pz * BOOK_SIN;
  const bn = fy * BOOK_SIN + pz * BOOK_COS;

  const ax = Math.abs(bx);
  const u = clamp01(ax * (1 / 0.8));

  // Expressive gull-wing arched page profile dipping sharply into the central spine crease
  const arch =
    0.2 * Math.sin(u * Math.PI * 0.94) -
    0.1 * (1 - smoothstep(0.0, 0.25, u));
  const gutterDip = (1 - smoothstep(0.0, 0.095, ax)) * 0.032;

  // Stacked paper block with crisp edge striations near the fore-edge and top/bottom edges
  const dn = bn - (arch - gutterDip);
  let leafGroove = 0;
  if (dn > -0.11 && dn < 0.11 && (ax > 0.66 || Math.abs(bl) > 0.48)) {
    const edgeMask =
      smoothstep(0.66, 0.8, ax) + smoothstep(0.48, 0.56, Math.abs(bl));
    leafGroove =
      Math.sin(dn * 90) * 0.0045 * (edgeMask < 1 ? edgeMask : 1);
  }

  const pages =
    sdRoundBox(ax - 0.4, bl, dn, 0.4, 0.56, 0.075, 0.018) * 0.84 + leafGroove;

  // Slightly wider hardcover boards framing the book beneath the page block
  const coverN = arch * 0.48 - 0.112;
  const cover =
    sdRoundBox(ax - 0.435, bl, bn - coverN, 0.435, 0.615, 0.026, 0.012) * 0.88;

  // Rounded central spine cylinder running along bx = 0
  const spineDZ = bn + 0.165;
  const spineR = Math.sqrt(bx * bx + spineDZ * spineDZ);
  const spine = sdCylinder(spineR, bl, 0.072, 0.615);

  let d = smin(pages, cover, 0.016);
  d = smin(d, spine, 0.02);

  // Subtle curling page sheet lifting gently above the right wing (pruned on left half)
  if (bx > -0.06 && bn > arch - 0.08) {
    const uR = clamp01(bx * (1 / 0.72));
    const liftN =
      arch +
      0.085 +
      (0.16 + bookPageWave) *
        Math.sin(uR * Math.PI * 0.78) *
        smoothstep(0.04, 0.28, uR);
    const turnPage =
      sdRoundBox(bx - 0.38, bl, bn - liftN, 0.34, 0.52, 0.015, 0.007) * 0.8;
    if (turnPage < d) d = turnPage;
  }

  return d;
}

/**
 * 3D Open Folder with 3 Fanned Preview Cards SDF ("works"):
 * - Architectural back plate + crisp top-left folder tab
 * - Forward-tilted gently contoured front flap creating an open 3D pocket
 * - 3 clearly separated, layered 3D preview cards fanning upward out of the top
 */
function sdOpenFolder(px: number, py: number, pz: number, t: number): number {
  if (t !== folderCacheT) {
    folderCacheT = t;
    folderFloatY = t === 0 ? 0 : Math.sin(t * 1.85 + 0.7) * 0.03;
    const sway = t === 0 ? 0 : Math.sin(t * 1.6) * 0.024;
    const a1 = 0.35 + sway;
    const a2 = sway * 0.35;
    const a3 = -0.35 - sway;
    folderC1 = Math.cos(a1);
    folderS1 = Math.sin(a1);
    folderC2 = Math.cos(a2);
    folderS2 = Math.sin(a2);
    folderC3 = Math.cos(a3);
    folderS3 = Math.sin(a3);
  }

  const fy = py - folderFloatY;

  // 1. Back plate + flush top-left folder tab (sits proudly at far top-left)
  const backPlate = sdRoundBox(
    px,
    fy + 0.24,
    pz + 0.12,
    0.7,
    0.42,
    0.04,
    0.024
  );
  const tab = sdRoundBox(
    px + 0.44,
    fy - 0.25,
    pz + 0.12,
    0.26,
    0.095,
    0.04,
    0.022
  );
  let d = smin(backPlate, tab, 0.026);

  // 2. Unified rounded bottom hinge
  const baseHinge = sdRoundBox(
    px,
    fy + 0.64,
    pz + 0.01,
    0.69,
    0.044,
    0.13,
    0.026
  );
  d = smin(d, baseHinge, 0.024);

  // 3. Forward-tilted front flap with subtle sculptural bow for rich orthographic 3D shading
  const hy = fy + 0.64;
  const hz = pz - 0.11;
  const flapY = hy * FLAP_COS + hz * FLAP_SIN;
  const flapZ = -hy * FLAP_SIN + hz * FLAP_COS;
  const xNorm = clamp(px * (1 / 0.72), -1, 1);
  const flapBow = 0.034 * (1 - xNorm * xNorm);
  const frontFlap =
    sdRoundBox(px, flapY - 0.35, flapZ - flapBow, 0.72, 0.35, 0.04, 0.026) *
    0.92;
  d = smin(d, frontFlap, 0.022);

  // 4. Three distinct layered 3D preview cards fanning cleanly out of the folder pocket
  // Left fanned card (z = -0.025, angled left with clear gap from center card)
  const lx1 = px + 0.35;
  const ly1 = fy - 0.26;
  const card1 = sdRoundBox(
    lx1 * folderC1 + ly1 * folderS1,
    -lx1 * folderS1 + ly1 * folderC1,
    pz + 0.025,
    0.185,
    0.37,
    0.022,
    0.016
  );
  if (card1 < d) d = card1;

  // Center fanned card (z = +0.03, proudest peak at y ≈ +0.76)
  const ly2 = fy - 0.38;
  const card2 = sdRoundBox(
    px * folderC2 + ly2 * folderS2,
    -px * folderS2 + ly2 * folderC2,
    pz - 0.03,
    0.19,
    0.39,
    0.022,
    0.016
  );
  if (card2 < d) d = card2;

  // Right fanned card (z = +0.085, angled right with clear gap from center card)
  const lx3 = px - 0.35;
  const ly3 = fy - 0.25;
  const card3 = sdRoundBox(
    lx3 * folderC3 + ly3 * folderS3,
    -lx3 * folderS3 + ly3 * folderC3,
    pz - 0.085,
    0.185,
    0.37,
    0.022,
    0.016
  );
  if (card3 < d) d = card3;

  return d;
}

/**
 * Zero-GC hit classifier identifying the 3 fanned preview cards inside `sdOpenFolder`
 * so micro-mode renders them in bright warm cream (#EEEEE2) against the sky-blue folder body.
 * Relies on `folderFloatY` and `folderC1..S3` already cached by `sdOpenFolder` for `frameTime`.
 */
function isFolderCardHit(px: number, py: number, pz: number): boolean {
  const fy = py - folderFloatY;
  if (fy < -0.14) return false;

  const lx1 = px + 0.35;
  const ly1 = fy - 0.26;
  if (
    sdRoundBox(
      lx1 * folderC1 + ly1 * folderS1,
      -lx1 * folderS1 + ly1 * folderC1,
      pz + 0.025,
      0.185,
      0.37,
      0.022,
      0.016
    ) < 0.018
  ) {
    return true;
  }

  const ly2 = fy - 0.38;
  if (
    sdRoundBox(
      px * folderC2 + ly2 * folderS2,
      -px * folderS2 + ly2 * folderC2,
      pz - 0.03,
      0.19,
      0.39,
      0.022,
      0.016
    ) < 0.018
  ) {
    return true;
  }

  const lx3 = px - 0.35;
  const ly3 = fy - 0.25;
  return (
    sdRoundBox(
      lx3 * folderC3 + ly3 * folderS3,
      -lx3 * folderS3 + ly3 * folderC3,
      pz - 0.085,
      0.185,
      0.37,
      0.022,
      0.016
    ) < 0.018
  );
}

/** Exact 2D Euclidean SDF for an axis-aligned rounded rectangle of half-extents (bx, by) and corner radius r. */
function sdBox2D(
  px: number,
  py: number,
  bx: number,
  by: number,
  r: number
): number {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  const maxIn = qx > qy ? qx : qy;
  return Math.sqrt(ox * ox + oy * oy) + (maxIn < 0 ? maxIn : 0) - r;
}

/**
 * Exact 2D Euclidean SDF for a centrally-symmetric parallelogram with horizontal top/bottom caps:
 * `{ (x, y) : |y| <= he  and  |x - (sk / he) * y| <= wi }`.
 */
function sdParallelogram2D(
  px: number,
  py: number,
  wi: number,
  he: number,
  sk: number
): number {
  const e2 = sk * sk + he * he;

  // Top horizontal segment [(sk - wi, +he), (sk + wi, +he)]
  const dxT = Math.abs(px - sk) - wi;
  const oxT = dxT > 0 ? dxT : 0;
  const dyT = py - he;
  let d2 = oxT * oxT + dyT * dyT;

  // Bottom horizontal segment [(-sk - wi, -he), (-sk + wi, -he)]
  const dxB = Math.abs(px + sk) - wi;
  const oxB = dxB > 0 ? dxB : 0;
  const dyB = py + he;
  const dB2 = oxB * oxB + dyB * dyB;
  if (dB2 < d2) d2 = dB2;

  // Right slanted segment [(-sk + wi, -he), (sk + wi, +he)]
  const rx = px - wi;
  const tR = clamp((rx * sk + py * he) / e2, -1, 1);
  const drx = rx - sk * tR;
  const dry = py - he * tR;
  const dR2 = drx * drx + dry * dry;
  if (dR2 < d2) d2 = dR2;

  // Left slanted segment [(-sk - wi, -he), (sk - wi, +he)]
  const lx = px + wi;
  const tL = clamp((lx * sk + py * he) / e2, -1, 1);
  const dlx = lx - sk * tL;
  const dly = py - he * tL;
  const dL2 = dlx * dlx + dly * dly;
  if (dL2 < d2) d2 = dL2;

  const inside =
    Math.abs(py) <= he && Math.abs(px * he - py * sk) <= wi * he;
  return (inside ? -1 : 1) * Math.sqrt(d2);
}

/** Exact 2D Euclidean SDF for an arbitrary triangle `(x0, y0) - (x1, y1) - (x2, y2)`. */
function sdTriangle2D(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const e0x = x1 - x0;
  const e0y = y1 - y0;
  const e1x = x2 - x1;
  const e1y = y2 - y1;
  const e2x = x0 - x2;
  const e2y = y0 - y2;

  const v0x = px - x0;
  const v0y = py - y0;
  const v1x = px - x1;
  const v1y = py - y1;
  const v2x = px - x2;
  const v2y = py - y2;

  const t0 = clamp01((v0x * e0x + v0y * e0y) / (e0x * e0x + e0y * e0y));
  const pq0x = v0x - e0x * t0;
  const pq0y = v0y - e0y * t0;

  const t1 = clamp01((v1x * e1x + v1y * e1y) / (e1x * e1x + e1y * e1y));
  const pq1x = v1x - e1x * t1;
  const pq1y = v1y - e1y * t1;

  const t2 = clamp01((v2x * e2x + v2y * e2y) / (e2x * e2x + e2y * e2y));
  const pq2x = v2x - e2x * t2;
  const pq2y = v2y - e2y * t2;

  const sgn = e0x * e2y - e0y * e2x >= 0 ? 1 : -1;

  let d2 = pq0x * pq0x + pq0y * pq0y;
  const d1 = pq1x * pq1x + pq1y * pq1y;
  if (d1 < d2) d2 = d1;
  const d3 = pq2x * pq2x + pq2y * pq2y;
  if (d3 < d2) d2 = d3;

  const c0 = sgn * (v0x * e0y - v0y * e0x);
  const c1 = sgn * (v1x * e1y - v1y * e1x);
  const c2 = sgn * (v2x * e2y - v2y * e2x);
  const minC = c0 < c1 ? (c0 < c2 ? c0 : c2) : c1 < c2 ? c1 : c2;

  return (minC >= 0 ? -1 : 1) * Math.sqrt(d2);
}

/** Exact 3D rounded/beveled Z-extrusion of a 2D SDF `d2` with outer half-depth `halfDepth` and bevel radius `bevelR`. */
function opExtrudeRound(
  d2: number,
  pz: number,
  halfDepth: number,
  bevelR: number
): number {
  const dx = d2 + bevelR;
  const dz = Math.abs(pz) - halfDepth + bevelR;
  const ox = dx > 0 ? dx : 0;
  const oz = dz > 0 ? dz : 0;
  const maxIn = dx > dz ? dx : dz;
  return Math.sqrt(ox * ox + oz * oz) + (maxIn < 0 ? maxIn : 0) - bevelR;
}

/** Singularity-free Lipschitz-1 3D ellipsoid SDF bound with exact analytical surface normals. */
function sdEllipsoidBound(
  px: number,
  py: number,
  pz: number,
  rx: number,
  ry: number,
  rz: number
): number {
  const nx = px / rx;
  const ny = py / ry;
  const nz = pz / rz;
  const rMin = rx < ry ? (rx < rz ? rx : rz) : ry < rz ? ry : rz;
  return rMin * (Math.sqrt(nx * nx + ny * ny + nz * nz) - 1);
}

/** 3D tapered capsule SDF between endpoints `(ax, ay, az)` and `(bx, by, bz)` with radii `ra -> rb`. */
function sdTaperedCapsule3D(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  ra: number,
  rb: number
): number {
  const pax = px - ax;
  const pay = py - ay;
  const paz = pz - az;
  const bax = bx - ax;
  const bay = by - ay;
  const baz = bz - az;
  const denom = bax * bax + bay * bay + baz * baz;
  const t =
    denom > 0 ? clamp01((pax * bax + pay * bay + paz * baz) / denom) : 0;
  const dx = pax - bax * t;
  const dy = pay - bay * t;
  const dz = paz - baz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - (ra + (rb - ra) * t);
}

/**
 * 3D Extruded & Pillowed Iconic X Mark SDF ("x"):
 * - Hollow double-beam TL -> BR diagonal frame with an open diagonal through-slot
 * - Crisp solid TR -> BL crossing bar sitting slightly recessed in Z so the double-beam
 *   rails bridge cleanly across the intersection in 3D relief
 * - Sharp negative-space wedges at top, bottom, left, and right
 */
export function sdXLogo(
  px: number,
  py: number,
  pz: number,
  t = 0
): number {
  if (t !== xCacheT) {
    xCacheT = t;
    xFloatY = t === 0 ? 0 : Math.sin(t * 1.8 + 0.3) * 0.028;
  }

  const fy = py - xFloatY;

  // 1. Hollow TL -> BR double-beam frame (closed horizontal end-caps + open inner slot)
  const d2Outer = sdParallelogram2D(px, fy, 0.32, 0.86, -0.56);
  const d2Slot = sdParallelogram2D(px, fy, 0.158, 0.715, -0.466);
  const d2Double = smax(d2Outer, -d2Slot, 0.016);
  const crownDouble = 0.026 * smoothstep(0, 0.085, -d2Double);
  const d3Double = opExtrudeRound(d2Double, pz, 0.138 + crownDouble, 0.036);

  // 2. Solid TR -> BL crossing bar (recessed slightly so double-beam rails cast 3D bridge relief)
  const d2Cross = sdParallelogram2D(px, fy, 0.148, 0.86, 0.68);
  const crownCross = 0.024 * smoothstep(0, 0.1, -d2Cross);
  const d3Cross = opExtrudeRound(d2Cross, pz, 0.106 + crownCross, 0.034);

  return smin(d3Double, d3Cross, 0.016) * 0.92;
}

/**
 * 3D Sculpted Octocat Silhouette SDF ("github"):
 * - Plump 3D pillowed squircle-ellipsoid head dome with full cheeks
 * - Twin pointed 3D cat ears with a deep open valley between them
 * - Sculpted neck pinch widening into rounded shoulders/torso
 * - Iconic S-curved 3D tubular tentacle tail curling out on the bottom-left
 */
export function sdGitHubLogo(
  px: number,
  py: number,
  pz: number,
  t = 0
): number {
  if (t !== githubCacheT) {
    githubCacheT = t;
    githubFloatY = t === 0 ? 0 : Math.sin(t * 1.72 + 0.9) * 0.028;
    githubTailWave = t === 0 ? 0 : Math.sin(t * 2.25) * 0.022;
  }

  const fy = py - githubFloatY;
  // Subtle +0.10 horizontal offset balances visual mass with the asymmetric left tail
  const hx = px - 0.1;

  // 1. Seamless convex squircle-dome Octocat head (ellipsoid + rounded cushion blend)
  const headEllip = sdEllipsoidBound(hx, fy - 0.16, pz, 0.64, 0.45, 0.28);
  const headSquircle = sdRoundBox(hx, fy - 0.15, pz, 0.61, 0.43, 0.25, 0.23);
  let d = headEllip * 0.56 + headSquircle * 0.44;

  // 2. Twin pointed 3D cat ears (mirrored across hx = 0) with clear central valley
  const ax = Math.abs(hx);
  if (fy > 0.22) {
    const d2Ear =
      sdTriangle2D(ax, fy, 0.17, 0.48, 0.59, 0.31, 0.5, 0.88) - 0.022;
    const earHalfZ = 0.14 - 0.075 * clamp01((fy - 0.4) * 2.1);
    const earCrown = 0.018 * smoothstep(0, 0.07, -d2Ear);
    const d3Ear = opExtrudeRound(d2Ear, pz, earHalfZ + earCrown, 0.032) * 0.92;
    d = smin(d, d3Ear, 0.038);
  }

  // 3. Sculpted neck widening into rounded flat-bottomed shoulders/torso
  if (fy < 0.04) {
    const ty = clamp01((-0.12 - fy) * (1 / 0.72));
    const torsoHalfW =
      0.27 + 0.145 * Math.sin(Math.min(1, ty * 1.25) * Math.PI * 0.5);
    const torso =
      sdRoundBox(hx, fy + 0.49, pz, torsoHalfW, 0.35, 0.215, 0.145) * 0.9;
    d = smin(d, torso, 0.085);
  }

  // 4. S-curved 3D tubular tentacle tail curling out to the bottom-left
  if (px < 0.08 && fy < 0.05) {
    const w = githubTailWave;
    const y1 = -0.61 + w * 0.4;
    const y2 = -0.34 + w * 0.8;
    const y3 = -0.29 + w;

    const seg1 = sdTaperedCapsule3D(
      px,
      fy,
      pz,
      -0.2,
      -0.59,
      0.03,
      -0.53,
      y1,
      0.05,
      0.1,
      0.094
    );
    const seg2 = sdTaperedCapsule3D(
      px,
      fy,
      pz,
      -0.53,
      y1,
      0.05,
      -0.71,
      y2,
      0.07,
      0.094,
      0.086
    );
    const seg3 = sdTaperedCapsule3D(
      px,
      fy,
      pz,
      -0.71,
      y2,
      0.07,
      -0.88,
      y3,
      0.06,
      0.086,
      0.072
    );
    const tail = smin(seg1, smin(seg2, seg3, 0.032), 0.032);
    d = smin(d, tail, 0.045);
  }

  return d;
}

/** Evaluates the raised 3D `in` monogram SDF in local `(px, fy, pz)` coordinates. */
function sdLinkedInGlyphsLocal(px: number, fy: number, pz: number): number {
  // 1. 'i' circular dot
  const dxDot = px + 0.44;
  const dyDot = fy - 0.4;
  const d2Dot = Math.sqrt(dxDot * dxDot + dyDot * dyDot) - 0.125;

  // 2. 'i' vertical stem (separated cleanly below the dot)
  const d2IStem = sdBox2D(px + 0.44, fy + 0.1975, 0.115, 0.3225, 0.028);

  // 3. 'n' left vertical stem
  const d2NStem = sdBox2D(px + 0.035, fy + 0.1975, 0.11, 0.3225, 0.028);

  // 4. 'n' inverted-U arch + right vertical leg with wide open inner counter
  const ux = Math.abs(px - 0.22);
  let d2Arch: number;
  if (fy >= -0.19) {
    const dyA = fy + 0.19;
    d2Arch = Math.abs(Math.sqrt(ux * ux + dyA * dyA) - 0.25) - 0.105;
  } else {
    const qx = Math.abs(ux - 0.25) - (0.105 - 0.028);
    const qy = -0.492 - fy;
    const ox = qx > 0 ? qx : 0;
    const oy = qy > 0 ? qy : 0;
    const maxIn = qx > qy ? qx : qy;
    d2Arch = Math.sqrt(ox * ox + oy * oy) + (maxIn < 0 ? maxIn : 0) - 0.028;
  }

  const d2N = smin(d2NStem, d2Arch, 0.016);
  const d2In = d2Dot < d2IStem ? (d2Dot < d2N ? d2Dot : d2N) : d2IStem < d2N ? d2IStem : d2N;

  const glyphCrown = 0.018 * smoothstep(0, 0.06, -d2In);
  return opExtrudeRound(d2In, pz - 0.175, 0.096 + glyphCrown, 0.026) * 0.92;
}

/**
 * 3D Beveled Rounded-Square LinkedIn Emblem SDF ("linkedin"):
 * - Pillowed & beveled rounded-square 3D plaque (`[-0.82, +0.82]^2`, corner radius `0.21`)
 * - Prominently raised 3D `in` monogram protruding `+0.10` proud of the front plaque face
 *   with crisp separation under the `i` dot, between `i` and `n`, and inside the open `n` counter
 */
export function sdLinkedInLogo(
  px: number,
  py: number,
  pz: number,
  t = 0
): number {
  if (t !== linkedinCacheT) {
    linkedinCacheT = t;
    linkedinFloatY = t === 0 ? 0 : Math.sin(t * 1.78 + 1.5) * 0.028;
  }

  const fy = py - linkedinFloatY;

  const d2Tile = sdBox2D(px, fy, 0.82, 0.82, 0.21);
  const rNorm2 = (px * px + fy * fy) * (1 / (0.82 * 0.82));
  const tileCrown = 0.072 * clamp01(1 - 0.55 * rNorm2);
  const d3Tile = opExtrudeRound(d2Tile, pz, 0.105 + tileCrown, 0.054) * 0.88;

  const d3Glyphs = sdLinkedInGlyphsLocal(px, fy, pz);
  return smin(d3Tile, d3Glyphs, 0.012);
}

/**
 * Zero-GC secondary material classifier identifying the raised 3D `in` monogram
 * on the front of `sdLinkedInLogo` so it renders in high-contrast warm cream (#EEEEE2)
 * against the sky-blue (#38bdf8 / #7dd3fc) beveled plaque.
 */
export function isLinkedInGlyphHit(
  px: number,
  py: number,
  pz: number,
  t?: number
): boolean {
  if (t !== undefined && t !== linkedinCacheT) {
    linkedinCacheT = t;
    linkedinFloatY = t === 0 ? 0 : Math.sin(t * 1.78 + 1.5) * 0.028;
  }
  const fy = py - linkedinFloatY;
  if (pz < 0.145 || Math.abs(px) > 0.64 || Math.abs(fy) > 0.58) {
    return false;
  }
  return sdLinkedInGlyphsLocal(px, fy, pz) < 0.018;
}

/** Pure 3D SDF evaluator for any named `SculptureHighlight` target (`null` / `"pillar"` -> Roman column). */
export function sampleSculptureTarget(
  target: SculptureHighlight,
  px: number,
  py: number,
  pz: number,
  t = 0
): number {
  switch (target) {
    case "tyrell":
      return sdTyrellLogo(px, py, pz, t);
    case "blog":
      return sdOpenBook(px, py, pz, t);
    case "works":
      return sdOpenFolder(px, py, pz, t);
    case "x":
      return sdXLogo(px, py, pz, t);
    case "github":
      return sdGitHubLogo(px, py, pz, t);
    case "linkedin":
      return sdLinkedInLogo(px, py, pz, t);
    case "pillar":
    case null:
      return sdRomanPillar(px, py, pz);
  }
}

/**
 * Pure 3D morph field sampler matching the raymarcher's smoothstep-weighted interpolation
 * (plus mid-morph wave) between any two `SculptureHighlight` targets for `mix` in `[0, 1]`.
 */
export function sampleSculptureMorph(
  from: SculptureHighlight,
  to: SculptureHighlight,
  mix: number,
  px: number,
  py: number,
  pz: number,
  t = 0
): number {
  const wTo = smoothstep(0, 1, mix);
  const wFrom = 1 - wTo;
  let d = 0;
  if (wFrom > 0.001) {
    d += wFrom * sampleSculptureTarget(from, px, py, pz, t);
  }
  if (wTo > 0.001) {
    d += wTo * sampleSculptureTarget(to, px, py, pz, t);
  }
  const mid = 4 * wFrom * wTo;
  if (mid > 0.004) {
    d += 0.028 * mid * Math.sin(px * 6.5 + py * 5.2 + t * 7.0);
  }
  return d;
}

function getShowcaseYawBase(target: Exclude<SculptureHighlight, "pillar" | null>): number {
  switch (target) {
    case "x":
      return SHOWCASE_YAW_X;
    case "github":
      return SHOWCASE_YAW_GITHUB;
    case "linkedin":
      return SHOWCASE_YAW_LINKEDIN;
    default:
      return SHOWCASE_YAW_BASE;
  }
}

function getShowcaseYawSway(target: Exclude<SculptureHighlight, "pillar" | null>): number {
  switch (target) {
    case "x":
      return SHOWCASE_SWAY_X;
    case "github":
      return SHOWCASE_SWAY_GITHUB;
    case "linkedin":
      return SHOWCASE_SWAY_LINKEDIN;
    default:
      return SHOWCASE_YAW_SWAY;
  }
}

function getShowcasePitch(target: Exclude<SculptureHighlight, "pillar" | null>): number {
  switch (target) {
    case "x":
      return SHOWCASE_PITCH_X;
    case "github":
      return SHOWCASE_PITCH_GITHUB;
    case "linkedin":
      return SHOWCASE_PITCH_LINKEDIN;
    default:
      return SHOWCASE_PITCH;
  }
}

export function mountAsciiSculpture({
  canvas,
  container,
  initialTarget = null,
  cellScale = 1,
  zoom = 1,
  renderMode = "glyph",
  interactive = true,
}: AsciiSculptureOptions): AsciiSculptureHandle {
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) {
    return {
      setHighlight: () => {},
      nudgeSpin: () => {},
      destroy: () => {},
    };
  }
  const context = ctx;

  const isMicro = renderMode === "micro";
  const normalizedInitial: Exclude<SculptureHighlight, "pillar"> =
    initialTarget === "pillar" ? null : initialTarget;
  const isShowcaseStage = normalizedInitial !== null;
  const initialYawBase =
    normalizedInitial !== null ? getShowcaseYawBase(normalizedInitial) : BASE_YAW;
  const initialYawSway =
    normalizedInitial !== null
      ? getShowcaseYawSway(normalizedInitial)
      : SHOWCASE_YAW_SWAY;
  const initialPitch =
    normalizedInitial !== null
      ? getShowcasePitch(normalizedInitial) - BASE_PITCH
      : 0;
  const scale = Number.isFinite(cellScale) ? clamp(cellScale, 0.55, 1.5) : 1;
  const cellW = (isMicro ? MICRO_CELL_SIZE : CELL_W) * scale;
  const cellH = (isMicro ? MICRO_CELL_SIZE : CELL_H) * scale;
  const fontStr =
    scale === 1
      ? FONT
      : `600 ${(7.5 * scale).toFixed(2)}px ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace`;
  const zoomFactor = Number.isFinite(zoom) ? clamp(zoom, 0.5, 2.5) : 1;
  const worldHalfH = WORLD_HALF_H / zoomFactor;
  const worldHalfW = WORLD_HALF_W / zoomFactor;
  const bucketStyles = isMicro ? MICRO_BUCKET_STYLES : BUCKET_STYLES;
  const dragYawSens = isMicro
    ? MICRO_DRAG_YAW_SENSITIVITY
    : DRAG_YAW_SENSITIVITY;
  const dragPitchSens = isMicro
    ? MICRO_DRAG_PITCH_SENSITIVITY
    : DRAG_PITCH_SENSITIVITY;

  // Precomputed pixel-aligned Bayer dot & mini '+' cross dimensions for "micro" mode
  const microDotDim = 0.9 * scale;
  const microDotLow = 1.05 * scale;
  const microDotMid = 1.25 * scale;
  const microDotBright = 1.55 * scale;
  const microCrossLen = 1.9 * scale;
  const microCrossThick = 0.75 * scale;
  const microHalfDim = microDotDim * 0.5;
  const microHalfLow = microDotLow * 0.5;
  const microHalfMid = microDotMid * 0.5;
  const microHalfBright = microDotBright * 0.5;
  const microHalfCrossLen = microCrossLen * 0.5;
  const microHalfCrossThick = microCrossThick * 0.5;

  const reducedMotionQuery = window.matchMedia(
    "(prefers-reduced-motion: reduce)"
  );

  let destroyed = false;
  let prefersReducedMotion = reducedMotionQuery.matches;
  let isVisible = false;
  let isDocumentVisible = !document.hidden;
  let rafId: number | null = null;
  let lastFrameMs = 0;

  // Layout & grid state
  let width = 0;
  let height = 0;
  let currentDpr = 1;
  let cols = 0;
  let rows = 0;
  let colX = new Float32Array(0);
  let rowY = new Float32Array(0);

  // Reusable zero-GC per-frame bucket buffers
  let cellCapacity = 0;
  let cellGlyph = new Uint8Array(0);
  let cellNext = new Int32Array(0);
  const bucketHead = new Int32Array(TOTAL_BUCKETS);

  // Smooth non-drag cursor parallax state (normalized [-1, 1] across viewport)
  let pointerX = 0;
  let pointerY = 0;
  let targetPointerX = 0;
  let targetPointerY = 0;
  let pointerEngaged = false;

  // Persistent 3D orbit orientation & click-and-drag inertia state (never snaps back)
  let orbitYaw = initialYawBase;
  let orbitPitch = initialPitch;
  let velYaw = 0;
  let velPitch = 0;
  let idleSpinFactor = 1;
  let isDragging = false;
  let activePointerId: number | null = null;
  let lastDragX = 0;
  let lastDragY = 0;
  let lastDragTimeMs = 0;

  // Continuous zero-GC SDF morph state ("tyrell" / "blog" / "works" / "x" / "github" / "linkedin" / null -> Roman Pillar)
  let highlightTarget: Exclude<SculptureHighlight, "pillar"> = normalizedInitial;
  let morphTyrell = normalizedInitial === "tyrell" ? 1 : 0;
  let morphBlog = normalizedInitial === "blog" ? 1 : 0;
  let morphWorks = normalizedInitial === "works" ? 1 : 0;
  let morphX = normalizedInitial === "x" ? 1 : 0;
  let morphGithub = normalizedInitial === "github" ? 1 : 0;
  let morphLinkedin = normalizedInitial === "linkedin" ? 1 : 0;
  let simTime = 0;

  // Per-frame normalized morph weights cached in closure scalars (zero per-ray allocations)
  let frameWPillar = 1;
  let frameWTyrell = 0;
  let frameWBlog = 0;
  let frameWWorks = 0;
  let frameWX = 0;
  let frameWGithub = 0;
  let frameWLinkedin = 0;
  let frameMorphTotal = 0;
  let frameMorphMid = 0;
  let frameTime = 0;

  // Scratch scalars for SDF normal evaluation (zero GC)
  let normX = 0;
  let normY = 1;
  let normZ = 0;

  /** Evaluates the active SDF (idle fast-path or weighted 3D SDF morph + mid-morph ripple). */
  function sampleScene(px: number, py: number, pz: number): number {
    if (frameMorphTotal < 0.002) {
      return sdRomanPillar(px, py, pz);
    }

    let d = 0;
    if (frameWPillar > 0.001) {
      d += frameWPillar * sdRomanPillar(px, py, pz);
    }
    if (frameWTyrell > 0.001) {
      d += frameWTyrell * sdTyrellLogo(px, py, pz, frameTime);
    }
    if (frameWBlog > 0.001) {
      d += frameWBlog * sdOpenBook(px, py, pz, frameTime);
    }
    if (frameWWorks > 0.001) {
      d += frameWWorks * sdOpenFolder(px, py, pz, frameTime);
    }
    if (frameWX > 0.001) {
      d += frameWX * sdXLogo(px, py, pz, frameTime);
    }
    if (frameWGithub > 0.001) {
      d += frameWGithub * sdGitHubLogo(px, py, pz, frameTime);
    }
    if (frameWLinkedin > 0.001) {
      d += frameWLinkedin * sdLinkedInLogo(px, py, pz, frameTime);
    }
    if (frameMorphMid > 0.004) {
      d +=
        0.028 *
        frameMorphMid *
        Math.sin(px * 6.5 + py * 5.2 + frameTime * 7.0);
    }
    return d;
  }

  /** Computes surface normal into scratch scalars (normX, normY, normZ) via 4-tap tetrahedron. */
  function computeNormal(px: number, py: number, pz: number) {
    const e = NORMAL_EPS;
    const d0 = sampleScene(px + e, py - e, pz - e);
    const d1 = sampleScene(px - e, py - e, pz + e);
    const d2 = sampleScene(px - e, py + e, pz - e);
    const d3 = sampleScene(px + e, py + e, pz + e);

    const gx = d0 - d1 - d2 + d3;
    const gy = -d0 - d1 + d2 + d3;
    const gz = -d0 + d1 - d2 + d3;
    const invLen = 1 / (Math.sqrt(gx * gx + gy * gy + gz * gz) || 1);
    normX = gx * invLen;
    normY = gy * invLen;
    normZ = gz * invLen;
  }

  function ensureCellBuffers(total: number) {
    if (total <= cellCapacity) return;
    cellCapacity = total;
    cellGlyph = new Uint8Array(total);
    cellNext = new Int32Array(total);
  }

  function configureContext(dpr: number) {
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!isMicro) {
      context.font = fontStr;
      context.textAlign = "center";
      context.textBaseline = "middle";
    }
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
    configureContext(dpr);

    cols = Math.ceil(width / cellW);
    rows = Math.ceil(height / cellH);
    ensureCellBuffers(cols * rows);

    const startX = (width - cols * cellW) * 0.5 + cellW * 0.5;
    const startY = (height - rows * cellH) * 0.5 + cellH * 0.5;

    if (colX.length !== cols) colX = new Float32Array(cols);
    if (rowY.length !== rows) rowY = new Float32Array(rows);

    for (let c = 0; c < cols; c++) colX[c] = startX + c * cellW;
    for (let r = 0; r < rows; r++) rowY[r] = startY + r * cellH;

    renderFrame(prefersReducedMotion ? STATIC_TIME : simTime);
    syncLoop();
  }

  function renderFrame(time = simTime) {
    if (width === 0 || height === 0 || cols === 0 || rows === 0) return;

    context.clearRect(0, 0, width, height);
    bucketHead.fill(-1);

    // Compute smoothstep-eased normalized morph weights for this frame (zero GC)
    let wT = smoothstep(0, 1, morphTyrell);
    let wB = smoothstep(0, 1, morphBlog);
    let wW = smoothstep(0, 1, morphWorks);
    let wX = smoothstep(0, 1, morphX);
    let wG = smoothstep(0, 1, morphGithub);
    let wL = smoothstep(0, 1, morphLinkedin);
    let sumTarget = wT + wB + wW + wX + wG + wL;
    let wPillar = 1 - sumTarget;
    if (sumTarget > 1) {
      const invSum = 1 / sumTarget;
      wT *= invSum;
      wB *= invSum;
      wW *= invSum;
      wX *= invSum;
      wG *= invSum;
      wL *= invSum;
      sumTarget = 1;
      wPillar = 0;
    }

    frameWPillar = wPillar;
    frameWTyrell = wT;
    frameWBlog = wB;
    frameWWorks = wW;
    frameWX = wX;
    frameWGithub = wG;
    frameWLinkedin = wL;
    frameMorphTotal = sumTarget;
    const sumSq =
      wPillar * wPillar +
      wT * wT +
      wB * wB +
      wW * wW +
      wX * wX +
      wG * wG +
      wL * wL;
    frameMorphMid = Math.max(0, 2 * (1 - sumSq));
    frameTime = time;

    // Orthographic camera basis: persistent orbit + subtle additive hover parallax
    // When morphed and not actively dragging, smoothly turn toward each target's front-3/4
    // showcase angle so every emblem reads clearly and transitions smoothly between targets.
    const hoverYaw = prefersReducedMotion ? 0 : pointerX * HOVER_YAW_AMP;
    const hoverPitch = prefersReducedMotion ? 0 : -pointerY * HOVER_PITCH_AMP;
    let yaw = orbitYaw + hoverYaw;
    let rawPitch = BASE_PITCH + orbitPitch + hoverPitch;

    if (isShowcaseStage) {
      const hoverScale = 1 - sumTarget * 0.45;
      const sway =
        !isDragging && !prefersReducedMotion
          ? Math.sin(time * 0.9) * initialYawSway * idleSpinFactor
          : 0;
      yaw = orbitYaw + sway + hoverYaw * hoverScale;
      rawPitch = BASE_PITCH + orbitPitch + hoverPitch * hoverScale;
    } else if (sumTarget > 0.002 && !isDragging) {
      const invTarget = 1 / sumTarget;
      const wClassic = wT + wB + wW;
      const targetYawBase =
        (wClassic * SHOWCASE_YAW_BASE +
          wX * SHOWCASE_YAW_X +
          wG * SHOWCASE_YAW_GITHUB +
          wL * SHOWCASE_YAW_LINKEDIN) *
        invTarget;
      const targetYawSway =
        (wClassic * SHOWCASE_YAW_SWAY +
          wX * SHOWCASE_SWAY_X +
          wG * SHOWCASE_SWAY_GITHUB +
          wL * SHOWCASE_SWAY_LINKEDIN) *
        invTarget;
      const targetPitch =
        (wClassic * SHOWCASE_PITCH +
          wX * SHOWCASE_PITCH_X +
          wG * SHOWCASE_PITCH_GITHUB +
          wL * SHOWCASE_PITCH_LINKEDIN) *
        invTarget;

      const showcaseYaw =
        targetYawBase +
        (prefersReducedMotion ? 0 : Math.sin(time * 0.9) * targetYawSway);

      const yawDelta = wrapAngle(showcaseYaw - orbitYaw);
      const hoverScale = 1 - sumTarget * 0.45;
      yaw = orbitYaw + yawDelta * sumTarget + hoverYaw * hoverScale;
      const baseOrbitPitch = BASE_PITCH + orbitPitch;
      rawPitch =
        baseOrbitPitch +
        (targetPitch - baseOrbitPitch) * sumTarget +
        hoverPitch * hoverScale;
    }

    const pitch = clamp(rawPitch, MIN_FINAL_PITCH, MAX_FINAL_PITCH);

    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    const cosPitch = Math.cos(pitch);
    const sinPitch = Math.sin(pitch);

    const camX = sinYaw * cosPitch;
    const camY = sinPitch;
    const camZ = cosYaw * cosPitch;

    const rdX = -camX;
    const rdY = -camY;
    const rdZ = -camZ;

    const rightX = cosYaw;
    const rightZ = -sinYaw;

    const upX = -sinYaw * sinPitch;
    const upY = cosPitch;
    const upZ = -cosYaw * sinPitch;

    // Museum-style key light (top-left-front) + opposite rim light in world space
    // Stays locked to the viewer's frame so rotating flutes sweep cleanly through light & shadow
    const keyLx = -0.62 * rightX + 0.56 * upX + 0.55 * camX;
    const keyLy = 0.56 * upY + 0.55 * camY;
    const keyLz = -0.62 * rightZ + 0.56 * upZ + 0.55 * camZ;

    const rimLx = 0.78 * rightX + 0.24 * upX - 0.58 * camX;
    const rimLy = 0.24 * upY - 0.58 * camY;
    const rimLz = 0.78 * rightZ + 0.24 * upZ - 0.58 * camZ;

    // Half-vector H = normalize(keyL + V) for crisp flute arris & molding specular glints
    const rawHx = keyLx + camX;
    const rawHy = keyLy + camY;
    const rawHz = keyLz + camZ;
    const invHLen = 1 / (Math.sqrt(rawHx * rawHx + rawHy * rawHy + rawHz * rawHz) || 1);
    const halfLx = rawHx * invHLen;
    const halfLy = rawHy * invHLen;
    const halfLz = rawHz * invHLen;

    const baseRoX = camX * CAM_DIST;
    const baseRoY = camY * CAM_DIST;
    const baseRoZ = camZ * CAM_DIST;

    const halfW = width * 0.5;
    const halfH = height * 0.5;
    const invHalfW = 1 / Math.max(halfW, 1);
    const invHalfH = 1 / Math.max(halfH, 1);

    // Aspect-aware orthographic auto-framing: never clips top/bottom or sides at any drag pitch
    const worldPerPx = Math.max(
      (worldHalfH * 2) / Math.max(height, 1),
      (worldHalfW * 2) / Math.max(width, 1)
    );

    const groundMorphFade = 1 - sumTarget;
    const drawGround = sinPitch > 0.04 && groundMorphFade > 0.02;
    const invRdY = drawGround ? 1 / rdY : 0;
    const groundPitchFade = drawGround
      ? smoothstep(0.04, 0.16, sinPitch) * groundMorphFade
      : 0;

    // Dominant active morph material (0: none, 1: tyrell, 2: blog, 3: works, 4: x, 5: github, 6: linkedin)
    let dominantKind = 0;
    let dominantWeight = 0.015;
    if (wT > dominantWeight) {
      dominantWeight = wT;
      dominantKind = 1;
    }
    if (wB > dominantWeight) {
      dominantWeight = wB;
      dominantKind = 2;
    }
    if (wW > dominantWeight) {
      dominantWeight = wW;
      dominantKind = 3;
    }
    if (wX > dominantWeight) {
      dominantWeight = wX;
      dominantKind = 4;
    }
    if (wG > dominantWeight) {
      dominantWeight = wG;
      dominantKind = 5;
    }
    if (wL > dominantWeight) {
      dominantWeight = wL;
      dominantKind = 6;
    }
    const hasTyrellBoost = wT > 0.015;
    const hasXBoost = wX > 0.015;
    const hasGithubBoost = wG > 0.015;

    for (let r = 0; r < rows; r++) {
      const y = rowY[r];
      const v = (halfH - y) * worldPerPx;
      const vSq = v * v;

      // Smooth fade near canvas top/bottom so ground dots never show a hard edge
      const nyEdge = Math.abs(y - halfH) * invHalfH;
      const vEdgeFade = smoothstep(1.0, 0.74, nyEdge);

      const rowRoX = baseRoX + upX * v;
      const rowRoY = baseRoY + upY * v;
      const rowRoZ = baseRoZ + upZ * v;
      const rowOffset = r * cols;

      for (let c = 0; c < cols; c++) {
        const x = colX[c];
        const u = (x - halfW) * worldPerPx;
        const roX = rowRoX + rightX * u;
        const roY = rowRoY;
        const roZ = rowRoZ + rightZ * u;

        const r2 = u * u + vSq;
        let hit = false;
        let hitX = 0;
        let hitY = 0;
        let hitZ = 0;

        // Only raymarch rays that intersect the tight pillar bounding sphere
        if (r2 < BOUND_R_SQ) {
          const halfChord = Math.sqrt(BOUND_R_SQ - r2);
          let dist = CAM_DIST - halfChord;
          const maxDist = CAM_DIST + halfChord;

          for (let step = 0; step < MAX_STEPS; step++) {
            const px = roX + rdX * dist;
            const py = roY + rdY * dist;
            const pz = roZ + rdZ * dist;

            const d = sampleScene(px, py, pz);

            if (d < HIT_EPS) {
              hit = true;
              hitX = px;
              hitY = py;
              hitZ = pz;
              break;
            }

            dist += d * STEP_SCALE;
            if (dist > maxDist) break;
          }
        }

        if (hit) {
          computeNormal(hitX, hitY, hitZ);
          const nx = normX;
          const ny = normY;
          const nz = normZ;

          // Key diffuse + opposite rim grazing + Blinn-Phong ridge specular
          const ndotl = nx * keyLx + ny * keyLy + nz * keyLz;
          const diff = ndotl > 0 ? ndotl : 0;

          const ndotRim = nx * rimLx + ny * rimLy + nz * rimLz;
          const viewDot = Math.abs(nx * rdX + ny * rdY + nz * rdZ);
          const fresnel = 1 - viewDot;
          const rim = (ndotRim > 0 ? ndotRim : 0) * (0.28 + 0.72 * fresnel);

          const ndoth = nx * halfLx + ny * halfLy + nz * halfLz;
          let spec = 0;
          if (ndoth > 0) {
            const s2 = ndoth * ndoth;
            const s4 = s2 * s2;
            spec = s4 * s4 * s4; // pow(ndoth, 12)
          }

          // Two-tap SDF ambient occlusion for deep flute crevices, scotia & abacus overhang
          const ao1 = sampleScene(
            hitX + nx * 0.055,
            hitY + ny * 0.055,
            hitZ + nz * 0.055
          );
          const ao2 = sampleScene(
            hitX + nx * 0.15,
            hitY + ny * 0.15,
            hitZ + nz * 0.15
          );
          const ao = clamp01(
            0.45 + 0.55 * clamp01((ao1 / 0.055) * 0.58 + (ao2 / 0.15) * 0.42)
          );

          // Crisp flute arris ridge accentuation along the fluted shaft (fades out during morph)
          let ridgeBoost = 0;
          if (wPillar > 0.02 && hitY > -1.14 && hitY < 1.08) {
            const fMask =
              smoothstep(-1.14, -1.03, hitY) * smoothstep(1.08, 0.97, hitY);
            if (fMask > 0.05) {
              const angle = Math.atan2(hitZ, hitX);
              const absSin = Math.abs(Math.sin(angle * FLUTE_HALF_COUNT));
              const arris = (1 - smoothstep(0.0, 0.34, absSin)) * fMask;
              ridgeBoost = arris * (diff * 0.17 + rim * 0.1) * wPillar;
            }
          }

          // Subtle upward luminance lift so the carved capital reads with quiet presence
          const heightLift = clamp01((hitY + 1.56) * 0.325) * 0.085;
          const wrapFill = (1 + ndotl) * 0.035;

          const baseLum = clamp01(
            (0.11 + diff * 0.66 + wrapFill + rim * 0.28 + heightLift) * ao +
              spec * 0.24 +
              ridgeBoost
          );

          // Luminous specular lifts for "tyrell", "x", and "github" 3D bevels & crests
          let tySpecLift = 0;
          if (hasTyrellBoost) {
            const onStar =
              smoothstep(0.18, 0.34, hitX) * smoothstep(-0.24, -0.4, hitY);
            const starRidgeGlint =
              onStar * (0.12 + diff * 0.14 + spec * 0.24 + rim * 0.1);
            tySpecLift =
              wT * (spec * 0.24 + rim * 0.08 + diff * 0.05 + starRidgeGlint);
          }

          let socialSpecLift = 0;
          if (hasXBoost) {
            socialSpecLift += wX * (spec * 0.26 + rim * 0.1 + diff * 0.06);
          }
          if (hasGithubBoost) {
            socialSpecLift += wG * (spec * 0.22 + rim * 0.08 + diff * 0.04);
          }

          const lum =
            hasTyrellBoost || hasXBoost || hasGithubBoost
              ? clamp01(baseLum + tySpecLift + socialSpecLift)
              : baseLum;

          // Quantize luminance to glyph/micro-glyph ramp
          let glyphIdx: number;
          if (isMicro) {
            const microLum = clamp01(lum * 0.95 + spec * 0.16);
            glyphIdx = Math.round(microLum * RAMP_LAST);
            if (glyphIdx < 1) glyphIdx = 1;
            else if (glyphIdx > RAMP_LAST) glyphIdx = RAMP_LAST;
          } else {
            // Reserve dense crisp glyphs for lit ridges & moldings without blowing out to '@' blobs
            const scaled = lum * (RAMP_LAST - 1);
            glyphIdx = Math.round(scaled);
            if (glyphIdx < 2) glyphIdx = 2;
            else if (glyphIdx > RAMP_LAST - 1) glyphIdx = RAMP_LAST - 1;
          }

          // Map luminance to atmospheric secondary alpha buckets (2..11 -> 0.065..0.58)
          const alphaNorm = clamp01(
            lum * 0.96 + ridgeBoost * 0.45 + spec * 0.25
          );
          let bucket =
            2 +
            Math.min(
              PRIMARY_BUCKETS - 3,
              Math.floor(alphaNorm * (PRIMARY_BUCKETS - 2))
            );

          if (dominantKind === 1) {
            // "tyrell": luminous warm cream (#EEEEE2) specular pop (up to 0.70 alpha) on spheres & ✦ star ridges
            const popScore =
              wT * (lum * 0.78 + spec * 0.42 + tySpecLift * 0.65);
            if (popScore > 0.76) {
              const specIdx = Math.min(
                CREAM_SPEC_BUCKETS - 1,
                Math.floor(
                  clamp01((popScore - 0.76) * 3.6) * CREAM_SPEC_BUCKETS
                )
              );
              bucket = CREAM_SPEC_OFFSET + specIdx;
            }
          } else if (dominantKind === 2 || dominantKind === 3) {
            // "blog" (#4ade80 emerald) & "works" (#60a5fa sky + #EEEEE2 fanned cards in micro mode)
            const accentIsBlog = dominantKind === 2;
            const activeHl = dominantWeight;
            if (isMicro) {
              const isWorksCard =
                !accentIsBlog &&
                wW > 0.35 &&
                isFolderCardHit(hitX, hitY, hitZ);

              if (isWorksCard) {
                const cardLum = clamp01(lum * 1.0 + 0.08 + spec * 0.16);
                glyphIdx = clamp(Math.round(cardLum * RAMP_LAST), 4, RAMP_LAST);
                if (cardLum > 0.86) {
                  const specIdx = Math.min(
                    CREAM_SPEC_BUCKETS - 1,
                    Math.floor(
                      clamp01((cardLum - 0.86) * 7.1) * CREAM_SPEC_BUCKETS
                    )
                  );
                  bucket = CREAM_SPEC_OFFSET + specIdx;
                } else {
                  bucket =
                    8 +
                    Math.min(
                      PRIMARY_BUCKETS - 9,
                      Math.floor(cardLum * (PRIMARY_BUCKETS - 8))
                    );
                }
              } else {
                const accentLum = accentIsBlog
                  ? clamp01((lum - 0.06) * 1.12 + spec * 0.16)
                  : clamp01(lum * 1.12 + 0.06 + spec * 0.16);
                if (!accentIsBlog) {
                  glyphIdx = clamp(
                    Math.round(accentLum * RAMP_LAST),
                    1,
                    RAMP_LAST
                  );
                }
                const accentIdx = Math.min(
                  ACCENT_BUCKETS - 1,
                  Math.floor(accentLum * ACCENT_BUCKETS)
                );
                const useSoftHighlight = accentIsBlog
                  ? spec > 0.22 && lum > 0.84
                  : accentLum > 0.92 || (spec > 0.16 && lum > 0.78);
                if (activeHl > 0.35) {
                  bucket =
                    (accentIsBlog
                      ? useSoftHighlight
                        ? BLOG_SOFT_OFFSET
                        : BLOG_FULL_OFFSET
                      : useSoftHighlight
                        ? WORKS_SOFT_OFFSET
                        : WORKS_FULL_OFFSET) + accentIdx;
                } else {
                  bucket =
                    (accentIsBlog ? BLOG_SOFT_OFFSET : WORKS_SOFT_OFFSET) +
                    accentIdx;
                }
              }
            } else {
              const pillarCrown = smoothstep(0.82, 1.48, hitY);
              const morphCrown = smoothstep(-0.22, 0.56, hitY);
              const crownMask =
                pillarCrown * wPillar + morphCrown * (1 - wPillar);
              const litLow = 0.46 - 0.1 * (1 - wPillar);
              const litHigh = 0.86 - 0.08 * (1 - wPillar);
              const litMask = smoothstep(
                litLow,
                litHigh,
                lum +
                  ridgeBoost * 0.6 +
                  (spec * 0.3 + fresnel * 0.22) * (1 - wPillar)
              );
              const wash =
                activeHl * clamp01(crownMask * 0.78 + litMask * 0.78);

              if (wash > 0.26) {
                const accentIdx = Math.min(
                  ACCENT_BUCKETS - 1,
                  Math.floor(clamp01((lum - 0.16) * 1.18) * ACCENT_BUCKETS)
                );
                if (wash > 0.58) {
                  bucket =
                    (accentIsBlog ? BLOG_FULL_OFFSET : WORKS_FULL_OFFSET) +
                    accentIdx;
                } else {
                  bucket =
                    (accentIsBlog ? BLOG_SOFT_OFFSET : WORKS_SOFT_OFFSET) +
                    accentIdx;
                }
              }
            }
          } else if (dominantKind === 4) {
            // "x": crisp platinum (#EEEEE2 -> #F6F6F2) & pure white (#FFFFFF) specular bevel crests
            const whiteScore =
              wX * (lum * 0.74 + spec * 0.48 + fresnel * 0.14);
            if (whiteScore > 0.66) {
              const specIdx = Math.min(
                WHITE_SPEC_BUCKETS - 1,
                Math.floor(
                  clamp01((whiteScore - 0.66) * 3.5) * WHITE_SPEC_BUCKETS
                )
              );
              bucket = X_WHITE_SPEC_OFFSET + specIdx;
            } else {
              const wash = wX * smoothstep(0.24, 0.62, lum + spec * 0.22);
              if (wash > 0.24) {
                const platIdx = Math.min(
                  ACCENT_BUCKETS - 1,
                  Math.floor(clamp01((lum - 0.12) * 1.16) * ACCENT_BUCKETS)
                );
                bucket = X_PLATINUM_OFFSET + platIdx;
              }
            }
          } else if (dominantKind === 5) {
            // "github": sculpted violet (#a78bfa) -> soft lavender (#c4b5fd) + #EEEEE2 specular crests
            const crestScore = wG * (lum * 0.66 + spec * 0.58);
            if (wG > 0.48 && (spec > 0.38 || crestScore > 0.88)) {
              const specIdx = Math.min(
                CREAM_SPEC_BUCKETS - 1,
                Math.floor(
                  clamp01((crestScore - 0.78) * 4.2) * CREAM_SPEC_BUCKETS
                )
              );
              bucket = CREAM_SPEC_OFFSET + specIdx;
            } else {
              const bodyMask =
                smoothstep(0.75, 1.45, hitY) * wPillar + (1 - wPillar);
              const wash =
                wG * clamp01(bodyMask * 0.85 + smoothstep(0.24, 0.7, lum) * 0.45);
              if (wash > 0.24) {
                const accentIdx = Math.min(
                  ACCENT_BUCKETS - 1,
                  Math.floor(clamp01((lum - 0.1) * 1.16) * ACCENT_BUCKETS)
                );
                if (wash <= 0.56) {
                  bucket = GITHUB_SOFT_OFFSET + accentIdx;
                } else if (lum > 0.52 || diff > 0.44) {
                  bucket = GITHUB_BRIGHT_OFFSET + accentIdx;
                } else {
                  bucket = GITHUB_DEEP_OFFSET + accentIdx;
                }
              }
            }
          } else if (dominantKind === 6) {
            // "linkedin": sky-blue (#38bdf8 / #7dd3fc) rounded plaque + raised warm-cream (#EEEEE2) `in` monogram
            const onMonogram =
              wL > 0.32 && isLinkedInGlyphHit(hitX, hitY, hitZ);

            if (onMonogram) {
              const monoLum = clamp01(lum * 1.06 + 0.16 + spec * 0.24);
              const maxGlyph = isMicro ? RAMP_LAST : RAMP_LAST - 1;
              glyphIdx = clamp(
                Math.round(monoLum * maxGlyph),
                6,
                maxGlyph
              );
              if (wL > 0.55 && spec > 0.3 && monoLum > 0.9) {
                bucket = X_WHITE_SPEC_OFFSET + (WHITE_SPEC_BUCKETS - 1);
              } else {
                const creamIdx = Math.min(
                  MONOGRAM_CREAM_BUCKETS - 1,
                  Math.floor(
                    clamp01((monoLum - 0.35) * 1.55) * MONOGRAM_CREAM_BUCKETS
                  )
                );
                bucket = LINKEDIN_CREAM_OFFSET + creamIdx;
              }
            } else {
              if (!isMicro && wL > 0.52) {
                // Sculptural plaque gradient (·:-=+*) so raised `x#%` cream `in` letters pop with crisp contrast
                const tileScaled = 2 + clamp01((lum - 0.22) * 1.55) * 5;
                glyphIdx = clamp(Math.round(tileScaled), 2, 7);
              }
              const bodyMask =
                smoothstep(0.75, 1.45, hitY) * wPillar + (1 - wPillar);
              const wash =
                wL * clamp01(bodyMask * 0.85 + smoothstep(0.22, 0.68, lum) * 0.45);
              if (wash > 0.24) {
                const accentIdx = Math.min(
                  ACCENT_BUCKETS - 1,
                  Math.floor(clamp01((lum - 0.1) * 1.15) * ACCENT_BUCKETS)
                );
                if (wash <= 0.56) {
                  bucket = LINKEDIN_SOFT_OFFSET + accentIdx;
                } else if (lum > 0.56 || spec > 0.18) {
                  bucket = LINKEDIN_BRIGHT_OFFSET + accentIdx;
                } else {
                  bucket = LINKEDIN_DEEP_OFFSET + accentIdx;
                }
              }
            }
          }

          const idx = rowOffset + c;
          cellGlyph[idx] = glyphIdx;
          cellNext[idx] = bucketHead[bucket];
          bucketHead[bucket] = idx;
          continue;
        }

        // Ultra-faint architectural blueprint dots (<= 0.048 alpha) around the plinth base
        if (!drawGround || vEdgeFade <= 0.02) continue;
        const nxEdge = Math.abs(x - halfW) * invHalfW;
        const edgeFade = vEdgeFade * smoothstep(1.0, 0.74, nxEdge);
        if (edgeFade <= 0.02) continue;

        const tGround = (GROUND_Y - roY) * invRdY;
        if (tGround <= 0) continue;

        const gx = roX + rdX * tGround;
        const gz = roZ + rdZ * tGround;
        const groundDistSq = gx * gx + gz * gz;
        if (groundDistSq > 3.42) continue; // radius > 1.85

        const radialFade = smoothstep(1.85, 0.92, Math.sqrt(groundDistSq));
        const dotStrength = radialFade * edgeFade * groundPitchFade;
        if (dotStrength <= 0.18) continue;

        const gxNorm = gx / GRID_STEP;
        const gzNorm = gz / GRID_STEP;
        const fx = Math.abs(gxNorm - Math.round(gxNorm));
        const fz = Math.abs(gzNorm - Math.round(gzNorm));
        if (fx * fx + fz * fz < 0.026) {
          const idx = rowOffset + c;
          const bucket = dotStrength > 0.56 ? 1 : 0; // <= 0.048 alpha max
          cellGlyph[idx] = GLYPH_MIDDOT;
          cellNext[idx] = bucketHead[bucket];
          bucketHead[bucket] = idx;
        }
      }
    }

    // Flush glyphs grouped by palette + alpha bucket (at most TOTAL_BUCKETS fillStyle swaps)
    if (isMicro) {
      const snapDpr = currentDpr >= 2 ? currentDpr : 0;
      const invSnapDpr = snapDpr > 0 ? 1 / snapDpr : 0;
      for (let b = 0; b < TOTAL_BUCKETS; b++) {
        let idx = bucketHead[b];
        if (idx === -1) continue;
        context.fillStyle = bucketStyles[b];
        while (idx !== -1) {
          const r = (idx / cols) | 0;
          const c = idx - r * cols;
          const g = cellGlyph[idx];
          const bayer = BAYER_2X2[((r & 1) << 1) | (c & 1)];
          const x = colX[c];
          const y = rowY[r];

          if (g <= 2) {
            if (bayer === 0) {
              const rx =
                snapDpr > 0
                  ? Math.round((x - microHalfDim) * snapDpr) * invSnapDpr
                  : x - microHalfDim;
              const ry =
                snapDpr > 0
                  ? Math.round((y - microHalfDim) * snapDpr) * invSnapDpr
                  : y - microHalfDim;
              context.fillRect(rx, ry, microDotDim, microDotDim);
            }
          } else if (g <= 4) {
            if (bayer <= 1) {
              const rx =
                snapDpr > 0
                  ? Math.round((x - microHalfLow) * snapDpr) * invSnapDpr
                  : x - microHalfLow;
              const ry =
                snapDpr > 0
                  ? Math.round((y - microHalfLow) * snapDpr) * invSnapDpr
                  : y - microHalfLow;
              context.fillRect(rx, ry, microDotLow, microDotLow);
            }
          } else if (g <= 7) {
            const oddSlot = bayer > 1;
            const size = oddSlot ? microDotLow : microDotMid;
            const half = oddSlot ? microHalfLow : microHalfMid;
            const rx =
              snapDpr > 0
                ? Math.round((x - half) * snapDpr) * invSnapDpr
                : x - half;
            const ry =
              snapDpr > 0
                ? Math.round((y - half) * snapDpr) * invSnapDpr
                : y - half;
            context.fillRect(rx, ry, size, size);
          } else if (g <= 9) {
            const rx =
              snapDpr > 0
                ? Math.round((x - microHalfBright) * snapDpr) * invSnapDpr
                : x - microHalfBright;
            const ry =
              snapDpr > 0
                ? Math.round((y - microHalfBright) * snapDpr) * invSnapDpr
                : y - microHalfBright;
            context.fillRect(rx, ry, microDotBright, microDotBright);
          } else {
            const cx =
              snapDpr > 0 ? Math.round(x * snapDpr) * invSnapDpr : x;
            const cy =
              snapDpr > 0 ? Math.round(y * snapDpr) * invSnapDpr : y;
            context.fillRect(
              cx - microHalfCrossLen,
              cy - microHalfCrossThick,
              microCrossLen,
              microCrossThick
            );
            context.fillRect(
              cx - microHalfCrossThick,
              cy - microHalfCrossLen,
              microCrossThick,
              microCrossLen
            );
          }
          idx = cellNext[idx];
        }
      }
    } else {
      for (let b = 0; b < TOTAL_BUCKETS; b++) {
        let idx = bucketHead[b];
        if (idx === -1) continue;
        context.fillStyle = bucketStyles[b];
        while (idx !== -1) {
          const r = (idx / cols) | 0;
          const c = idx - r * cols;
          context.fillText(RAMP[cellGlyph[idx]], colX[c], rowY[r]);
          idx = cellNext[idx];
        }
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

    // Frame-rate-independent exponential smoothing for subtle non-drag cursor parallax
    const pointerRate = pointerEngaged ? 5.2 : 2.6;
    const pointerK = 1 - Math.exp(-dt * pointerRate);
    pointerX += (targetPointerX - pointerX) * pointerK;
    pointerY += (targetPointerY - pointerY) * pointerK;
    if (!pointerEngaged) {
      if (Math.abs(pointerX) < 0.0008) pointerX = 0;
      if (Math.abs(pointerY) < 0.0008) pointerY = 0;
    }

    // Persistent 3D orbit integration: release inertia + gentle continuous idle rotation
    if (!isDragging) {
      idleSpinFactor += (1 - idleSpinFactor) * (1 - Math.exp(-dt * 2.2));
      if (1 - idleSpinFactor < 0.001) idleSpinFactor = 1;

      if (!interactive && isShowcaseStage) {
        // Non-interactive inline showcase icons (Home inline blog/works) stay strictly
        // front-facing so they never stall edge-on or backwards; hover impulses rock
        // them smoothly on a damped 3D spring and settle back to the iconic 3/4 angle.
        const SPRING_K = 34;
        const SPRING_DAMP = 7.2;
        velYaw += (-SPRING_K * orbitYaw - SPRING_DAMP * velYaw) * dt;
        velPitch += (-SPRING_K * orbitPitch - SPRING_DAMP * velPitch) * dt;
        orbitYaw = clamp(orbitYaw + velYaw * dt, -0.38, 0.38);
        orbitPitch = clamp(orbitPitch + velPitch * dt, -0.2, 0.2);
        if (Math.abs(orbitYaw) < 0.0005 && Math.abs(velYaw) < 0.0005) {
          orbitYaw = 0;
          velYaw = 0;
        }
        if (Math.abs(orbitPitch) < 0.0005 && Math.abs(velPitch) < 0.0005) {
          orbitPitch = 0;
          velPitch = 0;
        }
      } else {
        orbitYaw +=
          (velYaw + (isShowcaseStage ? 0 : IDLE_YAW_SPEED * idleSpinFactor)) * dt;
        if (orbitYaw > TWO_PI || orbitYaw < -TWO_PI) {
          orbitYaw %= TWO_PI;
        }

        if (velPitch !== 0) {
          const nextPitch = clamp(
            orbitPitch + velPitch * dt,
            -MAX_ORBIT_PITCH,
            MAX_ORBIT_PITCH
          );
          if (nextPitch === orbitPitch) {
            velPitch = 0;
          } else {
            orbitPitch = nextPitch;
          }
        }

        velYaw *= Math.exp(-dt * INERTIA_YAW_DAMPING);
        velPitch *= Math.exp(-dt * INERTIA_PITCH_DAMPING);
        if (Math.abs(velYaw) < 0.0005) velYaw = 0;
        if (Math.abs(velPitch) < 0.0005) velPitch = 0;
      }
    }

    // Smooth frame-rate-independent morph convergence (~380-450ms liquid transition)
    const targetTyrell = highlightTarget === "tyrell" ? 1 : 0;
    const targetBlog = highlightTarget === "blog" ? 1 : 0;
    const targetWorks = highlightTarget === "works" ? 1 : 0;
    const targetX = highlightTarget === "x" ? 1 : 0;
    const targetGithub = highlightTarget === "github" ? 1 : 0;
    const targetLinkedin = highlightTarget === "linkedin" ? 1 : 0;
    const morphK = 1 - Math.exp(-dt * MORPH_RATE);

    morphTyrell += (targetTyrell - morphTyrell) * morphK;
    morphBlog += (targetBlog - morphBlog) * morphK;
    morphWorks += (targetWorks - morphWorks) * morphK;
    morphX += (targetX - morphX) * morphK;
    morphGithub += (targetGithub - morphGithub) * morphK;
    morphLinkedin += (targetLinkedin - morphLinkedin) * morphK;

    if (Math.abs(targetTyrell - morphTyrell) < 0.0005) {
      morphTyrell = targetTyrell;
    }
    if (Math.abs(targetBlog - morphBlog) < 0.0005) {
      morphBlog = targetBlog;
    }
    if (Math.abs(targetWorks - morphWorks) < 0.0005) {
      morphWorks = targetWorks;
    }
    if (Math.abs(targetX - morphX) < 0.0005) {
      morphX = targetX;
    }
    if (Math.abs(targetGithub - morphGithub) < 0.0005) {
      morphGithub = targetGithub;
    }
    if (Math.abs(targetLinkedin - morphLinkedin) < 0.0005) {
      morphLinkedin = targetLinkedin;
    }

    renderFrame(simTime);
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
      pointerX = 0;
      pointerY = 0;
      targetPointerX = 0;
      targetPointerY = 0;
      pointerEngaged = false;
      velYaw = 0;
      velPitch = 0;
      morphTyrell = highlightTarget === "tyrell" ? 1 : 0;
      morphBlog = highlightTarget === "blog" ? 1 : 0;
      morphWorks = highlightTarget === "works" ? 1 : 0;
      morphX = highlightTarget === "x" ? 1 : 0;
      morphGithub = highlightTarget === "github" ? 1 : 0;
      morphLinkedin = highlightTarget === "linkedin" ? 1 : 0;
      renderFrame(STATIC_TIME);
    } else {
      syncLoop();
    }
  }

  function endDrag(pointerId: number, cancelled: boolean) {
    if (!isDragging || activePointerId !== pointerId) return;

    try {
      if (canvas.hasPointerCapture(pointerId)) {
        canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore if capture was already released by the browser
    }

    isDragging = false;
    activePointerId = null;

    if (cancelled || prefersReducedMotion) {
      velYaw = 0;
      velPitch = 0;
      return;
    }

    // If the user paused briefly before releasing, damp stale velocity so it settles cleanly
    const staleSec = Math.max(0, (performance.now() - lastDragTimeMs) / 1000);
    if (staleSec > 0.06) {
      const staleDecay = Math.exp(-(staleSec - 0.06) * 28);
      velYaw *= staleDecay;
      velPitch *= staleDecay;
      if (Math.abs(velYaw) < 0.01) velYaw = 0;
      if (Math.abs(velPitch) < 0.01) velPitch = 0;
    }
  }

  function onCanvasPointerDown(event: PointerEvent) {
    if (destroyed || isDragging) return;
    if (event.button !== 0 && event.pointerType !== "touch") return;

    // Fold any active hover parallax (and showcase sway) into persistent orbit so grabbing never jumps
    if (!prefersReducedMotion) {
      const hoverScale = isShowcaseStage ? 1 - frameMorphTotal * 0.45 : 1;
      const swayOffset = isShowcaseStage
        ? Math.sin(simTime * 0.9) * initialYawSway * idleSpinFactor
        : 0;
      orbitYaw += pointerX * HOVER_YAW_AMP * hoverScale + swayOffset;
      orbitPitch = clamp(
        orbitPitch - pointerY * HOVER_PITCH_AMP * hoverScale,
        -MAX_ORBIT_PITCH,
        MAX_ORBIT_PITCH
      );
      pointerX = 0;
      pointerY = 0;
      targetPointerX = 0;
      targetPointerY = 0;
      pointerEngaged = false;
    }

    isDragging = true;
    activePointerId = event.pointerId;
    idleSpinFactor = 0;
    velYaw = 0;
    velPitch = 0;
    lastDragX = event.clientX;
    lastDragY = event.clientY;
    lastDragTimeMs = performance.now();

    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Ignore pointer capture failures on synthetic or detached pointers
    }

    event.preventDefault();
  }

  function onCanvasPointerMove(event: PointerEvent) {
    if (destroyed || !isDragging || event.pointerId !== activePointerId) {
      return;
    }

    const dx = event.clientX - lastDragX;
    const dy = event.clientY - lastDragY;
    if (dx === 0 && dy === 0) return;

    lastDragX = event.clientX;
    lastDragY = event.clientY;

    // Screen-aligned trackball sign derivation against renderFrame's camera basis:
    //   cam   = (sinYaw*cosPitch, sinPitch, cosYaw*cosPitch)
    //   right = (cosYaw, 0, -sinYaw), up = (-sinYaw*sinPitch, cosPitch, -cosYaw*sinPitch)
    //   For a front-facing surface point P = R * cam (R > 0):
    //     du/dYaw   = P · (d right / dYaw)   = -R * cosPitch < 0  => dx > 0 needs dYaw < 0
    //     dy_screen/dPitch = -(P · (d up / dPitch)) = +R > 0      => dy > 0 needs dPitch > 0
    const dYaw = -dx * dragYawSens;
    const dPitch = dy * dragPitchSens;

    orbitYaw += dYaw;
    if (orbitYaw > TWO_PI || orbitYaw < -TWO_PI) {
      orbitYaw %= TWO_PI;
    }

    const nextPitch = clamp(
      orbitPitch + dPitch,
      -MAX_ORBIT_PITCH,
      MAX_ORBIT_PITCH
    );
    const actualDPitch = nextPitch - orbitPitch;
    orbitPitch = nextPitch;

    const now = performance.now();
    const moveDt = Math.max((now - lastDragTimeMs) / 1000, 0.008);
    lastDragTimeMs = now;

    const instVelYaw = clamp(dYaw / moveDt, -MAX_INERTIA_VEL, MAX_INERTIA_VEL);
    const instVelPitch = clamp(
      actualDPitch / moveDt,
      -MAX_INERTIA_VEL,
      MAX_INERTIA_VEL
    );
    const velAlpha = 1 - Math.exp(-moveDt * 24);
    velYaw += (instVelYaw - velYaw) * velAlpha;
    velPitch += (instVelPitch - velPitch) * velAlpha;

    if (prefersReducedMotion) {
      renderFrame(STATIC_TIME);
    }
  }

  function onCanvasPointerUp(event: PointerEvent) {
    endDrag(event.pointerId, false);
  }

  function onCanvasPointerCancel(event: PointerEvent) {
    endDrag(event.pointerId, true);
  }

  function onPointerMove(event: PointerEvent) {
    if (
      !isVisible ||
      prefersReducedMotion ||
      isDragging ||
      event.pointerType === "touch"
    ) {
      return;
    }

    const vw = Math.max(window.innerWidth, 1);
    const vh = Math.max(window.innerHeight, 1);

    targetPointerX = clamp((event.clientX / vw) * 2 - 1, -1, 1);
    targetPointerY = clamp((event.clientY / vh) * 2 - 1, -1, 1);
    pointerEngaged = true;
  }

  function onPointerLeave() {
    targetPointerX = 0;
    targetPointerY = 0;
    pointerEngaged = false;
  }

  function onWindowBlur() {
    onPointerLeave();
    if (activePointerId !== null) {
      endDrag(activePointerId, true);
    }
  }

  function setHighlight(target: SculptureHighlight) {
    const nextTarget: Exclude<SculptureHighlight, "pillar"> =
      target === "pillar" ? null : target;
    if (destroyed || highlightTarget === nextTarget) return;
    highlightTarget = nextTarget;

    if (prefersReducedMotion) {
      morphTyrell = nextTarget === "tyrell" ? 1 : 0;
      morphBlog = nextTarget === "blog" ? 1 : 0;
      morphWorks = nextTarget === "works" ? 1 : 0;
      morphX = nextTarget === "x" ? 1 : 0;
      morphGithub = nextTarget === "github" ? 1 : 0;
      morphLinkedin = nextTarget === "linkedin" ? 1 : 0;
      renderFrame(STATIC_TIME);
    }
  }

  function nudgeSpin(yawVelocity = 4.6) {
    if (destroyed || prefersReducedMotion) return;
    if (!Number.isFinite(yawVelocity)) return;
    if (!interactive && isShowcaseStage) {
      velYaw = clamp(yawVelocity, -3.2, 3.2);
      velPitch = -1.05;
    } else {
      velYaw = clamp(velYaw + yawVelocity, -MAX_INERTIA_VEL, MAX_INERTIA_VEL);
    }
    syncLoop();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (activePointerId !== null) {
      endDrag(activePointerId, true);
    }
    stopLoop();
    resizeObserver.disconnect();
    intersectionObserver.disconnect();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    reducedMotionQuery.removeEventListener("change", onReducedMotionChange);
    if (interactive) {
      canvas.removeEventListener("pointerdown", onCanvasPointerDown);
      canvas.removeEventListener("pointermove", onCanvasPointerMove);
      canvas.removeEventListener("pointerup", onCanvasPointerUp);
      canvas.removeEventListener("pointercancel", onCanvasPointerCancel);
      canvas.removeEventListener("lostpointercapture", onCanvasPointerCancel);
    }
    window.removeEventListener("pointermove", onPointerMove);
    document.documentElement.removeEventListener(
      "pointerleave",
      onPointerLeave
    );
    window.removeEventListener("pointercancel", onPointerLeave);
    window.removeEventListener("blur", onWindowBlur);
  }

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);

  const intersectionObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      isVisible = entry.isIntersecting;
      if (!isVisible) {
        targetPointerX = 0;
        targetPointerY = 0;
        pointerEngaged = false;
      }
      syncLoop();
    },
    { rootMargin: "120px 0px" }
  );
  intersectionObserver.observe(container);

  document.addEventListener("visibilitychange", onVisibilityChange);
  reducedMotionQuery.addEventListener("change", onReducedMotionChange);
  if (interactive) {
    canvas.addEventListener("pointerdown", onCanvasPointerDown);
    canvas.addEventListener("pointermove", onCanvasPointerMove);
    canvas.addEventListener("pointerup", onCanvasPointerUp);
    canvas.addEventListener("pointercancel", onCanvasPointerCancel);
    canvas.addEventListener("lostpointercapture", onCanvasPointerCancel);
  }
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onPointerLeave, {
    passive: true,
  });
  window.addEventListener("pointercancel", onPointerLeave, { passive: true });
  window.addEventListener("blur", onWindowBlur);

  // Initial synchronous layout + crisp first frame
  resize();

  return {
    setHighlight,
    nudgeSpin,
    destroy,
  };
}
