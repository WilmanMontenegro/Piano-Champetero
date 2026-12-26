/**
 * Folder-style sampler picker for the edit modal.
 */

import { samplerBasename, samplerUrl } from './sampler-path.js';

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

  /** @type {object[]} */
  let allFiles = [];
  let selectedPath = opts.currentPath || '';
  let searchQuery = '';
  let onSelect = opts.onSelect;
  let onPreview = opts.onPreview;
  /** @type {(path: string) => string[]} */
  let getUsage = typeof opts.getUsage === 'function' ? opts.getUsage : () => [];

  /** Flat list: no folders, so the picker is one long searchable column. */
  function flatFiles() {
    return allFiles.slice().sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  const PAGE_SIZE = 150;

  /** Renders in batches so 2 000+ rows never block the modal from opening. */
  function renderList(files, emptyText) {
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
        frag.appendChild(createFileRow(files[rendered].path, files[rendered].name));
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

  function createFileRow(path, label) {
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
      // Fire-and-forget: preview cancels prior via epoch (await stacked races)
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

  function render() {
    if (searchQuery.trim()) {
      const needle = searchQuery.trim().toLowerCase();
      const hits = flatFiles().filter(
        (f) => f.name.toLowerCase().includes(needle) || f.path.toLowerCase().includes(needle)
      );
      renderList(hits, 'Sin resultados.');
      return;
    }
    renderList(flatFiles(), 'No hay sonidos.');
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

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
