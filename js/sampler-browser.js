/**
 * Folder-style sampler picker for the edit modal.
 * Organizes sounds by the same pack/machine folders used in biblioteca.html
 * (derived from SAMPLER_REDIRECTS).
 */

import { samplerBasename } from './sampler-path.js';
import { SAMPLER_REDIRECTS } from './sampler-redirects.js';

const SIN_PACK = 'Sin pack clasificado';
const ALL_PACKS = '__ALL__';

/** @type {{ root: object, files: object[] } | null} */
let catalog = null;

/** @type {Promise<{ root: object, files: object[] } | null>} */
let catalogPromise = null;

export function loadSamplerCatalog() {
  if (catalogPromise) return catalogPromise;
  catalogPromise = fetch('samplers-catalog.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data?.root) {
        catalog = {
          root: simplifyFolderTree(data.root),
          files: data.files || [],
        };
        return catalog;
      }
      catalog = null;
      return null;
    })
    .catch(() => {
      catalog = null;
      return null;
    });
  return catalogPromise;
}

export function getSamplerCatalog() {
  return catalog;
}

const ROOT_FOLDER_LABELS = new Set(['Samplers', 'Sitio (raíz)']);

/** Collapse folder→folder chains; file paths stay unchanged. */
export function simplifyFolderTree(node) {
  if (node.type === 'file') return node;

  let children = (node.children || []).map(simplifyFolderTree);

  while (true) {
    const files = children.filter((c) => c.type === 'file');
    const folders = children.filter((c) => c.type === 'folder');
    if (files.length || folders.length !== 1) break;
    const inner = folders[0];
    const display = ROOT_FOLDER_LABELS.has(node.name) ? inner.name : `${node.name} › ${inner.name}`;
    node = { type: 'folder', name: display, children: inner.children || [] };
    children = node.children;
  }

  return {
    ...node,
    children: children.map((c) => (c.type === 'folder' ? simplifyFolderTree(c) : c)),
  };
}

/** @param {object[]} legacyList flat filenames */
export function buildLegacyCatalog(legacyList) {
  const children = legacyList.map((path) => ({
    name: path,
    type: 'file',
    path,
  }));
  return {
    root: simplifyFolderTree({ name: 'Samplers', type: 'folder', children: [{ name: 'Sitio (raíz)', type: 'folder', children }] }),
    files: legacyList.map((path) => ({
      path,
      name: samplerBasename(path),
      folder: 'Sitio (raíz)',
    })),
  };
}

function foldText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function packLabelFromOldPath(oldPath) {
  const parts = String(oldPath || '').split('/').map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 1) return SIN_PACK;
  let folders = parts.slice(0, -1);
  if (folders[0] === 'FDY' && folders.length > 1) folders = folders.slice(1);
  if (folders[0] === 'GALERIA CHAMPETA') {
    return folders.length > 1 ? folders[1] : 'GALERIA CHAMPETA';
  }
  return folders[0];
}

