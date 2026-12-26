/**
 * Biblioteca pública de sonidos: escuchar, seleccionar y descargar.
 * Los packs se derivan de los orígenes reales en sampler-redirects.js
 * (en producción samplers/ es plano; las carpetas de origen viven ahí).
 */
import { initSiteChrome, setYearFooter, resumeOnUserGesture, setLoaderProgress, releasePageLoader } from './common.js';
import { loadSamplerCatalog } from './sampler-browser.js';
import { SAMPLER_REDIRECTS } from './sampler-redirects.js';
import { samplerUrl, samplerBasename } from './sampler-path.js';
import { previewSamplerPath, stopSamplerPreview } from './sampler-preview.js';
import { initAudioBus, connectHitToOutput } from './audio-bus.js';
import { WHATSAPP_COMMUNITY_URL } from './site-config.js';

const SIN_PACK = 'Sin pack clasificado';
const ALL_PACKS = '__ALL__';
const PAGE_SIZE = 150;
const LARGE_SELECTION = 120;
const WA_GATE_STORAGE_KEY = 'pianoChampeteroLibraryWaGate';

/** @type {(() => void) | null} */
let pendingDownloadAction = null;

function isWaGatePassed() {
  if (!WHATSAPP_COMMUNITY_URL) return true;
  try {
    return localStorage.getItem(WA_GATE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function markWaGatePassed() {
  try {
    localStorage.setItem(WA_GATE_STORAGE_KEY, '1');
  } catch { /* ignore */ }
}

function openWaGateModal(onUnlock) {
  const modal = document.getElementById('library-wa-modal');
  const joinLink = document.getElementById('library-wa-join');
  if (!modal || !WHATSAPP_COMMUNITY_URL) {
    onUnlock();
    return;
  }
  if (joinLink instanceof HTMLAnchorElement) joinLink.href = WHATSAPP_COMMUNITY_URL;
  pendingDownloadAction = onUnlock;
  modal.hidden = false;
  joinLink?.focus();
}

function closeWaGateModal() {
  const modal = document.getElementById('library-wa-modal');
  if (modal) modal.hidden = true;
  pendingDownloadAction = null;
}

function unlockAndRunPendingDownload() {
  const action = pendingDownloadAction;
  markWaGatePassed();
  closeWaGateModal();
  if (action) action();
}

function triggerSingleDownload(href, filename) {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** @param {string} text */
export function foldText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Pack/máquina de una ruta vieja: GALERIA CHAMPETA/<máquina>/… → <máquina>;
 * el resto → su primera carpeta (FDY es envoltura y se salta).
 * @param {string} oldPath
 * @returns {string}
 */
export function packLabelFromOldPath(oldPath) {
  const parts = String(oldPath || '').split('/').map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 1) return SIN_PACK;
  let folders = parts.slice(0, -1);
  if (folders[0] === 'FDY' && folders.length > 1) folders = folders.slice(1);
  if (folders[0] === 'GALERIA CHAMPETA') {
    return folders.length > 1 ? folders[1] : 'GALERIA CHAMPETA';
  }
  return folders[0];
}

/** Origen → pack para cada archivo actual (nombre plano). */
function buildPackByFileName() {
  const byName = new Map(); // basename lower -> string[] packs en orden
  for (const [oldPath, current] of Object.entries(SAMPLER_REDIRECTS)) {
    const pack = packLabelFromOldPath(oldPath);
    const keys = [String(current).toLowerCase(), samplerBasename(String(current)).toLowerCase()];
    for (const key of keys) {
      if (!key) continue;
      const list = byName.get(key) || [];
      if (!list.includes(pack)) list.push(pack);
      byName.set(key, list);
    }
  }
  return byName;
}

/**
 * @param {{path: string, name: string, folder?: string}} file
 * @param {Map<string, string[]>} packByName
 * @returns {string}
 */
export function choosePackLabel(file, packByName) {
  const candidates = packByName.get(String(file.path).toLowerCase())
    || packByName.get(samplerBasename(String(file.path)).toLowerCase())
    || [];
  const real = candidates.find((p) => p !== SIN_PACK);
  if (real) return real;
  if (candidates.length) return candidates[0];
  if (file.folder) return packLabelFromOldPath(`${file.folder}/x`);
  return SIN_PACK;
}

/* ================= ZIP mínimo (método stored, sin dependencias) ================= */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** @param {Uint8Array} bytes @returns {number} CRC-32 sin signo */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosDate, dosTime };
}

/**
 * Arma un ZIP (sin compresión) listo para descargar como Blob.
 * @param {{name: string, data: Uint8Array}[]} entries
 * @returns {Blob}
 */
export function buildStoredZip(entries) {
  const encoder = new TextEncoder();
  const { dosDate, dosTime } = dosDateTime(new Date());
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, entry.data);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, dosTime, true);
    cen.setUint16(14, dosDate, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, size, true);
    cen.setUint32(24, size, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);

    offset += 30 + nameBytes.length + size;
  }
  const centralStart = offset;
  let centralSize = 0;
  for (const c of central) centralSize += c.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, centralStart, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

