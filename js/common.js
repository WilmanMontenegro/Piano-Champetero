// js/common.js — utilidades UI compartidas entre páginas
import {
  buildTickerInnerHtml,
  WHATSAPP_COMMUNITY_URL,
  WHATSAPP_COMMUNITY_LABEL,
  THEME_STORAGE_KEY,
  UPDATE_MODAL,
} from './site-config.js';
import { WHATSAPP_GROUP_ICON_SVG, WHATSAPP_FAB_ICON_SVG } from './whatsapp-group-icon.js';

// Apply stored theme ASAP (module still deferred — reduces flash)
try {
  const bootTheme = localStorage.getItem(THEME_STORAGE_KEY);
  if (bootTheme === 'dark' || bootTheme === 'light') {
    document.documentElement.setAttribute('data-theme', bootTheme);
  }
} catch { /* ignore */ }

function syncThemeToggleUi(theme) {
  const isDark = theme === 'dark';
  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btn.title = isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro';
    const icon = btn.querySelector('[data-theme-icon]');
    if (icon) {
      icon.classList.toggle('fa-moon', !isDark);
      icon.classList.toggle('fa-sun', isDark);
    }
    const label = btn.querySelector('[data-theme-label]');
    if (label) label.textContent = isDark ? 'Claro' : 'Oscuro';
  });
}

/** Persist Claro/Oscuro; `data-theme` on <html>. */
export function initTheme() {
  const root = document.documentElement;

  const apply = (theme) => {
    const next = theme === 'dark' ? 'dark' : 'light';
    root.setAttribute('data-theme', next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch { /* ignore */ }
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute('content', next === 'dark' ? '#121212' : '#00A859');
    syncThemeToggleUi(next);
    // Virtual controls «Más» must remeasure (label Claro/Oscuro width flips)
    root.dispatchEvent(new CustomEvent('themechange', { detail: { theme: next } }));
  };

  let stored = 'light';
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light') stored = raw;
  } catch { /* ignore */ }
  apply(stored);

  if (document.documentElement.dataset.themeToggleBound === '1') return;
  document.documentElement.dataset.themeToggleBound = '1';

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-theme-toggle]') : null;
    if (!btn) return;
    const cur = root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    apply(cur === 'dark' ? 'light' : 'dark');
  });
}

export function initNav() {
  return fetch('nav.html')
    .then(res => res.text())
    .then(html => {
      const navContainer = document.getElementById('nav-container');
      if (navContainer) {
        navContainer.innerHTML = html;
        const path = window.location.pathname.split('/').pop() || 'index.html';
        navContainer.querySelectorAll('a[href]').forEach(link => {
          if (link.getAttribute('href') === path) link.classList.add('active');
        });
        // Inicializar hamburger menu
        initHamburgerMenu();
      }
    })
  .catch((error) => { console.error('Error loading nav:', error); });
}

