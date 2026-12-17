import {
  siGo,
  siGooglemaps,
  siGrafana,
  siNextdotjs,
  siRabbitmq,
  siReact,
  siTurso,
  siTypescript,
} from "simple-icons";
import type { ImageMetadata } from "astro";
import favicon from "../../public/favicon.png";
import superset from "../assets/tiles/superset.png";
import striker from "../assets/tiles/striker.png";
import vontrack from "../assets/tiles/vontrack.webp";
import elyx from "../assets/tiles/elyx.png";
import t3code from "../assets/tiles/t3code.png";

/**
 * The Bayer-dithered dot-matrix icon tile shown next to every project, post,
 * and inline brand link.
 *
 * Content picks a tile with `icon: "<key>"` in frontmatter. Brand marks come
 * from simple-icons (a 24x24 path); the marks it does not ship (Oracle,
 * Tyrell, and our own snippet braces) are rasterized procedurally by
 * `src/libs/bayer-tiles.ts`; raster favicons are proportionally downscaled to
 * a 96px max side PNG in `Tile.astro` and sampled via `maskMode`.
 *
 * Each tile defines a brand `tint` used for rest/active dot coloring, an
 * optional `specular` highlight color for hover/focus shimmer, and (for raster
 * `"image"` tiles) an optional `maskMode` (`"contrast" | "luminance" | "gradient"`)
 * guiding raster-to-dot extraction.
 */
export type Tile =
  | {
      kind: "path";
      path: string;
      title: string;
      tint: string;
      specular?: string;
    }
  | {
      kind: "braces" | "oracle";
      title: string;
      tint: string;
      specular?: string;
    }
  | {
      kind: "tyrell";
      title: string;
      tint: string;
      specular?: string;
    }
  /** `maskMode` guides raster-to-dot extraction. */
  | {
      kind: "image";
      src: ImageMetadata;
      title: string;
      tint: string;
      specular?: string;
      maskMode?: "contrast" | "luminance" | "gradient";
    };

export const TILES: Record<string, Tile> = {
  go: {
    kind: "path",
    path: siGo.path,
    title: siGo.title,
    tint: "#38bdf8",
  },
  react: {
    kind: "path",
    path: siReact.path,
    title: siReact.title,
    tint: "#61dafb",
  },
  googlemaps: {
    kind: "path",
    path: siGooglemaps.path,
    title: siGooglemaps.title,
    tint: "#60a5fa",
  },
  turso: {
    kind: "path",
    path: siTurso.path,
    title: siTurso.title,
    tint: "#4ff8d2",
  },
  grafana: {
    kind: "path",
    path: siGrafana.path,
    title: siGrafana.title,
    tint: "#fb923c",
  },
  typescript: {
    kind: "path",
    path: siTypescript.path,
    title: siTypescript.title,
    tint: "#60a5fa",
  },
  rabbitmq: {
    kind: "path",
    path: siRabbitmq.path,
    title: siRabbitmq.title,
    tint: "#fb923c",
  },
  nextjs: {
    kind: "path",
    path: siNextdotjs.path,
    title: siNextdotjs.title,
    tint: "#f5f5f0",
  },

  snippet: {
    kind: "braces",
    title: "Snippet Manager",
    tint: "#a78bfa",
  },
  oracle: {
    kind: "oracle",
    title: "Oracle Cloud",
    tint: "#f87171",
  },
  tyrell: {
    kind: "tyrell",
    title: "Tyrell",
    tint: "#93c5fd",
    specular: "#e0f2fe",
  },

  portfolio: {
    kind: "image",
    src: favicon,
    title: "ga1az.com",
    tint: "#22d3ee",
    specular: "#c4b5fd",
    maskMode: "gradient",
  },
  superset: {
    kind: "image",
    src: superset,
    title: "Superset",
    tint: "#e5e5e5",
    maskMode: "contrast",
  },
  striker: {
    kind: "image",
    src: striker,
    title: "Striker",
    tint: "#f5f5f0",
    maskMode: "contrast",
  },
  vontrack: {
    kind: "image",
    src: vontrack,
    title: "Vontrack",
    tint: "#38bdf8",
    maskMode: "contrast",
  },
  elyx: {
    kind: "image",
    src: elyx,
    title: "Elyx",
    tint: "#60a5fa",
    maskMode: "luminance",
  },
  t3code: {
    kind: "image",
    src: t3code,
    title: "T3 Code",
    tint: "#f5f5f0",
    maskMode: "contrast",
  },
};
