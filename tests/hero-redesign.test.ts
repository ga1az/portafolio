/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUILDING } from "../src/constants";
import { ui } from "../src/i18n/ui";
import {
  isLinkedInGlyphHit,
  mountAsciiSculpture,
  sampleSculptureMorph,
  sampleSculptureTarget,
  sdGitHubLogo,
  sdLinkedInLogo,
  sdXLogo,
  type SculptureHighlight,
} from "../src/libs/ascii-sculpture";
import {
  MICRO_CELL_SIZE,
  mountBayerSocialIcon,
  rasterizeSocialMask,
  sampleSocialIconVector,
  type BayerSocialMask,
  type SocialIconKind,
} from "../src/libs/bayer-social-icons";

function cellAt(mask: BayerSocialMask, uNorm: number, vNorm: number): number {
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

describe("Hero bilingual copy (Option 2 + inline socials)", () => {
  test("assembles exact English Paragraph 1 and Paragraph 2 editorial copy", () => {
    const t = ui.en;
    const p1 =
      t["home.intro.greeting"] +
      t["home.intro.bio"] +
      t["home.intro.building"] +
      BUILDING.name +
      t["home.intro.buildingPeriod"] +
      t["home.intro.beforePortfolio"] +
      t["home.intro.portfolio"] +
      t["home.intro.beforeBlog"] +
      t["home.intro.blog"] +
      t["home.intro.end"];

    expect(p1).toBe(
      "I'm Sergio, a software engineer focused on products, AI, and open source. Currently building Tyrell. Explore my work in the portfolio and my notes on the blog."
    );

    const p2 =
      t["home.social.prefix"] +
      "X" +
      t["home.social.xPunct"] +
      t["home.social.afterX"] +
      "GitHub" +
      t["home.social.githubPunct"] +
      t["home.social.beforeLinkedin"] +
      "LinkedIn" +
      t["home.social.end"];

    expect(p2).toBe("You can also find me on X, GitHub, and LinkedIn.");
  });

  test("assembles exact Spanish Paragraph 1 and Paragraph 2 editorial copy", () => {
    const t = ui.es;
    const p1 =
      t["home.intro.greeting"] +
      t["home.intro.bio"] +
      t["home.intro.building"] +
      BUILDING.name +
      t["home.intro.buildingPeriod"] +
      t["home.intro.beforePortfolio"] +
      t["home.intro.portfolio"] +
      t["home.intro.beforeBlog"] +
      t["home.intro.blog"] +
      t["home.intro.end"];

    expect(p1).toBe(
      "Soy Sergio, ingeniero de software enfocado en productos, IA y open source. Actualmente construyo Tyrell. Puedes ver mi trabajo en el portafolio y mis notas en el blog."
    );

    const p2 =
      t["home.social.prefix"] +
      "X" +
      t["home.social.xPunct"] +
      t["home.social.afterX"] +
      "GitHub" +
      t["home.social.githubPunct"] +
      t["home.social.beforeLinkedin"] +
      "LinkedIn" +
      t["home.social.end"];

    expect(p2).toBe("También me encuentras en X, GitHub y LinkedIn.");
  });
});

describe("Bayer-dithered social micro-icons vector masks", () => {
  const SIZES = [
    { label: "mobile 26x24", width: 26, height: 24 },
    { label: "desktop 30x26", width: 30, height: 26 },
  ] as const;

  test("preserves X hollow double-bar, center intersection, and open top/bottom wedges at mobile & desktop sizes", () => {
    expect(MICRO_CELL_SIZE).toBe(1.75);

    // Vector-space hollow slot inside TL->BR double bar stays clear
    expect(sampleSocialIconVector("x", 5.2, 3.2)).toBe(false);
    expect(sampleSocialIconVector("x", 2.4, 2.4)).toBe(true);
    expect(sampleSocialIconVector("x", 7.1, 2.4)).toBe(true);
    expect(sampleSocialIconVector("x", 12.0, 12.0)).toBe(true);

    for (const { width, height } of SIZES) {
      const cols = Math.ceil(width / MICRO_CELL_SIZE);
      const rows = Math.ceil(height / MICRO_CELL_SIZE);
      const mask = rasterizeSocialMask("x", cols, rows);

      // Center crossing is solid, top/bottom center wedges are empty
      expect(cellAt(mask, 0.5, 0.5)).toBeGreaterThan(0.6);
      expect(cellAt(mask, 0.5, 0.08)).toBe(0);
      expect(cellAt(mask, 0.5, 0.92)).toBe(0);
    }
  });

  test("preserves Octocat ears, valley between ears, rounded head, and asymmetric left tail", () => {
    // Vector-space anatomy checks
    expect(sampleSocialIconVector("github", 7.0, 4.5)).toBe(true); // left ear
    expect(sampleSocialIconVector("github", 19.0, 4.5)).toBe(true); // right ear
    expect(sampleSocialIconVector("github", 13.0, 3.0)).toBe(false); // gap between ears
    expect(sampleSocialIconVector("github", 13.0, 10.5)).toBe(true); // head center
    expect(sampleSocialIconVector("github", 4.5, 17.5)).toBe(true); // left tail
    expect(sampleSocialIconVector("github", 21.5, 17.5)).toBe(false); // no tail on right

    for (const { width, height } of SIZES) {
      const cols = Math.ceil(width / MICRO_CELL_SIZE);
      const rows = Math.ceil(height / MICRO_CELL_SIZE);
      const mask = rasterizeSocialMask("github", cols, rows);

      expect(cellAt(mask, 0.54, 0.44)).toBe(1); // solid head core
      expect(cellAt(mask, 0.54, 0.12)).toBeLessThan(0.2); // open gap between ears
      expect(cellAt(mask, 0.2, 0.74)).toBeGreaterThan(0.35); // left tail visible
      expect(cellAt(mask, 0.9, 0.74)).toBe(0); // right side empty
    }
  });

  test("preserves LinkedIn 'in' dot gap, inter-letter gutter, and open 'n' counter", () => {
    expect(sampleSocialIconVector("linkedin", 4.1, 4.3)).toBe(true); // 'i' dot
    expect(sampleSocialIconVector("linkedin", 4.1, 7.2)).toBe(false); // gap under 'i' dot
    expect(sampleSocialIconVector("linkedin", 4.1, 15.0)).toBe(true); // 'i' stem
    expect(sampleSocialIconVector("linkedin", 7.5, 15.0)).toBe(false); // gutter between 'i' and 'n'
    expect(sampleSocialIconVector("linkedin", 11.0, 15.0)).toBe(true); // 'n' left stem
    expect(sampleSocialIconVector("linkedin", 15.6, 17.0)).toBe(false); // open 'n' counter
    expect(sampleSocialIconVector("linkedin", 20.2, 17.0)).toBe(true); // 'n' right leg

    for (const { width, height } of SIZES) {
      const cols = Math.ceil(width / MICRO_CELL_SIZE);
      const rows = Math.ceil(height / MICRO_CELL_SIZE);
      const mask = rasterizeSocialMask("linkedin", cols, rows);

      expect(cellAt(mask, 0.65, 0.75)).toBe(0); // open counter inside 'n' never plugs up
    }
  });
});

describe("mountBayerSocialIcon lifecycle & reduced-motion rendering", () => {
  test("renders warm cream at rest, tints per brand on hover/focus under reduced motion, and cleans up cleanly", () => {
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevRO = globalThis.ResizeObserver;
    const prevIO = globalThis.IntersectionObserver;
    const prevRAF = globalThis.requestAnimationFrame;
    const prevCAF = globalThis.cancelAnimationFrame;

    let rafCount = 0;
    let roDisconnected = 0;
    let ioDisconnected = 0;

    try {
      (globalThis as unknown as Record<string, unknown>).window = {
        devicePixelRatio: 2,
        matchMedia: () => ({
          matches: true, // prefers-reduced-motion: reduce
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      };
      (globalThis as unknown as Record<string, unknown>).document = {
        hidden: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      (globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {
          roDisconnected++;
        }
      };
      (
        globalThis as unknown as Record<string, unknown>
      ).IntersectionObserver = class {
        constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
          cb([{ isIntersecting: true }]);
        }
        observe() {}
        disconnect() {
          ioDisconnected++;
        }
      };
      (globalThis as unknown as Record<string, unknown>).requestAnimationFrame =
        () => {
          rafCount++;
          return rafCount;
        };
      (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame =
        () => {};

      const expectedBrandRgb: Record<SocialIconKind, string> = {
        x: "rgba(255, 255, 255,",
        github: "rgba(196, 181, 253,",
        linkedin: "rgba(125, 211, 252,",
      };

      for (const kind of ["x", "github", "linkedin"] as const) {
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

        const fakeCanvas = {
          width: 0,
          height: 0,
          getBoundingClientRect: () => ({ width: 30, height: 26 }),
          getContext: () => fakeCtx,
        } as unknown as HTMLCanvasElement;

        const handle = mountBayerSocialIcon({
          canvas: fakeCanvas,
          container: {} as HTMLElement,
          icon: kind,
        });

        expect(fakeCanvas.width).toBe(60);
        expect(fakeCanvas.height).toBe(52);
        expect(rectCalls).toBeGreaterThan(40);
        // At rest: all dots render in warm cream #EEEEE2 (238, 238, 226)
        expect(
          fillStylesUsed.every((s) => s.startsWith("rgba(238, 238, 226,"))
        ).toBe(true);

        // Hover/focus active under reduced motion: synchronously re-renders in brand tint with 0 rAFs
        fillStylesUsed.length = 0;
        handle.setActive(true);
        expect(
          fillStylesUsed.some((s) => s.startsWith(expectedBrandRgb[kind]))
        ).toBe(true);
        expect(rafCount).toBe(0);

        handle.destroy();
        handle.destroy(); // idempotent
      }

      expect(roDisconnected).toBe(3);
      expect(ioDisconnected).toBe(3);
    } finally {
      (globalThis as unknown as Record<string, unknown>).window = prevWindow;
      (globalThis as unknown as Record<string, unknown>).document = prevDocument;
      (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
      (globalThis as unknown as Record<string, unknown>).IntersectionObserver =
        prevIO;
      (globalThis as unknown as Record<string, unknown>).requestAnimationFrame =
        prevRAF;
      (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame =
        prevCAF;
    }
  });
});

describe("Hero.astro social sculpture targets & 3D SDF emblems (X, GitHub, LinkedIn)", () => {
  test("wires data-sculpture-target='x' | 'github' | 'linkedin' alongside data-social-link in Hero.astro", () => {
    const heroSource = readFileSync(
      resolve(import.meta.dir, "../src/components/Hero.astro"),
      "utf8"
    );

    for (const social of ["x", "github", "linkedin"] as const) {
      const linkTagPattern = new RegExp(
        `<a\\b[^>]*data-social-link="${social}"[^>]*data-sculpture-target="${social}"[^>]*>`
      );
      expect(heroSource).toMatch(linkTagPattern);
      expect(heroSource).toContain(`value === "${social}"`);
    }
  });

  test("sdXLogo preserves hollow TL->BR double-beam slot, solid center crossing, and sharp open wedges", () => {
    // Center crossing is solid
    expect(sdXLogo(0, 0, 0, 0)).toBeLessThan(-0.08);

    // Open through-hole inside upper-left and lower-right hollow double-beam arms
    expect(sdXLogo(-0.33, 0.52, 0, 0)).toBeGreaterThan(0.08);
    expect(sdXLogo(0.33, -0.52, 0, 0)).toBeGreaterThan(0.08);

    // Solid parallel rails flanking the upper-left hollow slot
    expect(sdXLogo(-0.58, 0.52, 0, 0)).toBeLessThan(0);
    expect(sdXLogo(-0.1, 0.52, 0, 0)).toBeLessThan(0);

    // Solid TR -> BL crossing bar arms
    expect(sdXLogo(0.54, 0.68, 0, 0)).toBeLessThan(0);
    expect(sdXLogo(-0.54, -0.68, 0, 0)).toBeLessThan(0);

    // Sharp negative-space wedges top, bottom, left, and right
    expect(sdXLogo(0, 0.78, 0, 0)).toBeGreaterThan(0.14);
    expect(sdXLogo(0.12, 0.68, 0, 0)).toBeGreaterThan(0.16);
    expect(sdXLogo(0, -0.78, 0, 0)).toBeGreaterThan(0.14);
    expect(sdXLogo(-0.12, -0.68, 0, 0)).toBeGreaterThan(0.16);
    expect(sdXLogo(-0.66, 0, 0, 0)).toBeGreaterThan(0.15);
    expect(sdXLogo(0.66, 0, 0, 0)).toBeGreaterThan(0.15);
  });

  test("sdGitHubLogo preserves twin pointed cat ears, ear valley, pillowed head/torso, and left tentacle tail", () => {
    // Twin pointed ears hit, while the valley between them is open air
    expect(sdGitHubLogo(-0.37, 0.72, 0, 0)).toBeLessThan(0);
    expect(sdGitHubLogo(0.57, 0.72, 0, 0)).toBeLessThan(0);
    expect(sdGitHubLogo(0.1, 0.75, 0, 0)).toBeGreaterThan(0.08);

    // Rounded head dome (including exact center) and torso are solid 3D volumes
    expect(sdGitHubLogo(0.1, 0.16, 0, 0)).toBeLessThan(-0.2);
    expect(sdGitHubLogo(0.1, 0.16, 0.18, 0)).toBeLessThan(0);
    expect(sdGitHubLogo(0.1, -0.56, 0, 0)).toBeLessThan(-0.14);

    // Asymmetric S-curved tentacle tail on bottom-left; opposite right side stays clear
    expect(sdGitHubLogo(-0.63, -0.46, 0.06, 0)).toBeLessThan(0);
    expect(sdGitHubLogo(-0.82, -0.3, 0.06, 0)).toBeLessThan(0);
    expect(sdGitHubLogo(0.82, -0.46, 0.06, 0)).toBeGreaterThan(0.2);
  });

  test("sdLinkedInLogo & isLinkedInGlyphHit separate the raised 'in' monogram from the beveled plaque and open 'n' counter", () => {
    // Rounded-square plaque interior hits, while outside rounded corners misses
    expect(sdLinkedInLogo(0, 0, 0, 0)).toBeLessThan(-0.1);
    expect(sdLinkedInLogo(0.8, 0.8, 0, 0)).toBeGreaterThan(0.03);

    // Raised 3D 'in' monogram landmarks at z = +0.22 (protruding proud of the plaque face)
    const raisedHits: ReadonlyArray<readonly [number, number]> = [
      [-0.44, 0.4], // 'i' dot
      [-0.44, -0.2], // 'i' vertical stem
      [-0.03, -0.2], // 'n' left vertical stem
      [0.22, 0.06], // 'n' arch crown
      [0.47, -0.32], // 'n' right vertical leg
    ];
    for (const [x, y] of raisedHits) {
      expect(sdLinkedInLogo(x, y, 0.22, 0)).toBeLessThan(0);
      expect(isLinkedInGlyphHit(x, y, 0.22, 0)).toBe(true);
    }

    // Gap below 'i' dot, inter-letter gutter, and open 'n' counter stay recessed down to the sky-blue plaque
    const plaqueRecesses: ReadonlyArray<readonly [number, number]> = [
      [-0.44, 0.2], // gap under 'i' dot
      [-0.23, -0.2], // gutter between 'i' and 'n'
      [0.22, -0.32], // open counter inside 'n'
    ];
    for (const [x, y] of plaqueRecesses) {
      expect(sdLinkedInLogo(x, y, 0.23, 0)).toBeGreaterThan(0.03);
      expect(sdLinkedInLogo(x, y, 0.12, 0)).toBeLessThan(0);
      expect(isLinkedInGlyphHit(x, y, 0.14, 0)).toBe(false);
    }
  });

  test("morphs smoothly across all SculptureHighlight targets without NaN or Infinity", () => {
    const targets: readonly SculptureHighlight[] = [
      "pillar",
      "tyrell",
      "works",
      "blog",
      "x",
      "github",
      "linkedin",
      null,
    ];
    const sampleCoords = [-0.75, -0.32, 0, 0.35, 0.75] as const;
    const mixes = [0, 0.25, 0.5, 0.75, 1] as const;

    for (const from of targets) {
      for (const to of targets) {
        for (const mix of mixes) {
          for (const x of sampleCoords) {
            for (const y of sampleCoords) {
              const d = sampleSculptureMorph(from, to, mix, x, y, 0.08, 1.35);
              expect(Number.isFinite(d)).toBe(true);
            }
          }
        }
        // Endpoints match exact target SDFs
        expect(sampleSculptureMorph(from, to, 0, 0.12, -0.18, 0.05, 0.6)).toBeCloseTo(
          sampleSculptureTarget(from, 0.12, -0.18, 0.05, 0.6),
          6
        );
        expect(sampleSculptureMorph(from, to, 1, 0.12, -0.18, 0.05, 0.6)).toBeCloseTo(
          sampleSculptureTarget(to, 0.12, -0.18, 0.05, 0.6),
          6
        );
      }
    }
  });

  test("mountAsciiSculpture renders color-matched 3D ASCII emblems for x, github, and linkedin and returns to pillar", () => {
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevRO = globalThis.ResizeObserver;
    const prevIO = globalThis.IntersectionObserver;
    const prevRAF = globalThis.requestAnimationFrame;
    const prevCAF = globalThis.cancelAnimationFrame;

    try {
      (globalThis as unknown as Record<string, unknown>).window = {
        devicePixelRatio: 2,
        innerWidth: 1440,
        innerHeight: 900,
        matchMedia: () => ({
          matches: true,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      (globalThis as unknown as Record<string, unknown>).document = {
        hidden: false,
        documentElement: {
          addEventListener: () => {},
          removeEventListener: () => {},
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      (globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      };
      (
        globalThis as unknown as Record<string, unknown>
      ).IntersectionObserver = class {
        constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
          cb([{ isIntersecting: true }]);
        }
        observe() {}
        disconnect() {}
      };
      (globalThis as unknown as Record<string, unknown>).requestAnimationFrame =
        () => 1;
      (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame =
        () => {};

      const stylesUsed = new Set<string>();
      let glyphDraws = 0;
      const fakeCtx = {
        fillStyle: "",
        font: "",
        textAlign: "",
        textBaseline: "",
        setTransform() {},
        clearRect() {},
        fillText() {
          glyphDraws++;
          stylesUsed.add(this.fillStyle);
        },
      };

      const fakeCanvas = {
        width: 0,
        height: 0,
        getBoundingClientRect: () => ({ width: 380, height: 500 }),
        getContext: () => fakeCtx,
        addEventListener() {},
        removeEventListener() {},
      } as unknown as HTMLCanvasElement;

      const handle = mountAsciiSculpture({
        canvas: fakeCanvas,
        container: {} as HTMLElement,
      });

      // X: platinum (#F6F6F2) + pure white (#FFFFFF) specular ridges
      stylesUsed.clear();
      glyphDraws = 0;
      handle.setHighlight("x");
      expect(glyphDraws).toBeGreaterThan(400);
      expect(
        Array.from(stylesUsed).some((s) => s.startsWith("rgba(246, 246, 242,"))
      ).toBe(true);
      expect(
        Array.from(stylesUsed).some((s) => s.startsWith("rgba(255, 255, 255,"))
      ).toBe(true);

      // GitHub: sculpted violet (#a78bfa) + soft lavender (#c4b5fd) + warm cream (#EEEEE2) crests
      stylesUsed.clear();
      glyphDraws = 0;
      handle.setHighlight("github");
      expect(glyphDraws).toBeGreaterThan(500);
      expect(
        Array.from(stylesUsed).some((s) => s.startsWith("rgba(167, 139, 250,"))
      ).toBe(true);
      expect(
        Array.from(stylesUsed).some((s) => s.startsWith("rgba(196, 181, 253,"))
      ).toBe(true);
      expect(
        Array.from(stylesUsed).some((s) => s.startsWith("rgba(238, 238, 226,"))
      ).toBe(true);

      // LinkedIn: sky-blue plaque (#38bdf8 / #7dd3fc) + raised warm-cream (#EEEEE2) 'in' monogram
      stylesUsed.clear();
      glyphDraws = 0;
      handle.setHighlight("linkedin");
      expect(glyphDraws).toBeGreaterThan(700);
      expect(
        Array.from(stylesUsed).some((s) => s.startsWith("rgba(56, 189, 248,"))
      ).toBe(true);
      expect(
        Array.from(stylesUsed).some((s) => s.startsWith("rgba(125, 211, 252,"))
      ).toBe(true);
      expect(
        Array.from(stylesUsed).some((s) => s.startsWith("rgba(238, 238, 226,"))
      ).toBe(true);

      // Returning to Roman pillar ("pillar" or null) renders pure warm travertine cream (#EEEEE2)
      stylesUsed.clear();
      glyphDraws = 0;
      handle.setHighlight("pillar");
      expect(glyphDraws).toBeGreaterThan(600);
      expect(
        Array.from(stylesUsed).every((s) => s.startsWith("rgba(238, 238, 226,"))
      ).toBe(true);

      handle.destroy();
    } finally {
      (globalThis as unknown as Record<string, unknown>).window = prevWindow;
      (globalThis as unknown as Record<string, unknown>).document = prevDocument;
      (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
      (globalThis as unknown as Record<string, unknown>).IntersectionObserver =
        prevIO;
      (globalThis as unknown as Record<string, unknown>).requestAnimationFrame =
        prevRAF;
      (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame =
        prevCAF;
    }
  });
});

describe("Home mobile viewport layout (no unnecessary vertical scroll)", () => {
  test("Footer.astro wraps <footer> inside !hideSocialDock so no empty padded footer renders on Home", () => {
    const footerSource = readFileSync(
      resolve(import.meta.dir, "../src/components/Footer.astro"),
      "utf8"
    );

    expect(footerSource).toMatch(/!hideSocialDock\s*&&\s*\(\s*<footer\b/);
    expect(footerSource).toMatch(/<\/footer>\s*\)\s*\}/);
  });

  test("BaseLayout.astro gives center && hideNav <main> a vertical flex chain on mobile", () => {
    const layoutSource = readFileSync(
      resolve(import.meta.dir, "../src/layouts/BaseLayout.astro"),
      "utf8"
    );

    expect(layoutSource).toMatch(
      /hideNav\s*\?\s*"[^"]*\bflex\b[^"]*\bflex-col\b[^"]*\blg:flex-row\b[^"]*"\s*:\s*"flex justify-center items-center"/
    );
  });

  test("Hero.astro uses flex-bounded mobile sculpture sizing and absolute-positioned canvas", () => {
    const heroSource = readFileSync(
      resolve(import.meta.dir, "../src/components/Hero.astro"),
      "utf8"
    );

    const stageMatch = heroSource.match(
      /<div\b[^>]*class="([^"]*hero-sculpture-stage[^"]*)"[^>]*data-ascii-sculpture-stage[^>]*>/
    );
    expect(stageMatch).not.toBeNull();
    const stageClasses = stageMatch![1]!;
    for (const cls of ["flex-1", "min-h-[160px]", "max-h-[300px]"]) {
      expect(stageClasses).toContain(cls);
    }

    const canvasMatch = heroSource.match(
      /<canvas\b[^>]*class="([^"]*)"[^>]*data-ascii-sculpture[^>]*>/
    );
    expect(canvasMatch).not.toBeNull();
    expect(canvasMatch![1]!).toContain("absolute");
    expect(canvasMatch![1]!).toContain("inset-0");
  });

  test("Hero.astro keeps text at full navbar width and floats the pillar into the right gutter on wide screens", () => {
    const heroSource = readFileSync(
      resolve(import.meta.dir, "../src/components/Hero.astro"),
      "utf8"
    );

    const sectionMatch = heroSource.match(/<section\b[^>]*class="([^"]*)"[^>]*>/);
    expect(sectionMatch).not.toBeNull();
    const sectionClasses = sectionMatch![1]!;

    expect(sectionClasses).toContain("w-full");
    expect(sectionClasses).not.toMatch(/lg:grid|lg:w-\[|50vw|76rem/);

    // Editorial copy block spans the full centered column width without a narrower cap
    const copyMatch = heroSource.match(
      /<div\b[^>]*class="([^"]*z-10[^"]*)"[^>]*>\s*<h1\b/
    );
    expect(copyMatch).not.toBeNull();
    expect(copyMatch![1]!).toContain("w-full");
    expect(copyMatch![1]!).not.toContain("max-w-[42rem]");

    // Wide-screen right-gutter positioning keeps the pillar outside the text/navbar column
    expect(heroSource).toMatch(/@media\s*\(min-width:\s*1360px\)/);
    expect(heroSource).toContain("--hero-gutter: calc(50vw - 30rem);");
    expect(heroSource).toContain("left: calc(100% + (var(--hero-gutter-anchor) - var(--hero-stage-w)) / 2);");
  });
});