function buildPackByFileName() {
  const byName = new Map();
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

function choosePackLabel(file, packByName) {
  const candidates = packByName.get(String(file.path).toLowerCase())
    || packByName.get(samplerBasename(String(file.path)).toLowerCase())
    || [];
  const real = candidates.find((p) => p !== SIN_PACK);
  if (real) return real;
  if (candidates.length) return candidates[0];
  if (file.folder) return packLabelFromOldPath(`${file.folder}/x`);
  return SIN_PACK;
}

/**
 * @param {HTMLElement} rootEl
 * @param {{
 *   currentPath?: string,
 *   onSelect: (path: string) => void,
 *   onPreview: (path: string) => Promise<void>,
 *   getUsage?: (path: string) => string[],
 *   legacyList?: string[],
 * }} opts
 */
export function mountSamplerBrowser(rootEl, opts) {
  if (rootEl._samplerBrowserApi) {
    rootEl._samplerBrowserApi.open(opts);
    return rootEl._samplerBrowserApi;
  }

  const listEl = rootEl.querySelector('#sampler-list') || rootEl;
  const searchEl = rootEl.querySelector('#sampler-search');

  // Dynamic breadcrumb bar above the list when browsing inside a folder
  let folderBar = rootEl.querySelector('.sampler-folder-bar');
  if (!folderBar && listEl.parentNode) {
    folderBar = document.createElement('div');
    folderBar.className = 'sampler-folder-bar';
    folderBar.hidden = true;
    listEl.parentNode.insertBefore(folderBar, listEl);
  }

  /** @type {object[]} */
  let allFiles = [];
  /** @type {Array<{ name: string, files: object[] }>} */
  let packs = [];
  /** @type {Map<string, string>} */
  let packOfPath = new Map();
  let activePack = ''; // '' = root folder grid/list; ALL_PACKS = all files; else pack name
  let selectedPath = opts.currentPath || '';
  let searchQuery = '';
  let onSelect = opts.onSelect;
  let onPreview = opts.onPreview;
  /** @type {(path: string) => string[]} */
  let getUsage = typeof opts.getUsage === 'function' ? opts.getUsage : () => [];

  function rebuildPacks() {
    const packByName = buildPackByFileName();
    const map = new Map();
    packOfPath = new Map();
    for (const file of allFiles) {
      const pack = choosePackLabel(file, packByName);
      packOfPath.set(file.path, pack);
      const list = map.get(pack) || [];
      list.push(file);
      map.set(pack, list);
    }
    packs = Array.from(map.entries())
      .map(([name, files]) => ({
        name,
        files: files.slice().sort((a, b) => a.name.localeCompare(b.name, 'es')),
      }))
      .sort((a, b) => {
        if (a.name === SIN_PACK) return 1;
        if (b.name === SIN_PACK) return -1;
        return a.name.localeCompare(b.name, 'es');
      });
  }

  function sortedAllFiles() {
    return allFiles.slice().sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  function renderFolderBar(label, count) {
    if (!folderBar) return;
    if (!activePack || searchQuery.trim()) {
      folderBar.hidden = true;
      folderBar.replaceChildren();
      return;
    }
    folderBar.hidden = false;
    folderBar.replaceChildren();

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'sampler-back-btn';
    backBtn.innerHTML = '<i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Carpetas';
    backBtn.addEventListener('click', () => {
      activePack = '';
      render();
    });

    const title = document.createElement('span');
    title.className = 'sampler-folder-current';
    title.textContent = label;

    const countEl = document.createElement('span');
    countEl.className = 'sampler-folder-count';
    countEl.textContent = String(count);

    folderBar.append(backBtn, title, countEl);
  }

  function createFolderRow(name, count, targetPack, isAll = false, isCurrent = false) {
    const li = document.createElement('li');
    li.className = 'sampler-folder-item' + (isCurrent ? ' sampler-folder-item--current' : '');
    li.tabIndex = 0;
    li.setAttribute('role', 'button');

    const icon = document.createElement('i');
    icon.className = `fa-solid ${isAll ? 'fa-layer-group' : 'fa-folder'} sampler-folder-icon`;
    icon.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'sampler-folder-name';
    label.textContent = name;

    const badge = document.createElement('span');
    badge.className = 'sampler-folder-count';
    badge.textContent = String(count);

    const chev = document.createElement('i');
    chev.className = 'fa-solid fa-chevron-right sampler-folder-chev';
    chev.setAttribute('aria-hidden', 'true');

    li.append(icon, label, badge, chev);

    const openFolder = () => {
      activePack = targetPack;
      listEl.scrollTop = 0;
      render();
    };
    li.addEventListener('click', openFolder);
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openFolder();
      }
    });
    return li;
  }

  const PAGE_SIZE = 150;

  /** Renders in batches so large packs never block the modal. */
  function renderFiles(files, emptyText, showFolderSubtitle = false) {
    listEl.innerHTML = '';
    if (!files.length) {
      const empty = document.createElement('li');
      empty.className = 'sampler-empty';
      empty.textContent = emptyText;
      listEl.appendChild(empty);
      return;
    }

    let rendered = 0;
    const appendBatch = () => {
      const frag = document.createDocumentFragment();
      const end = Math.min(rendered + PAGE_SIZE, files.length);
      for (; rendered < end; rendered++) {
        const f = files[rendered];
        const subtitle = showFolderSubtitle ? (packOfPath.get(f.path) || '') : '';
        frag.appendChild(createFileRow(f.path, f.name, subtitle));
      }
      listEl.appendChild(frag);
    };

    appendBatch();
    if (files.length <= rendered) return;

    const sentinel = document.createElement('li');
    sentinel.className = 'sampler-sentinel';
    sentinel.setAttribute('aria-hidden', 'true');
    listEl.appendChild(sentinel);

    const more = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      sentinel.remove();
      appendBatch();
      if (files.length > rendered) listEl.appendChild(sentinel);
      else more.disconnect();
    }, { root: listEl, rootMargin: '240px' });
    more.observe(sentinel);
  }

  function createFileRow(path, label, folderSubtitle = '') {
    const li = document.createElement('li');
    li.className = 'sampler-item';
    li.tabIndex = 0;
    li.title = path;
    const usedBy = getUsage(path) || [];
    const main = document.createElement('span');
    main.className = 'sampler-item-main';
    const nameEl = document.createElement('span');
    nameEl.className = 'sampler-item-name';
    nameEl.textContent = label.replace(/\.[^.]+$/, '');
    main.appendChild(nameEl);
    if (folderSubtitle) {
      const folderEl = document.createElement('span');
      folderEl.className = 'sampler-item-folder';
      folderEl.textContent = folderSubtitle;
      main.appendChild(folderEl);
    }
    li.appendChild(main);

    if (usedBy.length) {
      li.classList.add('sampler-item--used');
      const shown = usedBy.slice(0, 3);
      const extra = usedBy.length - shown.length;
      const badge = document.createElement('span');
      badge.className = 'sampler-item-used';
      badge.title = `Ya asignado a: ${usedBy.join(', ')}`;
      shown.forEach((key) => {
        const chip = document.createElement('span');
        chip.className = 'sampler-item-key';
        chip.textContent = key;
        badge.appendChild(chip);
      });
      if (extra > 0) {
        const more = document.createElement('span');
        more.className = 'sampler-item-key';
        more.textContent = `+${extra}`;
        badge.appendChild(more);
      }
      li.appendChild(badge);
    }

    if (selectedPath && pathsMatch(selectedPath, path)) li.classList.add('selected');

    const activate = () => {
      listEl.querySelectorAll('.sampler-item').forEach((el) => el.classList.remove('selected'));
      li.classList.add('selected');
      selectedPath = path;
      onSelect(path);
      void onPreview(path);
    };
    li.addEventListener('click', () => activate());
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      }
    });
    return li;
  }

  function renderFolders() {
    renderFolderBar('', 0);
    listEl.innerHTML = '';
    if (!packs.length) {
      const empty = document.createElement('li');
      empty.className = 'sampler-empty';
      empty.textContent = 'No hay sonidos.';
      listEl.appendChild(empty);
      return;
    }

    const currentPack = selectedPath
      ? packOfPath.get(selectedPath) || packOfPath.get(samplerBasename(selectedPath)) || ''
      : '';

    const frag = document.createDocumentFragment();
    frag.appendChild(createFolderRow('Todos los sonidos', allFiles.length, ALL_PACKS, true, false));
    for (const p of packs) {
      const isCurrent = Boolean(currentPack && currentPack === p.name);
      frag.appendChild(createFolderRow(p.name, p.files.length, p.name, false, isCurrent));
    }
    listEl.appendChild(frag);
  }

  function render() {
    if (searchQuery.trim()) {
      const needle = foldText(searchQuery.trim());
      const hits = sortedAllFiles().filter((f) => {
        const pack = packOfPath.get(f.path) || '';
        return foldText(f.name).includes(needle)
          || foldText(f.path).includes(needle)
          || foldText(pack).includes(needle);
      });
      renderFolderBar('', 0);
      renderFiles(hits, 'Sin resultados.', true);
      return;
    }

    if (!activePack) {
      renderFolders();
      return;
    }

    if (activePack === ALL_PACKS) {
      renderFolderBar('Todos los sonidos', allFiles.length);
      renderFiles(sortedAllFiles(), 'No hay sonidos.', true);
      return;
    }

    const found = packs.find((p) => p.name === activePack);
    if (!found) {
      activePack = '';
      renderFolders();
      return;
    }
    renderFolderBar(found.name, found.files.length);
    renderFiles(found.files, 'Carpeta vacía.', false);
  }

  function openAtPath(path) {
    selectedPath = path || selectedPath;
    render();
  }

  loadSamplerCatalog().then((data) => {
    if (data?.files?.length) {
      allFiles = data.files;
    } else if (opts.legacyList?.length) {
      allFiles = buildLegacyCatalog(opts.legacyList).files;
    }
    rebuildPacks();
    openAtPath(selectedPath);
  });

  if (searchEl) {
    searchEl.addEventListener('input', () => {
      searchQuery = searchEl.value;
      render();
    });
  }

  const api = {
    open(nextOpts) {
      onSelect = nextOpts.onSelect;
      onPreview = nextOpts.onPreview;
      getUsage = typeof nextOpts.getUsage === 'function' ? nextOpts.getUsage : () => [];
      selectedPath = nextOpts.currentPath || '';
      searchQuery = '';
      activePack = '';
      if (searchEl) searchEl.value = '';
      openAtPath(selectedPath);
    },
    setSelection(path) {
      selectedPath = path || '';
      openAtPath(selectedPath);
    },
    refresh() {
      render();
    },
  };

  rootEl._samplerBrowserApi = api;
  return api;
}

function pathsMatch(a, b) {
  return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
}