// Toggle menú hamburguesa — un solo binding global (evita listeners duplicados tras fetch async)
function initHamburgerMenu() {
  const hamburger = document.getElementById('nav-hamburger');
  const navMenu = document.getElementById('nav-menu');
  if (!hamburger || !navMenu) return;

  if (document.documentElement.dataset.navChromeBound === '1') return;
  document.documentElement.dataset.navChromeBound = '1';

  function setNavOpen(open) {
    const btn = document.getElementById('nav-hamburger');
    const menu = document.getElementById('nav-menu');
    if (!btn || !menu) return;
    btn.classList.toggle('active', open);
    menu.classList.toggle('active', open);
    document.documentElement.classList.toggle('nav-open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
    menu.setAttribute('aria-hidden', open ? 'false' : 'true');
  }

  function toggleNav() {
    const menu = document.getElementById('nav-menu');
    if (!menu) return;
    setNavOpen(!menu.classList.contains('active'));
  }

  document.addEventListener('click', (e) => {
    const btn = document.getElementById('nav-hamburger');
    const menu = document.getElementById('nav-menu');
    if (!btn || !menu) return;

    if (btn.contains(e.target)) {
      e.preventDefault();
      toggleNav();
      return;
    }

    if (menu.contains(e.target)) {
      if (e.target.closest('a')) setNavOpen(false);
      return;
    }

    if (menu.classList.contains('active')) setNavOpen(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setNavOpen(false);
  });
}

export function setYearFooter() {
  const yearFooter = document.getElementById('year-footer');
  if (yearFooter) yearFooter.textContent = new Date().getFullYear();
}

// Instala un listener de primer gesto del usuario. Esto no asume
// un AudioContext concreto, pero permite a módulos que creen
// audioCtx escuchar el evento 'user-gesture' para reanudar audio.
export function resumeOnUserGesture() {
  if (typeof document === 'undefined') return;
  const handler = () => {
    try { document.dispatchEvent(new CustomEvent('user-gesture')); } catch (e) { /* ignore */ }
  };
  // usar once:true para limpiarse automáticamente
  document.addEventListener('click', handler, { once: true, passive: true });
  document.addEventListener('touchstart', handler, { once: true, passive: true });
}

export function initHeader() {
  return fetch('header.html')
    .then(res => res.text())
    .then(html => {
      const headerContainer = document.getElementById('header-container');
      if (headerContainer) {
        headerContainer.innerHTML = html;
        // After loading header, init nav inside it
        return initNav();
      }
    })
    .catch((error) => { console.error('Error loading header:', error); });
}

// Robust loader: try to fetch header.html, on failure inject fallback header+nav
export async function loadHeader() {
  const headerContainer = document.getElementById('header-container');
  if (!headerContainer) return initNav();

  try {
    const res = await fetch('header.html');
    if (!res.ok) throw new Error('Header fetch failed: ' + res.status);
    const html = await res.text();
    headerContainer.innerHTML = html;
    await initNav();
    return;
  } catch (err) {
    console.error('loadHeader failed, injecting fallback header:', err);
    const fallback = `
      <div class="site-header-inner">
        <a href="index.html" class="site-brand" aria-label="Batería Champetera Virtual — Inicio">
          <img src="favicon.png" alt="" class="site-brand__logo" width="34" height="34">
          <span class="site-brand__name">Batería Champetera</span>
        </a>
        <div id="nav-container">
          <nav class="main-nav" aria-label="Navegación principal">
            <button class="nav-hamburger" id="nav-hamburger" type="button" aria-label="Abrir menú" aria-expanded="false" aria-controls="nav-menu">
              <span></span>
              <span></span>
              <span></span>
            </button>
            <ul class="nav-menu" id="nav-menu">
              <li><a href="index.html" id="nav-home">Inicio</a></li>
              <li><a href="virtual.html" id="nav-virtual">Batería</a></li>
              <li><a href="biblioteca.html" id="nav-library">Biblioteca</a></li>
              <li><a href="sobre-nosotros.html" id="nav-about">Nosotros</a></li>
              <li><a href="contactanos.html" id="nav-contact">Contacto</a></li>
              <li><a href="politicas-privacidad.html" id="nav-privacy">Políticas</a></li>
            </ul>
          </nav>
        </div>
        <button type="button" class="theme-toggle theme-toggle--header" data-theme-toggle aria-pressed="false" title="Cambiar a tema oscuro">
          <i class="fa-solid fa-moon" data-theme-icon aria-hidden="true"></i>
          <span data-theme-label>Oscuro</span>
        </button>
      </div>
    `;
    headerContainer.innerHTML = fallback;
    // mark active link
    const path = window.location.pathname.split('/').pop() || 'index.html';
    const link = headerContainer.querySelector(`a[href="${path}"]`);
    if (link) link.classList.add('active');
    // init hamburger
    initHamburgerMenu();
  }
}

/**
 * Rellena #contributor-ticker desde js/site-config.js (una sola fuente de mensajes).
 */
export function loadContributorTicker() {
  const root = document.getElementById('contributor-ticker');
  if (!root) return Promise.resolve();

  const pageFile = window.location.pathname.split('/').pop() || 'index.html';
  const inner = buildTickerInnerHtml(pageFile);
  root.innerHTML = `<div class="ticker-content">\n      ${inner}\n    </div>`;
  return Promise.resolve();
}

/** Floating WhatsApp join button — visible on all pages when URL is set. */
export function initWhatsAppFab() {
  if (!WHATSAPP_COMMUNITY_URL || document.getElementById('whatsapp-fab')) return;

  const link = document.createElement('a');
  link.id = 'whatsapp-fab';
  link.className = 'whatsapp-fab';
  link.href = WHATSAPP_COMMUNITY_URL;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute(
    'aria-label',
    `${WHATSAPP_COMMUNITY_LABEL} de Batería Champetera Virtual en WhatsApp`
  );
  link.innerHTML = `
    <span class="whatsapp-fab__icon">${WHATSAPP_FAB_ICON_SVG}</span>
    <span class="whatsapp-fab__label">${WHATSAPP_COMMUNITY_LABEL}</span>
  `;
  document.body.appendChild(link);
}

/** Premium one-time "Novedades" modal (index.html / virtual.html). */
export function initUpdateModal() {
  if (!UPDATE_MODAL || !UPDATE_MODAL.items?.length) return;
  const pageFile = window.location.pathname.split('/').pop() || 'index.html';
  if (!['index.html', 'virtual.html'].includes(pageFile)) return;
  if (document.getElementById('updates-modal')) return;

  const storageKey = `pianoChampeteroUpdatesModal_${UPDATE_MODAL.id}`;
  try {
    if (localStorage.getItem(storageKey) === '1') return;
  } catch { /* ignore */ }

  const modal = document.createElement('div');
  modal.id = 'updates-modal';
  modal.className = 'updates-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'updates-modal-title');

  const itemsHtml = UPDATE_MODAL.items
    .map(
      (item) => `
      <li class="updates-modal__item">
        <span class="updates-modal__icon" aria-hidden="true">
          <i class="${item.icon}"></i>
        </span>
        <div class="updates-modal__text">
          <strong>${item.title}</strong>
          <p>${item.desc}</p>
        </div>
      </li>`
    )
    .join('');

  modal.innerHTML = `
    <div class="updates-modal__card">
      <div class="updates-modal__hero">
        <button type="button" class="updates-modal__close" data-updates-close aria-label="Cerrar novedades">
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
        <h2 id="updates-modal-title" class="updates-modal__title">${UPDATE_MODAL.title}</h2>
        <p class="updates-modal__subtitle">${UPDATE_MODAL.subtitle}</p>
      </div>
      <div class="updates-modal__body">
        <ul class="updates-modal__list">${itemsHtml}</ul>
        <div class="updates-modal__actions">
          <a href="${UPDATE_MODAL.ctaHref}" class="updates-modal__primary" data-updates-cta>
            <i class="fa-solid fa-folder-open" aria-hidden="true"></i> ${UPDATE_MODAL.ctaLabel}
          </a>
          <button type="button" class="updates-modal__secondary" data-updates-close>
            ${UPDATE_MODAL.dismissLabel}
          </button>
        </div>
      </div>
    </div>
  `;

  const markSeen = () => {
    try { localStorage.setItem(storageKey, '1'); } catch { /* ignore */ }
  };

  const closeModal = () => {
    markSeen();
    modal.classList.remove('is-open');
    window.setTimeout(() => modal.remove(), 220);
  };

  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      closeModal();
      return;
    }
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('[data-updates-close]')) {
      closeModal();
      return;
    }
    if (target?.closest('[data-updates-cta]')) {
      markSeen();
    }
  });

  const onKeydown = (e) => {
    if (e.key === 'Escape' && document.getElementById('updates-modal')) {
      document.removeEventListener('keydown', onKeydown);
      closeModal();
    }
  };
  document.addEventListener('keydown', onKeydown);

  document.body.appendChild(modal);
  requestAnimationFrame(() => modal.classList.add('is-open'));
}