/**
 * Nombre dentro del ZIP: «Pack/archivo», con sufijo (2), (3)… si ya existe.
 * @param {string} pack @param {string} basename @param {Set<string>} used
 * @returns {string}
 */
export function zipEntryName(pack, basename, used) {
  const folder = String(pack || SIN_PACK).replace(/[\\/:*?"<>|›]/g, '-').trim() || SIN_PACK;
  let candidate = `${folder}/${basename}`;
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  const dot = basename.lastIndexOf('.');
  const stem = dot > 0 ? basename.slice(0, dot) : basename;
  const ext = dot > 0 ? basename.slice(dot) : '';
  for (let n = 2; ; n++) {
    candidate = `${folder}/${stem} (${n})${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

/* ================= Página ================= */

const state = {
  packs: [], // [{ name, files: [{ path, name, clean, ext, pack }] }]
  packOfPath: new Map(),
  query: '',
  activePack: ALL_PACKS,
  selected: new Set(),
  playingPath: '',
  shownByPack: new Map(), // pack -> archivos visibles según filtro actual
  observers: [],
};

let audioCtx = null;
let playTimer = 0;
let zipping = false;

function ensureAudio() {
  try {
    if (navigator.audioSession && navigator.audioSession.type !== 'playback') {
      navigator.audioSession.type = 'playback';
    }
  } catch { /* ignore */ }
  if (!audioCtx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    audioCtx = new Ctor();
    initAudioBus(audioCtx);
  }
  if (audioCtx.state !== 'running') void audioCtx.resume();
  return audioCtx;
}

const bufferCache = new Map();
function loadBuffer(url) {
  if (!bufferCache.has(url)) {
    bufferCache.set(url, (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const arrayBuffer = await res.arrayBuffer();
      const ctx = ensureAudio();
      return ctx.decodeAudioData(arrayBuffer.slice(0));
    })());
  }
  return bufferCache.get(url);
}

function setStatus(text) {
  const el = document.getElementById('library-status');
  if (el) el.textContent = text || '';
}

function clearPlayingUi() {
  state.playingPath = '';
  window.clearTimeout(playTimer);
  document.querySelectorAll('.library-row.is-playing').forEach((row) => {
    row.classList.remove('is-playing');
    const icon = row.querySelector('.library-row-play i');
    if (icon) icon.className = 'fa-solid fa-play';
    const btn = row.querySelector('.library-row-play');
    if (btn) btn.setAttribute('aria-label', 'Escuchar');
  });
}

function markPlaying(path, row) {
  clearPlayingUi();
  state.playingPath = path;
  if (row) {
    row.classList.add('is-playing');
    const icon = row.querySelector('.library-row-play i');
    if (icon) icon.className = 'fa-solid fa-stop';
    const btn = row.querySelector('.library-row-play');
    if (btn) btn.setAttribute('aria-label', 'Detener');
  }
}

async function togglePlay(path, row) {
  if (state.playingPath === path) {
    stopSamplerPreview();
    clearPlayingUi();
    return;
  }
  const ctx = ensureAudio();
  markPlaying(path, row);
  loadBuffer(samplerUrl(path))
    .then((buf) => {
      if (state.playingPath !== path) return;
      window.clearTimeout(playTimer);
      playTimer = window.setTimeout(() => {
        if (state.playingPath === path) clearPlayingUi();
      }, Math.max(400, buf.duration * 1000 + 250));
    })
    .catch(() => { /* el error lo reporta previewSamplerPath */ });
  await previewSamplerPath(ctx, path, {
    getVolume: () => 1,
    loadBuffer,
    connectHit: connectHitToOutput,
    onError: () => {
      if (state.playingPath === path) clearPlayingUi();
      setStatus('No se pudo reproducir ese sonido. Revisa tu conexión e inténtalo de nuevo.');
    },
  });
}

function cleanDisplayName(fileName) {
  return fileName.replace(/\.[^.]+$/, '');
}

function createRow(file) {
  const li = document.createElement('li');
  li.className = 'library-row' + (state.selected.has(file.path) ? ' is-selected' : '')
    + (state.playingPath === file.path ? ' is-playing' : '');
  li.dataset.path = file.path;

  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'library-row-check';
  check.checked = state.selected.has(file.path);
  check.setAttribute('aria-label', `Seleccionar ${file.clean} para descargar`);

  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'library-row-play';
  play.setAttribute('aria-label', state.playingPath === file.path ? 'Detener' : 'Escuchar');
  const icon = document.createElement('i');
  icon.className = state.playingPath === file.path ? 'fa-solid fa-stop' : 'fa-solid fa-play';
  icon.setAttribute('aria-hidden', 'true');
  play.appendChild(icon);

  const name = document.createElement('span');
  name.className = 'library-row-name';
  name.textContent = file.clean;
  name.title = file.path;

  const ext = document.createElement('span');
  ext.className = 'library-row-ext';
  ext.textContent = file.ext;

  const download = document.createElement('a');
  download.className = 'library-row-download';
  download.href = samplerUrl(file.path);
  download.download = samplerBasename(file.path);
  download.setAttribute('aria-label', `Descargar ${file.clean}`);
  const dlIcon = document.createElement('i');
  dlIcon.className = 'fa-solid fa-download';
  dlIcon.setAttribute('aria-hidden', 'true');
  download.appendChild(dlIcon);

  li.append(check, play, name, ext, download);
  return li;
}

function renderPackFiles(pack, files, listEl) {
  listEl.innerHTML = '';
  let rendered = 0;
  const appendBatch = () => {
    const frag = document.createDocumentFragment();
    const end = Math.min(rendered + PAGE_SIZE, files.length);
    for (; rendered < end; rendered++) frag.appendChild(createRow(files[rendered]));
    listEl.appendChild(frag);
  };
  appendBatch();
  if (files.length <= rendered) return;
  const sentinel = document.createElement('li');
  sentinel.className = 'library-sentinel';
  sentinel.setAttribute('aria-hidden', 'true');
  listEl.appendChild(sentinel);
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    sentinel.remove();
    appendBatch();
    if (files.length > rendered) listEl.appendChild(sentinel);
    else observer.disconnect();
  }, { rootMargin: '400px' });
  observer.observe(sentinel);
  state.observers.push(observer);
}

function filterPackFiles(pack, q) {
  if (!q) return pack.files;
  const packMatches = foldText(pack.name).includes(q);
  return packMatches
    ? pack.files
    : pack.files.filter((f) => foldText(f.name).includes(q) || foldText(f.path).includes(q));
}

function renderTabs(matchedByPack, totalAll) {
  const tabsEl = document.getElementById('library-tabs');
  if (!tabsEl) return;
  const frag = document.createDocumentFragment();

  const makeTab = (value, label, count) => {
    const btn = document.createElement('button');
    const isActive = state.activePack === value;
    btn.type = 'button';
    btn.className = 'library-tab'
      + (isActive ? ' is-active' : '')
      + (value !== ALL_PACKS && count === 0 ? ' is-empty' : '');
    btn.dataset.pack = value;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(isActive));

    const nameSpan = document.createElement('span');
    nameSpan.className = 'library-tab-label';
    nameSpan.textContent = label;

    const countSpan = document.createElement('span');
    countSpan.className = 'library-tab-count';
    countSpan.textContent = count.toLocaleString('es-419');

    btn.append(nameSpan, countSpan);
    return btn;
  };

  frag.appendChild(makeTab(ALL_PACKS, 'Todos', totalAll));
  for (const pack of state.packs) {
    const files = matchedByPack.get(pack.name) || [];
    frag.appendChild(makeTab(pack.name, pack.name, files.length));
  }

  tabsEl.innerHTML = '';
  tabsEl.appendChild(frag);
  const activeLabel = document.getElementById('library-active-label');
  if (activeLabel) activeLabel.textContent = state.activePack === ALL_PACKS ? 'Todos' : state.activePack;
}

function renderPacks() {
  const container = document.getElementById('library-packs');
  const emptyEl = document.getElementById('library-empty');
  const countEl = document.getElementById('library-result-count');
  if (!container) return;
  state.observers.forEach((o) => o.disconnect());
  state.observers = [];
  container.innerHTML = '';
  state.shownByPack = new Map();

  const rawQuery = state.query.trim();
  const q = foldText(rawQuery);
  const matchedByPack = new Map();
  let totalAll = 0;

  for (const pack of state.packs) {
    const files = filterPackFiles(pack, q);
    matchedByPack.set(pack.name, files);
    totalAll += files.length;
  }

  renderTabs(matchedByPack, totalAll);

  const isSingleTab = state.activePack !== ALL_PACKS;
  const shouldStartOpen = isSingleTab || Boolean(q);

  let totalShown = 0;
  let visiblePacks = 0;
  for (const pack of state.packs) {
    if (isSingleTab && pack.name !== state.activePack) continue;
    const files = matchedByPack.get(pack.name) || [];
    if (!files.length) continue;
    totalShown += files.length;
    visiblePacks++;
    state.shownByPack.set(pack.name, files);

    const section = document.createElement('section');
    section.className = 'library-pack' + (shouldStartOpen ? '' : ' is-collapsed');
    section.dataset.pack = pack.name;

    const head = document.createElement('div');
    head.className = 'library-pack-head';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'library-pack-toggle';
    toggle.setAttribute('aria-expanded', String(shouldStartOpen));
    const folderIcon = document.createElement('i');
    folderIcon.className = shouldStartOpen ? 'fa-solid fa-folder-open' : 'fa-solid fa-folder';
    folderIcon.setAttribute('aria-hidden', 'true');
    const title = document.createElement('span');
    title.className = 'library-pack-title';
    title.textContent = pack.name;
    const badge = document.createElement('span');
    badge.className = 'library-pack-count';
    badge.textContent = files.length.toLocaleString('es-419');
    toggle.append(folderIcon, title, badge);

    const selectAll = document.createElement('label');
    selectAll.className = 'library-pack-select';
    const selectAllInput = document.createElement('input');
    selectAllInput.type = 'checkbox';
    selectAllInput.className = 'library-pack-select-input';
    selectAllInput.checked = files.every((f) => state.selected.has(f.path));
    const selectAllText = document.createElement('span');
    selectAllText.textContent = 'Seleccionar pack';
    selectAll.append(selectAllInput, selectAllText);

    head.append(toggle, selectAll);

    const list = document.createElement('ul');
    list.className = 'library-list';
    list.hidden = !shouldStartOpen;
    if (shouldStartOpen) {
      renderPackFiles(pack, files, list);
    } else {
      // Lazy render rows only when user expands this collapsed pack
      list.dataset.lazy = '1';
    }

    section.append(head, list);
    container.appendChild(section);
  }

  if (emptyEl) emptyEl.hidden = totalShown > 0;
  if (countEl) {
    if (isSingleTab) {
      countEl.textContent = rawQuery
        ? `${totalShown} ${totalShown === 1 ? 'sonido' : 'sonidos'} en ${state.activePack} para “${rawQuery}”`
        : `${totalShown.toLocaleString('es-419')} sonidos en ${state.activePack}`;
    } else {
      countEl.textContent = rawQuery
        ? `${totalShown} ${totalShown === 1 ? 'sonido' : 'sonidos'} para “${rawQuery}”`
        : `${totalShown.toLocaleString('es-419')} sonidos en ${visiblePacks} packs — elige una categoría o abre un pack`;
    }
  }
}

function updateSelectionBar() {
  const bar = document.getElementById('library-selection-bar');
  const count = document.getElementById('library-selection-count');
  if (!bar || !count) return;
  const n = state.selected.size;
  bar.hidden = n === 0;
  count.textContent = n === 1 ? '1 sonido seleccionado' : `${n} sonidos seleccionados`;
}

function syncPackSelectAll(packName) {
  const section = document.querySelector(`.library-pack[data-pack="${CSS.escape(packName)}"]`);
  const input = section?.querySelector('.library-pack-select-input');
  const files = state.shownByPack.get(packName) || [];
  if (input) input.checked = files.length > 0 && files.every((f) => state.selected.has(f.path));
}

async function downloadSelectedZip() {
  if (zipping || !state.selected.size) return;
  const paths = [...state.selected];
  if (paths.length > LARGE_SELECTION
    && !window.confirm(`Son ${paths.length} sonidos: el ZIP puede pesar bastante y tardar en prepararse. ¿Seguimos?`)) {
    return;
  }
  zipping = true;
  const btn = document.getElementById('library-download-zip');
  if (btn) btn.disabled = true;
  const used = new Set();
  const entries = [];
  const failed = [];
  try {
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      setStatus(`Preparando ZIP: ${i} de ${paths.length}…`);
      try {
        const res = await fetch(samplerUrl(path));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = new Uint8Array(await res.arrayBuffer());
        const pack = state.packOfPath.get(path) || SIN_PACK;
        entries.push({ name: zipEntryName(pack, samplerBasename(path), used), data });
      } catch {
        failed.push(cleanDisplayName(samplerBasename(path)));
      }
    }
    if (!entries.length) {
      setStatus('No se pudo descargar ningún sonido. Revisa tu conexión e inténtalo de nuevo.');
      return;
    }
    const blob = buildStoredZip(entries);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sonidos-champeteros-${entries.length}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    setStatus(failed.length
      ? `ZIP listo con ${entries.length} sonidos. No pudieron bajar: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}`
      : `ZIP listo: ${entries.length} ${entries.length === 1 ? 'sonido' : 'sonidos'} descargados.`);
  } finally {
    zipping = false;
    if (btn) btn.disabled = false;
  }
}

function initEvents() {
  const search = document.getElementById('library-search');
  let debounce = 0;
  search?.addEventListener('input', () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => {
      state.query = search.value;
      renderPacks();
    }, 120);
  });

  const sidebarToggle = document.getElementById('library-sidebar-toggle');
  const sidebarEl = document.querySelector('.library-sidebar');
  sidebarToggle?.addEventListener('click', () => {
    const open = sidebarToggle.getAttribute('aria-expanded') !== 'true';
    sidebarToggle.setAttribute('aria-expanded', String(open));
    sidebarEl?.classList.toggle('is-open', open);
  });

  const tabsEl = document.getElementById('library-tabs');
  tabsEl?.addEventListener('click', (e) => {
    const tab = e.target instanceof Element ? e.target.closest('.library-tab') : null;
    if (!(tab instanceof HTMLElement)) return;
    const nextPack = tab.dataset.pack || ALL_PACKS;
    if (nextPack === state.activePack) return;
    state.activePack = nextPack;
    // En móvil, cerrar el desplegable al elegir una categoría
    if (sidebarEl?.classList.contains('is-open')) {
      sidebarEl.classList.remove('is-open');
      sidebarToggle?.setAttribute('aria-expanded', 'false');
    }
    renderPacks();
  });

  const packsEl = document.getElementById('library-packs');
  packsEl?.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const downloadLink = target.closest('.library-row-download');
    if (downloadLink instanceof HTMLAnchorElement && !isWaGatePassed()) {
      e.preventDefault();
      const href = downloadLink.href;
      const filename = downloadLink.download;
      openWaGateModal(() => triggerSingleDownload(href, filename));
      return;
    }
    const playBtn = target.closest('.library-row-play');
    if (playBtn) {
      const row = playBtn.closest('.library-row');
      if (row?.dataset.path) void togglePlay(row.dataset.path, row);
      return;
    }
    const toggle = target.closest('.library-pack-toggle');
    if (toggle) {
      const section = toggle.closest('.library-pack');
      const list = section?.querySelector('.library-list');
      if (!list) return;
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      if (open && list.dataset.lazy === '1') {
        const packName = section?.dataset.pack || '';
        const files = state.shownByPack.get(packName) || [];
        renderPackFiles({ name: packName }, files, list);
        delete list.dataset.lazy;
      }
      toggle.setAttribute('aria-expanded', String(open));
      section?.classList.toggle('is-collapsed', !open);
      list.hidden = !open;
      const icon = toggle.querySelector('i');
      if (icon) icon.className = open ? 'fa-solid fa-folder-open' : 'fa-solid fa-folder';
    }
  });

  packsEl?.addEventListener('change', (e) => {
    const target = e.target instanceof HTMLInputElement ? e.target : null;
    if (!target) return;
    if (target.classList.contains('library-row-check')) {
      const row = target.closest('.library-row');
      const path = row?.dataset.path;
      if (!path) return;
      if (target.checked) state.selected.add(path);
      else state.selected.delete(path);
      row.classList.toggle('is-selected', target.checked);
      const pack = state.packOfPath.get(path);
      if (pack) syncPackSelectAll(pack);
      updateSelectionBar();
      return;
    }
    if (target.classList.contains('library-pack-select-input')) {
      const section = target.closest('.library-pack');
      const packName = section?.dataset.pack;
      const files = packName ? (state.shownByPack.get(packName) || []) : [];
      for (const f of files) {
        if (target.checked) state.selected.add(f.path);
        else state.selected.delete(f.path);
      }
      section?.querySelectorAll('.library-row').forEach((row) => {
        const p = row.dataset.path;
        if (!p) return;
        row.classList.toggle('is-selected', state.selected.has(p));
        const cb = row.querySelector('.library-row-check');
        if (cb instanceof HTMLInputElement) cb.checked = state.selected.has(p);
      });
      updateSelectionBar();
    }
  });

  document.getElementById('library-clear-selection')?.addEventListener('click', () => {
    state.selected.clear();
    document.querySelectorAll('.library-row.is-selected').forEach((r) => r.classList.remove('is-selected'));
    document.querySelectorAll('.library-row-check:checked').forEach((c) => { c.checked = false; });
    document.querySelectorAll('.library-pack-select-input').forEach((c) => { c.checked = false; });
    setStatus('');
    updateSelectionBar();
  });

  document.getElementById('library-download-zip')?.addEventListener('click', () => {
    if (!isWaGatePassed()) {
      openWaGateModal(() => { void downloadSelectedZip(); });
      return;
    }
    void downloadSelectedZip();
  });

  const waModal = document.getElementById('library-wa-modal');
  document.getElementById('library-wa-join')?.addEventListener('click', () => {
    // El enlace abre WhatsApp en pestaña nueva; aquí solo desbloqueamos y lanzamos la descarga.
    const action = pendingDownloadAction;
    markWaGatePassed();
    closeWaGateModal();
    if (action) window.setTimeout(action, 150);
  });
  document.getElementById('library-wa-already')?.addEventListener('click', unlockAndRunPendingDownload);
  document.getElementById('library-wa-close')?.addEventListener('click', closeWaGateModal);
  waModal?.addEventListener('click', (e) => {
    if (e.target === waModal) closeWaGateModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && waModal && !waModal.hidden) closeWaGateModal();
  });

  document.getElementById('library-retry')?.addEventListener('click', () => {
    window.location.reload();
  });

  window.addEventListener('pagehide', () => {
    stopSamplerPreview();
  });
}

async function loadLibrary() {
  const errorEl = document.getElementById('library-error');
  const countEl = document.getElementById('library-result-count');
  try {
    const catalog = await loadSamplerCatalog();
    if (!catalog?.files?.length) throw new Error('Catálogo vacío');
    const packByName = buildPackByFileName();
    const groups = new Map();
    for (const file of catalog.files) {
      const pack = choosePackLabel(file, packByName);
      const item = {
        path: file.path,
        name: file.name,
        clean: cleanDisplayName(file.name),
        ext: (file.name.split('.').pop() || '').toUpperCase(),
        pack,
      };
      if (!groups.has(pack)) groups.set(pack, []);
      groups.get(pack).push(item);
      state.packOfPath.set(file.path, pack);
    }
    state.packs = [...groups.entries()]
      .map(([name, files]) => ({
        name,
        files: files.sort((a, b) => a.name.localeCompare(b.name, 'es')),
      }))
      .sort((a, b) => {
        if (a.name === SIN_PACK) return 1;
        if (b.name === SIN_PACK) return -1;
        return a.name.localeCompare(b.name, 'es');
      });
    const total = document.getElementById('library-total');
    if (total) total.textContent = `${catalog.files.length.toLocaleString('es-419')} sonidos`;
    if (errorEl) errorEl.hidden = true;
    renderPacks();
    updateSelectionBar();
  } catch (err) {
    console.error('[biblioteca] no se pudo cargar el catálogo', err);
    if (errorEl) errorEl.hidden = false;
    if (countEl) countEl.textContent = '';
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', async () => {
    setLoaderProgress(20);
    await initSiteChrome();
    setYearFooter();
    resumeOnUserGesture();
    initEvents();
    setLoaderProgress(80);
    releasePageLoader();
    void loadLibrary();
  });
}
