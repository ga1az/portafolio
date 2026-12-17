/**
 * Every string the site chrome renders, in both languages.
 *
 * Post and project bodies are NOT here — they live in src/content and carry
 * their own `language` in frontmatter. This file only covers the frame around
 * them: navigation, the home intro, archive headings, labels.
 *
 * `en` defines the key set; `es` is type-checked against it, so a missing
 * translation fails `astro check` instead of leaking English into /es/.
 */
export const LANGUAGES = ["en", "es"] as const;
export type Lang = (typeof LANGUAGES)[number];
export const DEFAULT_LANG: Lang = "en";

const en = {
  "site.description": "Sergio Galaz's personal website",

  // The switch on the *other* language's pages shows the two-letter code and
  // carries this as its accessible name.
  "lang.readIn": "Read in English",

  "nav.home": "Home",
  "nav.works": "Works",
  "nav.blog": "Blog",

  // Unified two-tone editorial intro on the home page, split around the
  // interactive Tyrell, portfolio, and blog inline elements.
  "home.intro.greeting": "I'm Sergio,",
  "home.intro.bio":
    " a software engineer focused on products, AI, and open source. ",
  "home.intro.building": "Currently building ",
  "home.intro.buildingPeriod": ".",
  "home.intro.beforePortfolio": " Explore my work in the ",
  "home.intro.portfolio": "portfolio",
  "home.intro.beforeBlog": " and my notes on the ",
  "home.intro.blog": "blog",
  "home.intro.end": ".",

  // Secondary home paragraph with inline Bayer-dithered social links.
  "home.social.prefix": "You can also find me on ",
  "home.social.xPunct": ",",
  "home.social.afterX": " ",
  "home.social.githubPunct": ",",
  "home.social.beforeLinkedin": " and ",
  "home.social.end": ".",

  // Tagline on the Tyrell hover card, in that site's own words.
  "home.preview.building": "Operating system for governed AI agents",

  // The hover cards on the two inline links above.
  "home.preview.posts": "Latest posts",
  "home.preview.postsCount": "{n} posts",
  "home.preview.readAll": "Read all",
  "home.preview.works": "Recent work",
  "home.preview.worksCount": "{n} projects",

  "works.title": "Works",
  "work.live": "Live",

  // Accessible name of the social-links dock in the footer.
  "footer.social": "Social links",

  // Subtle bottom-right live presence & unique-visitor HUD (PresenceStage.astro).
  "metrics.label": "Site activity",
  "metrics.online": "{n} online",
  "metrics.visitor": "{n} visitor",
  "metrics.visitors": "{n} visitors",
  "metrics.selfTag": "YOU",
  "metrics.last30d": "{n} in 30d",

  // Accessible name of the floating scroll-minimap rail on archive pages.
  "rail.label": "Quick navigation",

  "notFound.title": "Page not found",
  "notFound.body": "The link may be broken, or the page may have moved.",
  "notFound.home": "Back home",
} as const;

export type UIKey = keyof typeof en;

const es: Record<UIKey, string> = {
  "site.description": "Sitio personal de Sergio Galaz",

  "lang.readIn": "Leer en español",

  "nav.home": "Inicio",
  "nav.works": "Proyectos",
  "nav.blog": "Blog",

  "home.intro.greeting": "Soy Sergio,",
  "home.intro.bio":
    " ingeniero de software enfocado en productos, IA y open source. ",
  "home.intro.building": "Actualmente construyo ",
  "home.intro.buildingPeriod": ".",
  "home.intro.beforePortfolio": " Puedes ver mi trabajo en el ",
  "home.intro.portfolio": "portafolio",
  "home.intro.beforeBlog": " y mis notas en el ",
  "home.intro.blog": "blog",
  "home.intro.end": ".",

  "home.social.prefix": "También me encuentras en ",
  "home.social.xPunct": ",",
  "home.social.afterX": " ",
  "home.social.githubPunct": "",
  "home.social.beforeLinkedin": " y ",
  "home.social.end": ".",

  "home.preview.building": "Sistema operativo de agentes de IA gobernados",

  "home.preview.posts": "Últimos posts",
  "home.preview.postsCount": "{n} posts",
  "home.preview.readAll": "Ver todos",
  "home.preview.works": "Trabajo reciente",
  "home.preview.worksCount": "{n} proyectos",

  "works.title": "Proyectos",
  "work.live": "Ver sitio",

  "footer.social": "Redes",
  "metrics.label": "Actividad del sitio",
  "metrics.online": "{n} en línea",
  "metrics.visitor": "{n} visitante",
  "metrics.visitors": "{n} visitantes",
  "metrics.selfTag": "TÚ",
  "metrics.last30d": "{n} en 30d",
  "rail.label": "Navegación rápida",

  "notFound.title": "Página no encontrada",
  "notFound.body": "El link puede estar roto o la página se movió.",
  "notFound.home": "Volver al inicio",
};

export const ui: Record<Lang, Record<UIKey, string>> = { en, es };
