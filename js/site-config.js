/**
 * Site-wide parameters — edit here for copy, timing, and ticker credits.
 * Code in English; user-facing strings in Spanish (es-419).
 */

/** Viewport breakpoints — must match styles/tokens.css */
export const BREAKPOINT_DESKTOP_MIN_PX = 1024;
export const BREAKPOINT_TABLET_MIN_PX = 768;
/** Max viewport width for mobile nav (hamburger below tablet). */
export const NAV_MOBILE_MAX_PX = 767;
/* Play UI / pads: ONLY width tiers — ≤767 mobile | 768–1023 tablet | ≥1024 desktop.
 * No height/landscape MQs for pad layout or kit chrome. */

/**
 * WhatsApp Community invite link (Comunidades → enlace de invitación).
 * Leave empty to hide ticker line and contact CTA until the community is live.
 */
export const WHATSAPP_COMMUNITY_URL = 'https://chat.whatsapp.com/FdIeGLgoxfJDERn8ISQS1j';

/** Label for floating WhatsApp button (es-419). */
export const WHATSAPP_COMMUNITY_LABEL = 'Únete al grupo';

/** localStorage: `light` | `dark` — theme toggle (Claro / Oscuro). */
export const THEME_STORAGE_KEY = 'pianoChampeteroTheme';

export const AUDIO_UI = {
  hitFlashMs: 105,
  /** Same pad: min ms between hits (ghost-tap shield). Lower = tighter rolls on mobile. */
  retriggerMaskMs: 28,
  /**
   * Note repeat (MPC "Note Repeat") — off by default; user enables "Redoble" in UI.
   * Speed dial maps slider 0..100 → maxMs..minMs (0=lento, 100=rápido).
   * Anchors @ 120 BPM: 1/32=62.5, 1/16=125, 1/8=250.
   */
  noteRepeat: {
    enabled: false,
    intervalMs: 125,
    minMs: 62.5,
    maxMs: 250,
  },
  /**
   * Sampler speed (Web Audio playbackRate).
   * Default UI: spring slider (hold + drag; release → 1). Checkbox "Fijo" locks value.
   */
  playbackRate: {
    min: 0.5,
    max: 2,
    default: 1,
  },
};

/**
 * Site collaborators — single source for ticker + Sobre nosotros.
 * APPEND ONLY: never remove entries; only add new ones.
 *
 * @typedef {{
 *   id: string,
 *   name: string,
 *   credit: string,
 *   thanksFor: string,
 *   emoji?: string,
 *   pages?: string[],
 *   noTicker?: boolean,
 * }} Contributor
 */

/** @type {Contributor[]} */
export const CONTRIBUTORS = [
  {
    id: 'dominick-sonidos',
    name: 'Dominick',
    credit: 'sonidos de la batería',
    thanksFor: 'por los sonidos de la batería',
    emoji: '🥁',
  },
  {
    id: 'alekey-grabacion',
    name: 'Alekey',
    credit: 'idea de grabar lo que tocás en la batería',
    thanksFor: 'por la idea de grabar lo que tocás en la batería',
    emoji: '🎙️',
  },
  {
    id: 'cesar-mobile-iphone',
    name: 'Cesar Garay',
    credit: 'sugerencia para mejorar la vista móvil en iPhone',
    thanksFor: 'por sugerir arreglar la vista móvil para usarla mejor en iPhone',
    emoji: '📱',
  },
  {
    id: 'marvin-barraz-mejoras',
    name: 'Marvin Barraz',
    credit: 'sugirió el deslizar táctil para encadenar golpes y la barra de velocidad',
    thanksFor: 'por sugerir el deslizar táctil entre pads y la barra de velocidad',
    emoji: '⚡',
    noTicker: true,
  },
];

/** @deprecated Use CONTRIBUTORS — kept for older docs/imports. */
export const TICKER_CONTRIBUTORS = CONTRIBUTORS;

/**
 * Dismissible "Novedades" modal shown once on index/virtual.
 * Bump `id` to show a fresh release announcement to returning users. Set `null` to disable.
 */
