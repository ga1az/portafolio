import type { MarkdownHeading } from "astro";
import type { RailItem } from "../components/ScrollRail.astro";

const MAX_SUMMARY_LENGTH = 180;
const VOID_HTML_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function stripMarkdown(input: string): string {
  return input
    // Remove leading blockquote and list markers
    .replace(/^\s*(?:>\s*)+/, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
    // Remove inline images
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "")
    // Unwrap markdown links: [label](url) -> label
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // Unwrap reference-style links: [label][ref] -> label
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    // Unwrap inline code
    .replace(/`+([^`]+)`+/g, "$1")
    // Unwrap bold, italic, and strikethrough
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(?<!\w)__([^_]+)__(?!\w)/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/(?<!\w)_([^_]+)_(?!\w)/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    // Strip inline HTML tags
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    // Unescape common markdown punctuation escapes
    .replace(/\\([\\`*_{}[\]()#+\-.!>])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateSummary(text: string): string {
  if (text.length <= MAX_SUMMARY_LENGTH) return text;
  const slice = text.slice(0, MAX_SUMMARY_LENGTH);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= 120 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\-—]+$/, "").trimEnd()}…`;
}

function normalizeHeadingText(text: string): string {
  return stripMarkdown(text).replace(/\s+/g, " ").trim();
}

function isStandaloneImage(trimmed: string): boolean {
  return /^!\[[^\]]*\]\([^)]*\)\s*$/.test(trimmed);
}

function isThematicBreak(trimmed: string): boolean {
  return /^(?:[-*_]\s*){3,}$/.test(trimmed);
}

function isTableLine(trimmed: string): boolean {
  return trimmed.startsWith("|");
}

function isCalloutMarker(trimmed: string): boolean {
  return /^>\s*\[![a-zA-Z]+\]/.test(trimmed);
}

function isFenceOpen(trimmed: string): { char: string; len: number } | null {
  const match = trimmed.match(/^(`{3,}|~{3,})/);
  if (!match) return null;
  return { char: match[1][0], len: match[1].length };
}

function isFenceClose(
  trimmed: string,
  fence: { char: string; len: number },
): boolean {
  const re = new RegExp(`^${fence.char}{${fence.len},}\\s*$`);
  return re.test(trimmed);
}

function extractSectionSummary(lines: string[], startIndex: number): string {
  let i = startIndex;

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    // Stop at the next heading
    if (/^#{1,6}\s+/.test(trimmed)) return "";

    // Skip blank lines, thematic breaks, standalone images, tables, callout markers
    if (
      !trimmed ||
      isThematicBreak(trimmed) ||
      isStandaloneImage(trimmed) ||
      isTableLine(trimmed) ||
      isCalloutMarker(trimmed)
    ) {
      i++;
      continue;
    }

    // Skip fenced code blocks
    const fence = isFenceOpen(trimmed);
    if (fence) {
      i++;
      while (i < lines.length && !isFenceClose(lines[i].trim(), fence)) {
        i++;
      }
      i++;
      continue;
    }

    // Skip HTML comments
    if (trimmed.startsWith("<!--")) {
      while (i < lines.length && !lines[i].includes("-->")) {
        i++;
      }
      i++;
      continue;
    }

    // Skip raw HTML blocks (<figure>, <div>, <iframe>, etc.)
    const htmlOpen = trimmed.match(/^<([a-zA-Z][\w-]*)(?:\s[^>]*)?>/);
    if (htmlOpen) {
      const tag = htmlOpen[1].toLowerCase();
      const closeRe = new RegExp(`</${tag}\\s*>`, "i");
      if (
        VOID_HTML_TAGS.has(tag) ||
        /\/>\s*$/.test(trimmed) ||
        closeRe.test(trimmed)
      ) {
        i++;
        continue;
      }
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) {
        if (/^#{1,6}\s+/.test(lines[i].trim())) return "";
        i++;
      }
      i++;
      continue;
    }

    // Found the first meaningful paragraph or bullet item
    const isListItem = /^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]);
    const parts: string[] = [stripMarkdown(lines[i])];
    i++;

    while (i < lines.length) {
      const nextRaw = lines[i];
      const next = nextRaw.trim();
      if (
        !next ||
        /^#{1,6}\s+/.test(next) ||
        isFenceOpen(next) ||
        isStandaloneImage(next) ||
        isThematicBreak(next) ||
        isTableLine(next) ||
        isCalloutMarker(next) ||
        /^<[a-zA-Z]/.test(next) ||
        next.startsWith("<!--")
      ) {
        break;
      }
      // For a bullet item, stop before the next bullet; for a paragraph, stop before a list starts
      if (/^\s*(?:[-*+]|\d+\.)\s+/.test(nextRaw)) {
        break;
      }
      if (isListItem && !/^\s+/.test(nextRaw)) {
        break;
      }
      const cleaned = stripMarkdown(nextRaw);
      if (cleaned) parts.push(cleaned);
      i++;
    }

    const joined = parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    if (joined) {
      return truncateSummary(joined);
    }
  }

  return "";
}

function findHeadingLineIndex(
  lines: string[],
  heading: MarkdownHeading,
  fromIndex: number,
): number {
  const targetText = heading.text.replace(/\s+/g, " ").trim();
  let activeFence: { char: string; len: number } | null = null;

  for (let i = fromIndex; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    if (activeFence) {
      if (isFenceClose(trimmed, activeFence)) {
        activeFence = null;
      }
      continue;
    }

    const fence = isFenceOpen(trimmed);
    if (fence) {
      activeFence = fence;
      continue;
    }

    const match = trimmed.match(/^(#{2,3})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    if (match[1].length !== heading.depth) continue;

    if (normalizeHeadingText(match[2]) === targetText) {
      return i;
    }
  }

  return -1;
}

export function buildArticleRailItems(
  title: string,
  description: string,
  body: string | undefined,
  headings: MarkdownHeading[],
): RailItem[] {
  const filtered = headings.filter((h) => h.depth >= 2 && h.depth <= 3);
  if (filtered.length === 0) return [];

  const lines = body ? body.split(/\r?\n/) : [];
  let cursor = 0;

  const sectionItems: RailItem[] = filtered.map((heading) => {
    let summary = "";
    if (lines.length > 0) {
      const headingIdx = findHeadingLineIndex(lines, heading, cursor);
      if (headingIdx !== -1) {
        summary = extractSectionSummary(lines, headingIdx + 1);
        cursor = headingIdx + 1;
      }
    }

    return {
      id: heading.slug,
      title: heading.text,
      summary,
    };
  });

  return [{ id: "article-top", title, summary: description }, ...sectionItems];
}