/** Header + nav + cinta — llamar al inicio de cada página */
export async function initSiteChrome() {
  await Promise.all([loadHeader(), loadContributorTicker()]);
  initHamburgerMenu();
  initWhatsAppFab();
  initUpdateModal();
  initTheme();
}

// ===== Barra de carga =====
// El CSS crítico vive inline en cada HTML para pintar antes de cualquier request.
// Aquí solo se mueve el progreso y se retira cuando el chrome está listo.
//
// Regla anti-parpadeo: si la página carga en menos de FLASH_GUARD_MS, la barra
// nunca llega a verse. Un flash de 80ms se percibe como fallo, no como carga.

let loaderDone = false;
const FLASH_GUARD_MS = 220;

/** @param {number} pct 0..100 */
export function setLoaderProgress(pct) {
  const bar = document.getElementById('page-loader-bar');
  const label = document.getElementById('page-loader-pct');
  const value = Math.max(0, Math.min(100, Math.round(pct)));
  if (bar) bar.style.width = `${value}%`;
  if (label) label.textContent = `${value}%`;
}

function removeLoader() {
  const loader = document.getElementById('page-loader');
  if (!loader) return;
  loader.classList.add('is-done');
  window.setTimeout(() => loader.remove(), 400);
}

export function hidePageLoader() {
  if (loaderDone) return;
  loaderDone = true;
  setLoaderProgress(100);
  // Si cargó antes de FLASH_GUARD_MS nunca se vio: se retira sin transición.
  removeLoader();
}

/** Retira el loader aunque el chrome falle (nunca dejar la página tapada). */
export function releasePageLoader() {
  if (document.readyState === 'complete') {
    hidePageLoader();
    return;
  }
  window.addEventListener('load', hidePageLoader, { once: true });
  // Red de seguridad: si `load` no dispara (imagen colgada), soltar a los 4s.
  window.setTimeout(hidePageLoader, 4000);
}

// El CSS la mantiene tapada hasta que confirmamos que la carga es lenta.
(function armLoaderGuard() {
  if (typeof document === 'undefined') return;
  const loader = document.getElementById('page-loader');
  if (!loader) return;
  loader.style.opacity = '0';
  window.setTimeout(() => {
    if (loaderDone) return;
    loader.style.opacity = '';
  }, FLASH_GUARD_MS);
})();
