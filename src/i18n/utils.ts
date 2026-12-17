import { DEFAULT_LANG, ui, type Lang, type UIKey } from "./ui";

/** The other half of the EN/ES pair. */
export const otherLang = (lang: Lang): Lang => (lang === "en" ? "es" : "en");

export const useTranslations = (lang: Lang) => (key: UIKey) => ui[lang][key];

/**
 * Prefixes a site path with the locale segment. English is the default
 * locale and lives at the root, so "/works" stays "/works" and only Spanish
 * becomes "/es/works". Mirrors `i18n.routing.prefixDefaultLocale: false`.
 */
export function localizePath(lang: Lang, path: string): string {
  if (lang === DEFAULT_LANG) return path;
  return path === "/" ? `/${lang}/` : `/${lang}${path}`;
}

/**
 * True when `href` is the section the visitor is in, in either language.
 * "/es/blog/" and "/blog/some-post" are both the writing section.
 */
export function isActivePath(currentPath: string, href: string): boolean {
  const section = (path: string) =>
    path
      .replace(/^\/(en|es)(?=\/|$)/, "")
      .split("/")
      .filter(Boolean)[0] ?? "";
  return section(currentPath) === section(href);
}

/** BCP 47 tag for Intl and <html lang>; Open Graph wants the underscore form. */
export const LOCALE: Record<Lang, { tag: string; og: string }> = {
  en: { tag: "en-US", og: "en_US" },
  es: { tag: "es-ES", og: "es_ES" },
};

export const formatDate = (date: Date, lang: Lang) =>
  new Intl.DateTimeFormat(LOCALE[lang].tag, { dateStyle: "full" }).format(date);

/**
 * Lowercase 3-letter month abbreviation ("abr", "ago", "jul" in es;
 * "apr", "aug", "jul" in en), stripping any trailing Intl period.
 */
export function formatMonthShort(date: Date, lang: Lang): string {
  return new Intl.DateTimeFormat(LOCALE[lang].tag, { month: "short" })
    .format(date)
    .replace(/\.$/, "")
    .slice(0, 3)
    .toLowerCase();
}

/**
 * Concise editorial date ("14 abr 2026" in es, "Apr 14, 2026" in en),
 * stripping any trailing period on Spanish month abbreviations.
 */
export function formatShortDate(date: Date, lang: Lang): string {
  return new Intl.DateTimeFormat(LOCALE[lang].tag, {
    day: "numeric",
    month: "short",
    year: "numeric",
  })
    .format(date)
    .replace(/\./g, "");
}

/**
 * Rough reading-time estimate in minutes (~220 wpm) from raw markdown body,
 * stripping fenced code blocks, HTML tags, and markdown punctuation.
 */
export function readingTimeMinutes(body: string | undefined): number {
  if (!body) return 1;
  const plain = body
    .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-zA-Z][^>]*>/g, " ")
    .replace(/[`#>*_~|-]+/g, " ")
    .trim();
  const wordCount = plain ? plain.split(/\s+/).length : 0;
  return Math.max(1, Math.round(wordCount / 220));
}

type Translatable = { id: string; data: { date: Date; language: Lang } };

/**
 * Posts exist as EN/ES pairs with no explicit key linking them: a pair shares
 * an identical `date` in frontmatter (the Timeline relies on the same
 * convention). Returns the counterpart, or undefined for a single-language post.
 */
export function findTranslation<T extends Translatable>(entry: T, all: T[]) {
  return all.find(
    (candidate) =>
      candidate.id !== entry.id &&
      candidate.data.language !== entry.data.language &&
      candidate.data.date.getTime() === entry.data.date.getTime()
  );
}

/**
 * Normalizes an Astro glob entry ID for a work item to its clean folder slug.
 * Astro 7's glob loader produces `"foo"` for `foo/index.md` and `"foo/indexes"`
 * for `foo/index.es.md` (github-slugger strips the dot in `index.es`).
 */
export function workSlug(entry: { id: string }): string {
  return entry.id.replace(/\/index(\.?es)?$/, "").replace(/\.es$/, "");
}