export const UPDATE_MODAL = {
  id: '2026-12-25-v347-modal',
  title: '¡Lo nuevo en la batería!',
  subtitle: 'Actualización de diciembre · Gratis para toda la comunidad',
  ctaHref: 'biblioteca.html',
  ctaLabel: 'Explorar biblioteca',
  dismissLabel: '¡A tocar!',
  items: [
    {
      icon: 'fa-solid fa-file-zipper',
      title: 'Biblioteca con pestañas y descarga en ZIP',
      desc: '2,956 archivos WAV y MP3 organizados por pack. Escucha en un clic y descarga suelto o en ZIP, sin contraseñas.',
    },
    {
      icon: 'fa-solid fa-music',
      title: '+346 sonidos nuevos del Casio SK-5',
      desc: 'Los 8 bancos de notas (chorus, flauta, pipe organ, trompetas, vibráfono, super, dog y piano), voces, efectos y pistas.',
    },
    {
      icon: 'fa-solid fa-bolt',
      title: 'Toque más rápido y arreglo para iPhone',
      desc: 'Respuesta táctil directa, recorte automático de silencio inicial y audio en iPhone incluso en modo silencio.',
    },
  ],
};

/** Legacy export kept for compatibility; disabled in favor of UPDATE_MODAL. */
export const UPDATE_BANNER = null;

/**
 * Static ticker lines (HTML allowed for links).
 * @type {{ id: string, html: string }[]}
 */
export const TICKER_STATIC_LINES = [
  {
    id: 'dec-2026-library-sk5',
    html: '🎉 ¡Nuevo! <strong>Biblioteca de sonidos</strong> con descarga en ZIP + <strong>346 sonidos SK-5</strong> nuevos <a href="biblioteca.html">explorar</a>',
  },
  {
    id: 'dec-2026-mobile-ios',
    html: '⚡ Mejoramos la respuesta táctil en celular y el audio en <strong>iPhone</strong> (incluso en modo silencio)',
  },
];

/** virtual.html uses the same copy with direct link to Biblioteca */
export const TICKER_STATIC_LINES_VIRTUAL = [
  {
    id: 'dec-2026-library-sk5',
    html: '🎉 ¡Nuevo! <strong>Biblioteca de sonidos</strong> con descarga en ZIP + <strong>346 sonidos SK-5</strong> nuevos <a href="biblioteca.html">explorar</a>',
  },
  {
    id: 'dec-2026-mobile-ios',
    html: '⚡ Mejoramos la respuesta táctil en celular y el audio en <strong>iPhone</strong> (incluso en modo silencio)',
  },
];

/**
 * @param {string} [pageFile] e.g. "index.html"
 * @returns {{ html: string }[]}
 */
function buildStaticTickerLines(baseLines) {
  if (!WHATSAPP_COMMUNITY_URL) return baseLines;
  const href = escapeHtml(WHATSAPP_COMMUNITY_URL);
  return [
    {
      id: 'whatsapp-community',
      html: `¡Únete al <a href="${href}" target="_blank" rel="noopener noreferrer">grupo de WhatsApp</a>! Comparte ritmos, ideas y vacila con la comunidad champetera 🥁`,
    },
    ...baseLines,
  ];
}

export function getTickerSegments(pageFile = '') {
  const file = pageFile || 'index.html';
  const base = file === 'virtual.html' ? TICKER_STATIC_LINES_VIRTUAL : TICKER_STATIC_LINES;
  const staticLines = buildStaticTickerLines(base);

  // ponytail: la cinta solo lleva anuncios útiles; los agradecimientos viven en Sobre nosotros
  return staticLines.map((line) => ({ html: line.html }));
}

/**
 * Fill Sobre nosotros `#contributors .contributors-list` from CONTRIBUTORS.
 * @param {ParentNode} [root=document]
 */
export function renderContributorsList(root = document) {
  const list = root.querySelector('#contributors .contributors-list');
  if (!list) return;
  list.replaceChildren(
    ...CONTRIBUTORS.map((c) => {
      const li = document.createElement('li');
      const strong = document.createElement('strong');
      strong.textContent = c.name;
      li.append(strong, document.createTextNode(` — ${c.credit}${c.emoji ? ` ${c.emoji}` : ''}`));
      return li;
    })
  );
}

/**
 * @param {string} [pageFile]
 * @returns {string}
 */
export function buildTickerInnerHtml(pageFile) {
  const segments = getTickerSegments(pageFile);
  const loop = [...segments, ...segments];
  return loop
    .map((seg, i) => {
      const item = `<span class="ticker-item">${seg.html}</span>`;
      const sep = i < loop.length - 1 ? '<span class="ticker-separator">•</span>' : '';
      return item + sep;
    })
    .join('\n      ');
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
