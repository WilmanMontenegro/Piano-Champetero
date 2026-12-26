// js/virtual.js — batería virtual.html
// Hit path: buffer en RAM → start(0) sync; flash/DOM después; volumen en masterGain
import { initSiteChrome, setYearFooter, resumeOnUserGesture, setLoaderProgress, releasePageLoader } from './common.js';
import {
  AUDIO_UI,
  NAV_MOBILE_MAX_PX,
  BREAKPOINT_DESKTOP_MIN_PX,
  WHATSAPP_COMMUNITY_URL,
} from './site-config.js';
import { PAD_GRID_CONFIGS as gridConfigs, PAD_GRID_SIZE_ORDER } from './pad-grid-config.js';
import { initModal, isModalOpen } from './modal-utils.js';
import { DEFAULT_PAD_KEY_CHAR_ORDER, BATTERY_DEFAULT_PAD_CHARS, buildPadKeyIndexMap, resolvePadIndexFromKeyboard } from './pad-keyboard.js';
import { initAudioBus, connectHitToOutput, getMasterGain } from './audio-bus.js';
// Local setter — do not named-import setMasterVolume: stale SW audio-bus.js lacks that export and kills the page
function setMasterVolume(value) {
  const gain = getMasterGain();
  if (gain) gain.gain.value = Math.min(1, Math.max(0, value));
}
import { initAudioVisualizer, pulseAudioVisualizer } from './audio-visualizer.js';
import { resolveSamplerPath, resolveSamplerRedirect, samplerUrl, samplerBasename } from './sampler-path.js';
import { SAMPLER_REDIRECTS } from './sampler-redirects.js';
import { mountSamplerBrowser, loadSamplerCatalog } from './sampler-browser.js';
import { isNoteRepeatEnabled, setNoteRepeatEnabled, startNoteRepeat, stopNoteRepeat, stopAllNoteRepeat, noteRepeatIntervalMs, setNoteRepeatIntervalMs, noteRepeatSliderToMs, noteRepeatMsToSlider, noteRepeatRateLabel } from './note-repeat.js';
import { stopSamplerPreview, previewSamplerPath } from './sampler-preview.js';
import {
  collectKitSnapshot,
  encodeKitSnapshot,
  decodeKitToken,
  buildKitShareUrl,
  buildWhatsAppSendUrl,
  buildShareMessage,
  persistKitSnapshot,
  kitTokenFromPageUrl,
  copyTextToClipboard,
} from './kit-config-share.js';
import { initSessionRecorder, listSessionRecordings } from './session-recorder.js';
import { getActiveKitId, getBatteryKit, initBatteryPresets, isActiveKitBlank, isDefaultKit, syncActiveKit, updateBatteryKit, createBatteryKit, listBatteryKits } from './battery-presets.js';
import {
  initPatternLoops,
  notifyPatternHit,
  stopPatternLoop,
  stopPatternCapture,
  isPatternCapturing,
  listPatternLoops,
} from './pattern-loop.js';

// iOS Safari: bypass physical silent switch (iOS 16.4+) so Web Audio plays reliably
function ensurePlaybackAudioSession() {
  try {
    if (navigator.audioSession && navigator.audioSession.type !== 'playback') {
      navigator.audioSession.type = 'playback';
    }
  } catch { /* ignore */ }
}

ensurePlaybackAudioSession();

// Interactive + native device rate (forced 48k resampled on many phones → extra latency)
const audioCtx = new (window.AudioContext || window.webkitAudioContext)({
  latencyHint: 'interactive',
});

const { analyser } = initAudioBus(audioCtx);

const HIT_FLASH_MS = AUDIO_UI.hitFlashMs;
const RETRIGGER_MASK_SEC = (AUDIO_UI.retriggerMaskMs ?? 45) / 1000;

/** @type {Map<string, number>} voiceKey → audioContext.currentTime */
const lastTriggerAt = new Map();
/** @type {Map<string, { source: AudioBufferSourceNode }>} */
const activeVoices = new Map();
/** Keyboard codes currently held (our note repeat, not OS repeat). */
const keysHeldForRepeat = new Set();

function tomVoiceKey(tomId) {
  return `tom:${tomId}`;
}

function padVoiceKey(index) {
  return `pad:${index}`;
}

/** Mobile piano-glide: pointerId → last pad/tom under finger (null = gap). */
const glidePointers = new Map();
/** Declared early: hitPlayTarget reads it during glide. */
let modoEdicion = false;

function glideTargetsEqual(a, b) {
  if (!a || !b) return a === b;
  return a.kind === b.kind && String(a.id) === String(b.id);
}

// ponytail: ceiling = no DOM swipe test; upgrade = Playwright finger glide
console.assert(glideTargetsEqual({ kind: 'pad', id: 0 }, { kind: 'pad', id: 0 }));
console.assert(!glideTargetsEqual({ kind: 'pad', id: 0 }, { kind: 'pad', id: 1 }));

function hitPlayTarget(clientX, clientY) {
  if (modoEdicion) return null;
  const el = document.elementFromPoint(clientX, clientY);
  if (!(el instanceof Element)) return null;
  const pad = el.closest('.pad-item[data-pad-index]');
  if (pad) {
    const id = Number(pad.dataset.padIndex);
    if (Number.isFinite(id)) return { kind: 'pad', id };
  }
  const tom = el.closest('button.battery-tom[id^="tom-"]');
  if (tom?.id) return { kind: 'tom', id: tom.id };
  return null;
}

function glideEnter(target) {
  if (!target) return;
  if (target.kind === 'pad') {
    activatePadSound(target.id);
    beginPadNoteRepeat(target.id);
  } else {
    activateTomSampler(target.id);
    beginTomNoteRepeat(target.id);
  }
}

function glideLeave(target) {
  if (!target) return;
  if (target.kind === 'pad') endPadNoteRepeat(target.id);
  else endTomNoteRepeat(target.id);
}

function beginPlayGlide(e, target) {
  glidePointers.set(e.pointerId, target);
  try {
    e.currentTarget.setPointerCapture(e.pointerId);
  } catch { /* ignore */ }
}

function onPlayGlideMove(e) {
  if (!glidePointers.has(e.pointerId)) return;
  const prev = glidePointers.get(e.pointerId);
  const next = hitPlayTarget(e.clientX, e.clientY);
  if (glideTargetsEqual(prev, next)) return;
  glideLeave(prev);
  if (next) glideEnter(next);
  glidePointers.set(e.pointerId, next);
}

function endPlayGlide(e) {
  if (!glidePointers.has(e.pointerId)) return;
  glideLeave(glidePointers.get(e.pointerId));
  glidePointers.delete(e.pointerId);
}

/** Mobile touch-glide: Touch.identifier → last pad/tom under finger (null = gap). */
const touchGlideMap = new Map();

function onTouchGlideMove(e) {
  if (!touchGlideMap.size) return;
  for (let i = 0; i < e.changedTouches.length; i++) {
    const t = e.changedTouches[i];
    if (!touchGlideMap.has(t.identifier)) continue;
    const prev = touchGlideMap.get(t.identifier);
    const next = hitPlayTarget(t.clientX, t.clientY);
    if (glideTargetsEqual(prev, next)) continue;
    glideLeave(prev);
    if (next) glideEnter(next);
    touchGlideMap.set(t.identifier, next);
  }
}

function endTouchGlide(e) {
  if (!touchGlideMap.size) return;
  for (let i = 0; i < e.changedTouches.length; i++) {
    const id = e.changedTouches[i].identifier;
    if (!touchGlideMap.has(id)) continue;
    glideLeave(touchGlideMap.get(id));
    touchGlideMap.delete(id);
  }
}

function initPlayGlide() {
  document.addEventListener('pointermove', onPlayGlideMove, { capture: true, passive: true });
  document.addEventListener('pointerup', endPlayGlide, { capture: true });
  document.addEventListener('pointercancel', endPlayGlide, { capture: true });
  document.addEventListener('touchmove', onTouchGlideMove, { capture: true, passive: true });
  document.addEventListener('touchend', endTouchGlide, { capture: true, passive: true });
  document.addEventListener('touchcancel', endTouchGlide, { capture: true, passive: true });
  window.addEventListener('blur', () => {
    for (const target of glidePointers.values()) glideLeave(target);
    glidePointers.clear();
    for (const target of touchGlideMap.values()) glideLeave(target);
    touchGlideMap.clear();
  });
}

const tomSamplersDefaults = {
  'tom-1': 'D (2).wav',
  'tom-2': 'F4.wav',
  'tom-3': 'Pitico.wav',
  'tom-4': 'SKTAC.WAV',
  'tom-5': 'Y.wav',
  'tom-6': 'Lazer.wav',
  'tom-7': 'perro bajo.WAV',
  'tom-8': 'SK2.WAV',
  'tom-9': 'Smar 1.wav'
};

/** Site-original samples (not in gallery folders); synced from Originales web/. */
const samplerList = [
  'COMO DD14.wav', 'ctm6.wav', 'DEEJAY.mp3', 'EFECTO SANTOYA-TRA.wav',
  'EXELENT.wav', 'FOUR-1.wav', 'piii Samples.wav', 'SK5 PERRO1.wav',
  '11-BALETA (1).wav', '142.wav', '1 TIMBAL2.wav', '16.wav',
  '17.wav', '18.wav', '20.wav', '20_2.wav',
  '2 REDO D.wav', '555.wav', '63_SNARE.wav', 'BAJO CHAMPETA.wav',
  'Bateria 4.wav', 'Bateria 8.wav', 'C_Kick.wav', '04CANARIO.wav',
  'CAS.wav', 'CM perreo 4x4 (11).wav', 'CM perreo 4x4 (12).wav', 'DD50 SANRE.wav',
  'DD50 SNARE5.wav', 'EEEE.wav', 'Effect 16.wav', 'Effect 2.wav',
  'Effect 9.wav', 'GAVIOTA dd14.wav', 'HEY VACANO.wav', 'laser profeta 2.wav',
  '07OOUU.wav', 'pimpollo CENCERRO.wav', 'PITICO CARNAVAL.wav', 'PITICO CARNAVAL2.wav',
  'PITICO CARNAVAL3.wav', 'PITO3-D.wav', 'PITO4-.wav', 'Platillo.wav',
  'Ponte Ready.wav', 'PS 555 ORIGINAL.wav', 'Rudeboy_AyAy.wav', 'Sampler Yeah.mp3',
  'sk5 -dog 1.wav', 'sk5 -dog 17.wav', 'SN DD14.wav', 'snare (100).wav',
  'SNARE 7.wav', 'SNARE8.wav', 'T10  Samples.wav', 'T9  Samples.wav',
  'TAMOS fUECTE COMO RAMBO .wav', 'TE LO REPITO.mp3', 'Todo el mundo espelucao.wav', 'Treyban1.wav',
  'TUS.wav', 'VACILE RAPIDO (3).wav', 'Vesatile_Sound_Phrase_PL.wav', 'VIIP.wav',
  'Wuaaa.wav'
];

const tomAudioMap = (function init() {
  const map = { ...tomSamplersDefaults };
  const dataSamplers = localStorage.getItem('pianoChampeteroSamplers');
  if (dataSamplers) {
    try {
      const parsed = JSON.parse(dataSamplers);
      Object.keys(map).forEach(k => { if (parsed[k]) map[k] = parsed[k]; });
    } catch (e) { /* ignore */ }
  }
  return map;
})();

const keyToTomIdDefaults = Object.fromEntries(
  BATTERY_DEFAULT_PAD_CHARS.map((ch, i) => [ch, `tom-${i + 1}`])
);

const tomSamplerBuffers = {};
const VOLUME_STORAGE_KEY = 'pianoChampeteroVolume';
const DEFAULT_VOLUME = 0.5;
const RATE_STORAGE_KEY = 'pianoChampeteroPlaybackRate';
const RATE_FIXED_STORAGE_KEY = 'pianoChampeteroPlaybackRateFixed';
const PLAYBACK_RATE_MIN = AUDIO_UI.playbackRate?.min ?? 0.5;
const PLAYBACK_RATE_MAX = AUDIO_UI.playbackRate?.max ?? 2;
const DEFAULT_PLAYBACK_RATE = AUDIO_UI.playbackRate?.default ?? 1;

function readStoredVolume() {
  try {
    const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw == null) return DEFAULT_VOLUME;
    const v = parseFloat(raw);
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_VOLUME;
  } catch {
    return DEFAULT_VOLUME;
  }
}

function saveStoredVolume(v) {
  try { localStorage.setItem(VOLUME_STORAGE_KEY, String(v)); } catch { /* ignore */ }
}

/** Slider 0..100 (50 = normal). Left slower, right faster. */
function playbackRateFromSlider(sliderValue) {
  const t = Math.min(100, Math.max(0, Number(sliderValue) || 0));
  if (t <= 50) return PLAYBACK_RATE_MIN + (t / 50) * (1 - PLAYBACK_RATE_MIN);
  return 1 + ((t - 50) / 50) * (PLAYBACK_RATE_MAX - 1);
}

function sliderFromPlaybackRate(rate) {
  const r = Math.min(PLAYBACK_RATE_MAX, Math.max(PLAYBACK_RATE_MIN, Number(rate) || 1));
  if (r <= 1) return Math.round(((r - PLAYBACK_RATE_MIN) / (1 - PLAYBACK_RATE_MIN)) * 50);
  return Math.round(50 + ((r - 1) / (PLAYBACK_RATE_MAX - 1)) * 50);
}

function formatPlaybackRate(rate) {
  return `${Number(rate).toFixed(2)}×`;
}

// ponytail: ceiling = no audio output assert; upgrade = Web Audio rate probe
console.assert(Math.abs(playbackRateFromSlider(50) - 1) < 1e-9);
console.assert(Math.abs(playbackRateFromSlider(0) - PLAYBACK_RATE_MIN) < 1e-9);
console.assert(Math.abs(playbackRateFromSlider(100) - PLAYBACK_RATE_MAX) < 1e-9);
console.assert(sliderFromPlaybackRate(1) === 50);

function readStoredPlaybackRate() {
  try {
    const raw = localStorage.getItem(RATE_STORAGE_KEY);
    if (raw == null) return DEFAULT_PLAYBACK_RATE;
    const v = parseFloat(raw);
    return Number.isFinite(v)
      ? Math.min(PLAYBACK_RATE_MAX, Math.max(PLAYBACK_RATE_MIN, v))
      : DEFAULT_PLAYBACK_RATE;
  } catch {
    return DEFAULT_PLAYBACK_RATE;
  }
}

function saveStoredPlaybackRate(v) {
  try { localStorage.setItem(RATE_STORAGE_KEY, String(v)); } catch { /* ignore */ }
}

function readStoredRateFixed() {
  try {
    return localStorage.getItem(RATE_FIXED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveStoredRateFixed(fixed) {
  try {
    localStorage.setItem(RATE_FIXED_STORAGE_KEY, fixed ? '1' : '0');
  } catch { /* ignore */ }
}

let currentVolume = readStoredVolume();
setMasterVolume(currentVolume);
let currentPlaybackRate = readStoredPlaybackRate();
let playbackRateFixed = readStoredRateFixed();

let keyToTomId = {};

function predecessorGridType(gridType) {
  const i = PAD_GRID_SIZE_ORDER.indexOf(gridType);
  return i > 0 ? PAD_GRID_SIZE_ORDER[i - 1] : null;
}

function getDefaultPadsSounds(total, sourceMap = tomAudioMap) {
  // Hereda los sonidos configurados en la vista batería
  const bateriaSounds = Object.values(sourceMap).filter(Boolean);
  const sounds = [...bateriaSounds];
  // Rellena los restantes con samplers disponibles sin repetir
  const usedFiles = new Set(sounds.map(f => f.toLowerCase()));
  for (let i = 0; sounds.length < total && i < samplerList.length; i++) {
    if (!usedFiles.has(samplerList[i].toLowerCase())) {
      sounds.push(samplerList[i]);
      usedFiles.add(samplerList[i].toLowerCase());
    }
  }
  return sounds.slice(0, total);
}

function loadPadsViewSounds(gridType) {
  const config = gridConfigs[gridType];
  if (!config) return getDefaultPadsSounds(gridConfigs['3x4'].total);
  const defaults = getDefaultPadsSounds(config.total);
  const savedKey = `pianoChampeteroPads_${gridType}`;
  const saved = localStorage.getItem(savedKey);
  let sounds = null;
  if (saved) {
    try { sounds = JSON.parse(saved); } catch (e) { /* ignore */ }
  }
  if (!Array.isArray(sounds)) {
    const pred = predecessorGridType(gridType);
    if (!pred) return [...defaults];
    const predTotal = gridConfigs[pred].total;
    const inherited = loadPadsViewSounds(pred);
    const out = [];
    for (let i = 0; i < config.total; i++) {
      out[i] = i < predTotal ? (inherited[i] || defaults[i]) : defaults[i];
    }
    return out;
  }
  sounds = sounds.slice(0, config.total);
  // Redirects at load for every grid (incl. imported kits): a removed
  // duplicate name resolves to its survivor instead of going silent.
  sounds = sounds.map((s) => (s ? normalizeStoredSamplerPath(String(s)) : s));
  for (let i = sounds.length; i < config.total; i++) sounds[i] = defaults[i];
  return sounds;
}

function savePadsViewSounds(gridType, sounds) {
  try { localStorage.setItem(`pianoChampeteroPads_${gridType}`, JSON.stringify(sounds)); } catch (e) {}
}

let currentViewMode = 'pads';
localStorage.setItem('pianoChampeteroViewMode', 'pads');
let currentGridType = localStorage.getItem('pianoChampeteroGridType') || '3x4';

// Validar que el grid type exista, si no usar default
if (!gridConfigs[currentGridType]) currentGridType = '3x4';

let padsViewState = loadPadsViewSounds(currentGridType);
let padsViewBuffers = {};

// Cache global de TODOS los samplers cargados (evita re-fetch)
const globalSamplerCache = {};
/** @type {Record<string, Promise<AudioBuffer>>} */
const globalSamplerLoading = {};

/** @type {Map<string, string>} */
let samplerByFullPath = new Map();
/** @type {Map<string, string[]>} */
let samplerByBasename = new Map();

function rebuildSamplerIndexes(paths) {
  samplerByFullPath = new Map();
  samplerByBasename = new Map();
  const addPath = (p) => {
    if (!p) return;
    const norm = p.replace(/\\/g, '/');
    samplerByFullPath.set(norm.toLowerCase(), norm);
    const base = samplerBasename(norm).toLowerCase();
    const list = samplerByBasename.get(base) || [];
    if (!list.some((x) => x.toLowerCase() === norm.toLowerCase())) list.push(norm);
    samplerByBasename.set(base, list);
  };
  paths.forEach(addPath);
  samplerList.forEach(addPath);
}

function resolveStoredSampler(stored) {
  return resolveSamplerPath(stored, samplerByFullPath, samplerByBasename);
}

/** Path listed in catalog / samplerList (exists under samplers/). */
function isKnownSamplerPath(path) {
  if (!path) return false;
  const norm = path.replace(/\\/g, '/').toLowerCase();
  if (samplerByFullPath.has(norm)) return true;
  const flat = samplerBasename(path).toLowerCase();
  return samplerList.some((s) => s.toLowerCase() === norm || samplerBasename(s).toLowerCase() === flat);
}

/** Resolve stored path; flat basename fallback when only root copy exists. */
function normalizeStoredSamplerPath(stored) {
  if (!stored) return stored;
  let s = stored.replace(/^Legado sitio\//, 'Originales web/').replace(/\\/g, '/');
  s = s.replace(/^(Originales web\/)00/, '$1');
  if (/^00/.test(s) && !s.includes('/')) s = s.slice(2);
  // Cleanup: path removed as a duplicate → play the copy that was kept.
  // Exact + lowercase + chained lookup: a saved kit must never lose its sound.
  return resolveSamplerRedirect(s, SAMPLER_REDIRECTS);
}

function preferDeployableSampler(stored) {
  if (!stored) return null;
  const normalized = normalizeStoredSamplerPath(stored);
  const resolved = resolveStoredSampler(normalized) || normalized;
  if (isKnownSamplerPath(resolved)) return resolved;
  const flat = samplerBasename(resolved);
  const match = samplerList.find(
    (s) => s.toLowerCase() === flat.toLowerCase() || samplerBasename(s).toLowerCase() === flat.toLowerCase()
  );
  return match || null;
}

function reconcileSamplerAssignments() {
  const preserveBlank = shouldPreserveBlankAssignments();
  let changed = false;
  Object.keys(tomAudioMap).forEach((tomId) => {
    const stored = tomAudioMap[tomId];
    if (stored === '' && preserveBlank) return;
    const preferred = preferDeployableSampler(stored);
    const next = preferred ?? tomSamplersDefaults[tomId];
    if (next !== stored) {
      tomAudioMap[tomId] = next;
      changed = true;
    }
  });
  const padTotal = gridConfigs[currentGridType]?.total ?? 12;
  const padDefaults = getDefaultPadsSounds(padTotal);
  padsViewState = padsViewState.map((p, i) => {
    if (p === '' && preserveBlank) return p;
    const preferred = preferDeployableSampler(p);
    if (preferred) {
      if (preferred !== p) changed = true;
      return preferred;
    }
    const next = padDefaults[i] || '';
    if (next !== p) changed = true;
    return next;
  });
  if (changed) {
    saveSamplers();
    savePadsViewSounds(currentGridType, padsViewState);
  }
}

/** Unlock AudioContext early (capture) so hit path rarely waits on resume(). */
function initAudioWarmup() {
  let primed = false;
  const playSilentUnlock = () => {
    try {
      const buf = audioCtx.createBuffer(1, 1, audioCtx.sampleRate);
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(audioCtx.destination);
      src.start(0);
    } catch { /* ignore */ }
  };
  const warm = () => {
    // Fast-path: zero work on every hit once AudioContext is running and unlocked
    if (primed && audioCtx.state === 'running') return;
    ensurePlaybackAudioSession();
    if (audioCtx.state !== 'running') {
      primed = false;
      void audioCtx.resume();
    }
    // iOS: silent buffer unlocks output on first gesture and after interruptions
    if (primed) return;
    primed = true;
    playSilentUnlock();
  };
  // Re-arm silent unlock if iOS puts the context into 'suspended' or 'interrupted'
  try {
    audioCtx.addEventListener('statechange', () => {
      if (audioCtx.state !== 'running') primed = false;
    });
  } catch { /* ignore */ }
  document.addEventListener('pointerdown', warm, { capture: true, passive: true });
  document.addEventListener('keydown', warm, { capture: true, passive: true });
  document.addEventListener('touchstart', warm, { capture: true, passive: true });
  document.addEventListener('touchend', warm, { capture: true, passive: true });
  document.addEventListener('user-gesture', warm);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    ensurePlaybackAudioSession();
    if (audioCtx.state !== 'running') {
      primed = false;
      void audioCtx.resume();
    }
  });
}

function assignedSamplerPaths() {
  const files = new Set(Object.values(tomAudioMap).filter(Boolean));
  padsViewState.forEach((f) => { if (f) files.add(f); });
  return files;
}

async function preloadSamplerFile(fileName) {
  if (!fileName) return null;
  const candidates = [fileName];
  const flat = samplerBasename(fileName);
  if (flat && flat !== fileName) candidates.push(flat);

  for (const path of candidates) {
    const url = samplerUrl(path);
    if (globalSamplerCache[url]) {
      tomSamplerBuffers[fileName] = globalSamplerCache[url];
      return globalSamplerCache[url];
    }
    try {
      const buffer = await loadSamplerBuffer(url);
      tomSamplerBuffers[fileName] = buffer;
      if (path !== fileName) tomSamplerBuffers[path] = buffer;
      return buffer;
    } catch { /* try flat fallback */ }
  }
  tomSamplerBuffers[fileName] = null;
  return null;
}

let keyToPadIndex = Object.create(null);

/** While applying a blank preset before activeKitId switches (create «Desde 0»). */
let applyingBlankPreset = false;

function shouldPreserveBlankAssignments() {
  return applyingBlankPreset || isActiveKitBlank();
}

/** Set from DOMContentLoaded: generatePadsView lives at module scope and cannot see nested functions. */
let openPadEditModalRef = null;

function padKeysStorageKey(gridType) {
  return `pianoChampeteroPadKeys_${gridType}`;
}

function loadPadKeysSavedObject(gridType) {
  try {
    const raw = localStorage.getItem(padKeysStorageKey(gridType));
    if (raw === null) return null;
    const o = JSON.parse(raw);
    return o && typeof o === 'object' ? o : null;
  } catch {
    return null;
  }
}

function findCanonicalCodeForPad(map, padIndex) {
  const hits = [];
  for (const [k, v] of Object.entries(map)) {
    if (v !== padIndex) continue;
    if (/^Key[A-Z]$/.test(k) || /^Digit[0-9]$/.test(k) || /^Numpad[0-9]$/.test(k)) hits.push(k);
  }
  hits.sort();
  return hits[0] || null;
}

/**
 * One canonical key per pad index; re-adds lowercase letter aliases for Key* codes.
 * @param {Record<string, number>} out
 * @param {number} total
 */
function normalizePlayablePadKeyMap(out, total) {
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (typeof v !== 'number' || v < 0 || v >= total) delete out[k];
  }
  for (const k of Object.keys(out)) {
    if (/^[a-z]$/.test(k)) delete out[k];
  }
  for (let p = 0; p < total; p++) {
    const hits = [];
    for (const [k, v] of Object.entries(out)) {
      if (v !== p) continue;
      if (/^Key[A-Z]$/.test(k) || /^Digit[0-9]$/.test(k) || /^Numpad[0-9]$/.test(k)) hits.push(k);
    }
    hits.sort();
    const keep = hits[0];
    for (const h of hits) {
      if (h !== keep) delete out[h];
    }
  }
  const usedKeys = new Set(Object.keys(out));
  for (let p = 0; p < total; p++) {
    if (findCanonicalCodeForPad(out, p)) continue;
    for (const ch of DEFAULT_PAD_KEY_CHAR_ORDER) {
      const code = 'Key' + ch.toUpperCase();
      if (!usedKeys.has(code)) {
        out[code] = p;
        out[ch] = p;
        usedKeys.add(code);
        usedKeys.add(ch);
        break;
      }
    }
  }
  for (const [k, v] of Object.entries({ ...out })) {
    const m = /^Key([A-Z])$/.exec(k);
    if (m) out[m[1].toLowerCase()] = v;
  }
}

function persistPadKeysForCurrentGrid() {
  const total = gridConfigs[currentGridType]?.total || 0;
  const hasAny = Object.values(keyToPadIndex).some((v) => typeof v === 'number');
  if (!hasAny) {
    try {
      localStorage.setItem(padKeysStorageKey(currentGridType), JSON.stringify({}));
    } catch { /* ignore */ }
    return;
  }
  normalizePlayablePadKeyMap(keyToPadIndex, total);
  const canon = Object.create(null);
  for (let p = 0; p < total; p++) {
    const c = findCanonicalCodeForPad(keyToPadIndex, p);
    if (c) canon[c] = p;
  }
  try {
    localStorage.setItem(padKeysStorageKey(currentGridType), JSON.stringify(canon));
  } catch {}
}

function buildPadKeyMapFromSaved(total, saved) {
  const base = buildPadKeyIndexMap(total);
  const out = { ...base };
  const entries = Object.entries(saved).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [rawKey, rawVal] of entries) {
    let code = rawKey;
    if (/^[a-z]$/.test(code)) code = 'Key' + code.toUpperCase();
    else if (/^[A-Z]$/.test(code)) code = 'Key' + code;
    else if (/^[0-9]$/.test(code)) code = 'Digit' + code;
    if (!/^Key[A-Z]$/.test(code) && !/^Digit[0-9]$/.test(code) && !/^Numpad[0-9]$/.test(code)) continue;
    const idx = rawVal | 0;
    if (idx < 0 || idx >= total) continue;
    for (const k of Object.keys(out)) {
      if (out[k] === idx) delete out[k];
    }
    delete out[code];
    const mk = /^Key([A-Z])$/.exec(code);
    if (mk) delete out[mk[1].toLowerCase()];
    out[code] = idx;
    if (mk) out[mk[1].toLowerCase()] = idx;
  }
  normalizePlayablePadKeyMap(out, total);
  return out;
}

function computePadKeysForGrid(gridType) {
  const config = gridConfigs[gridType];
  const total = config ? config.total : 0;
  if (!total) return buildPadKeyIndexMap(gridConfigs['3x4'].total);
  const saved = loadPadKeysSavedObject(gridType);
  if (saved !== null && Object.keys(saved).length > 0) {
    return buildPadKeyMapFromSaved(total, saved);
  }
  if (saved !== null && Object.keys(saved).length === 0 && shouldPreserveBlankAssignments()) {
    return {};
  }
  const pred = predecessorGridType(gridType);
  if (!pred) {
    return buildPadKeyIndexMap(total);
  }
  const predTotal = gridConfigs[pred].total;
  const predMap = computePadKeysForGrid(pred);
  const base = buildPadKeyIndexMap(total);
  const out = { ...base };
  for (let p = 0; p < predTotal; p++) {
    const code = findCanonicalCodeForPad(predMap, p);
    if (!code) continue;
    for (const k of Object.keys(out)) {
      if (out[k] === p) delete out[k];
    }
    delete out[code];
    const mk = /^Key([A-Z])$/.exec(code);
    if (mk) delete out[mk[1].toLowerCase()];
    out[code] = p;
    if (mk) out[mk[1].toLowerCase()] = p;
  }
  normalizePlayablePadKeyMap(out, total);
  return out;
}

function rebuildPadKeyIndexMap() {
  keyToPadIndex = computePadKeysForGrid(currentGridType);
}

function saveKeyMapping(map) { try { const normalized = normalizeKeyMap(map); localStorage.setItem('pianoChampeteroKeyMap', JSON.stringify(normalized)); } catch (e) {} }
function loadKeyMapping() {
  const data = localStorage.getItem('pianoChampeteroKeyMap');
  if (!data) return null;
  try {
    const parsed = JSON.parse(data);
    const normalized = normalizeKeyMap(parsed);
    try {
      if (JSON.stringify(parsed) !== JSON.stringify(normalized)) {
        localStorage.setItem('pianoChampeteroKeyMap', JSON.stringify(normalized));
      }
    } catch (e) { /* ignore write errors */ }
    return normalized;
  } catch { return null; }
}

function normalizeKeyMap(rawMap) {
  const out = {};
  Object.entries(rawMap || {}).forEach(([k, v]) => {
    if (!k) return;
    let code = null;
    if (/^(Key|Digit|Numpad)[A-Za-z0-9]+$/.test(k)) code = k;
    else if (k.startsWith('c:')) code = k.slice(2);
    else if (k.startsWith('k:')) {
      const ch = k.slice(2);
      if (/^[A-Za-z]$/.test(ch)) code = 'Key' + ch.toUpperCase();
      else if (/^[0-9]$/.test(ch)) code = 'Digit' + ch;
    }     else if (/^[A-Za-z]$/.test(k)) code = 'Key' + k.toUpperCase();
    else if (/^[0-9]$/.test(k)) code = 'Digit' + k;
    else code = k;
    if (code) out[code] = v;
  });
  return out;
}

function prettyLabelFromId(id) {
  if (!id) return '';
  if (id.startsWith('Key')) return id.slice(3).toUpperCase();
  if (id.startsWith('Digit')) return id.slice(5);
  if (id.startsWith('Numpad')) return id.slice(6);
  return id.toUpperCase();
}

function padKeyDisplayLabel(padIndex, total) {
  if (padIndex < 0 || padIndex >= total) return '';
  const code = findCanonicalCodeForPad(keyToPadIndex, padIndex);
  if (code) return prettyLabelFromId(code);
  if (!shouldPreserveBlankAssignments() && padIndex < DEFAULT_PAD_KEY_CHAR_ORDER.length) {
    return DEFAULT_PAD_KEY_CHAR_ORDER[padIndex].toUpperCase();
  }
  return '';
}

function prettyName(fileName) {
  if (!fileName) return '';
  let name = samplerBasename(fileName).replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ');
  // Strip leading zeros/digits only if followed by text (e.g. "00COMO DD14" -> "COMO DD14")
  // Keep pure numbers like "142" intact
  name = name.replace(/^[\d\s]+(?=[^\d\s])/, '');
  return name.trim();
}

function samplerPathsMatch(a, b) {
  return String(a || '').replace(/\\/g, '/').toLowerCase() === String(b || '').replace(/\\/g, '/').toLowerCase();
}

/**
 * Pads of the current grid already using `path` (labels like "Q" / "Pad 4").
 * `excludeIndex` skips the pad being edited so it does not flag itself.
 */
function padUsageLabels(path, excludeIndex) {
  if (!path) return [];
  const total = gridConfigs[currentGridType]?.total || 0;
  const labels = [];
  for (let i = 0; i < total; i++) {
    if (i === excludeIndex) continue;
    if (!padsViewState[i]) continue;
    if (!samplerPathsMatch(padsViewState[i], path)) continue;
    labels.push(padKeyDisplayLabel(i, total) || `Pad ${i + 1}`);
  }
  return labels;
}

/** Toms of the battery (legacy view) already using `path`, excluding the one being edited. */
function tomUsageLabels(path, excludeTomId) {
  if (!path) return [];
  const labels = [];
  Object.keys(tomAudioMap).forEach((tomId) => {
    if (tomId === excludeTomId) return;
    if (!tomAudioMap[tomId]) return;
    if (!samplerPathsMatch(tomAudioMap[tomId], path)) return;
    labels.push(`Tom ${tomId.replace(/^tom-/, '')}`);
  });
  return labels;
}

// ===== Duplicados: mismo audio guardado con otro nombre =====

/** path (lower, slashes) → Promise<fingerprint | null>. Cleared per session. */
const samplerFingerprints = new Map();

/** FNV-1a 32-bit over raw bytes as a short hex string. */
function fnv1aChecksum(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Cheap identity: total byte size + hash of the first 64 KB.
 * Reads only a slice (GitHub Pages honours Range), so 20 assigned sounds
 * cost ~1.3 MB instead of hundreds.
 */
function getSamplerFingerprint(path) {
  if (!path) return Promise.resolve(null);
  const key = path.replace(/\\/g, '/').toLowerCase();
  if (!samplerFingerprints.has(key)) {
    samplerFingerprints.set(key, (async () => {
      const SLICE = 64 * 1024;
      try {
        const res = await fetch(samplerUrl(path), { headers: { Range: `bytes=0-${SLICE - 1}` } });
        if (!res.ok) return null;
        const range = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
        const total = range ? Number(range[1]) : Number(res.headers.get('content-length')) || 0;
        const bytes = new Uint8Array(await res.arrayBuffer());
        const slice = bytes.length > SLICE ? bytes.subarray(0, SLICE) : bytes;
        if (!slice.length) return null;
        return `${total}:${slice.length}:${fnv1aChecksum(slice)}`;
      } catch {
        return null;
      }
    })());
  }
  return samplerFingerprints.get(key);
}

/** Assigned slots (current pads + battery toms) minus the one being edited. */
function assignedSoundEntries({ skipPadIndex = null, skipTomId = null } = {}) {
  const entries = [];
  const total = gridConfigs[currentGridType]?.total || 0;
  for (let i = 0; i < total; i++) {
    if (i === skipPadIndex) continue;
    const path = padsViewState[i];
    if (path) entries.push({ label: padKeyDisplayLabel(i, total) || `Pad ${i + 1}`, path });
  }
  Object.keys(tomAudioMap).forEach((tomId) => {
    if (tomId === skipTomId) return;
    const path = tomAudioMap[tomId];
    if (path) entries.push({ label: `Tom ${tomId.replace(/^tom-/, '')}`, path });
  });
  return entries;
}

function joinLabels(labels) {
  if (labels.length <= 1) return labels[0] || '';
  return `${labels.slice(0, -1).join(', ')} y ${labels[labels.length - 1]}`;
}

let duplicateNoteToken = 0;

function setDuplicateNote(text) {
  const note = document.getElementById('sampler-duplicate-note');
  if (!note) return;
  note.textContent = text || '';
  note.hidden = !text;
}

/**
 * Compares raw file bytes so two samplers renamed differently are still caught.
 * `selectedPath` (the row just clicked) takes priority over assigned-vs-assigned.
 */
async function refreshDuplicateNote(selectedPath = '') {
  const token = ++duplicateNoteToken;
  const entries = assignedSoundEntries({
    skipPadIndex: padSeleccionado !== null && padSeleccionado !== undefined ? padSeleccionado : null,
    skipTomId: tomSeleccionado?.id || null,
  });

  const selected = selectedPath
    ? { label: '', path: selectedPath, fp: await getSamplerFingerprint(selectedPath) }
    : null;
  const resolved = await Promise.all(
    entries.map(async (entry) => ({ ...entry, fp: await getSamplerFingerprint(entry.path) }))
  );
  if (token !== duplicateNoteToken) return;

  if (selected?.fp) {
    const sameContent = resolved.filter(
      (entry) => entry.fp === selected.fp && !samplerPathsMatch(entry.path, selected.path)
    );
    if (sameContent.length) {
      setDuplicateNote(`Esta pista es la misma que ya suena en ${joinLabels(sameContent.map((e) => e.label))}.`);
      return;
    }
  }

  const groups = new Map();
  resolved.forEach((entry) => {
    if (!entry.fp) return;
    const group = groups.get(entry.fp) || [];
    group.push(entry);
    groups.set(entry.fp, group);
  });

  for (const group of groups.values()) {
    const seen = new Set();
    const labels = [];
    group.forEach((entry) => {
      const key = entry.path.replace(/\\/g, '/').toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      labels.push(entry.label);
    });
    if (labels.length > 1) {
      setDuplicateNote(`${joinLabels(labels)} tienen la misma pista con nombres distintos.`);
      return;
    }
  }

  setDuplicateNote('');
}

function saveSamplers() {
  const payload = {};
  Object.keys(tomAudioMap).forEach(k => {
    payload[k] = tomAudioMap[k] ? tomAudioMap[k].replace(/\\/g, '/') : '';
  });
  try { localStorage.setItem('pianoChampeteroSamplers', JSON.stringify(payload)); } catch {}
}

function resetSettings() {
  localStorage.removeItem('pianoChampeteroSamplers');
  localStorage.removeItem('pianoChampeteroKeyMap');
  Object.keys(gridConfigs).forEach(g => {
    try { localStorage.removeItem(padKeysStorageKey(g)); } catch {}
    try { localStorage.removeItem(`pianoChampeteroPads_${g}`); } catch {}
  });
  Object.keys(tomAudioMap).forEach(k => tomAudioMap[k] = tomSamplersDefaults[k]);
  rebuildPadKeyIndexMap();
  padsViewState = loadPadsViewSounds(currentGridType);
}

async function loadAvailableSamplers() {
  rebuildSamplerIndexes([...samplerList]);

  const cat = await loadSamplerCatalog().catch(() => null);
  if (cat?.files?.length) {
    rebuildSamplerIndexes([...samplerList, ...cat.files.map((f) => f.path)]);
  }

  reconcileSamplerAssignments();
}

// Carga un sampler con cache global (evita re-fetch); una sola promesa por URL en vuelo
async function loadSamplerBuffer(url) {
  if (globalSamplerCache[url]) return globalSamplerCache[url];
  if (globalSamplerLoading[url]) return globalSamplerLoading[url];
  globalSamplerLoading[url] = (async () => {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Sampler HTTP ${response.status}`);
      const arrayBuffer = await response.arrayBuffer();
      // slice: decodeAudioData may detach the buffer (Safari); keep original fetch reusable
      const buffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
      globalSamplerCache[url] = buffer;
      return buffer;
    } finally {
      delete globalSamplerLoading[url];
    }
  })();
  return globalSamplerLoading[url];
}

// Preload: solo sonidos asignados (batería + pads actuales). Catálogo = bajo demanda en Editar.
async function preloadAllSamplers() {
  await loadAvailableSamplers();
  await Promise.all([...assignedSamplerPaths()].map((fileName) => preloadSamplerFile(fileName)));
}


/** Cached leading-silence skip (in seconds) per AudioBuffer — trims MP3/WAV dead air once at decode. */
const bufferStartOffsets = new WeakMap();
const START_SILENCE_THRESHOLD = 0.012;
const START_SILENCE_MIN_SEC = 0.002;
const START_SILENCE_MAX_SEC = 0.15;
const START_SILENCE_PRE_ROLL_SEC = 0.001;

function getBufferStartOffset(buffer) {
  if (bufferStartOffsets.has(buffer)) return bufferStartOffsets.get(buffer);
  let offset = 0;
  try {
    const sr = buffer.sampleRate;
    const scanLen = Math.min(buffer.length, Math.floor(sr * START_SILENCE_MAX_SEC));
    const channels = Math.min(buffer.numberOfChannels, 2);
    let firstIdx = scanLen;
    for (let ch = 0; ch < channels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < firstIdx; i++) {
        const v = data[i];
        if (v > START_SILENCE_THRESHOLD || v < -START_SILENCE_THRESHOLD) {
          firstIdx = i;
          break;
        }
      }
    }
    if (firstIdx < scanLen) {
      const trimmed = Math.max(0, firstIdx / sr - START_SILENCE_PRE_ROLL_SEC);
      if (trimmed >= START_SILENCE_MIN_SEC) offset = trimmed;
    }
  } catch { /* ignore */ }
  bufferStartOffsets.set(buffer, offset);
  return offset;
}

function playSamplerVoice(buffer, voiceKey, { force = false } = {}) {
  const now = audioCtx.currentTime;
  const last = lastTriggerAt.get(voiceKey) ?? 0;
  // Ghost-tap shield; note-repeat ticks pass force so mask never skips a beat
  if (!force && now - last < RETRIGGER_MASK_SEC) return;

  const prev = activeVoices.get(voiceKey);
  if (prev) {
    try { prev.source.stop(); } catch { /* already stopped */ }
    activeVoices.delete(voiceKey);
  }

  lastTriggerAt.set(voiceKey, now);

  // No per-hit GainNode — volume on masterGain (audio-bus)
  const source = audioCtx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = currentPlaybackRate;
  connectHitToOutput(source);

  const voice = { source };
  activeVoices.set(voiceKey, voice);
  source.onended = () => {
    if (activeVoices.get(voiceKey) === voice) activeVoices.delete(voiceKey);
  };

  const startOffset = getBufferStartOffset(buffer);
  if (startOffset > 0) source.start(0, startOffset);
  else source.start(0);
  pulseAudioVisualizer();
}

/** Live pitch bend: update voices already playing. */
function applyPlaybackRateToActiveVoices(rate) {
  for (const voice of activeVoices.values()) {
    try {
      voice.source.playbackRate.value = rate;
    } catch { /* stopped */ }
  }
}

function setPlaybackRate(rate, { persist = false } = {}) {
  currentPlaybackRate = Math.min(PLAYBACK_RATE_MAX, Math.max(PLAYBACK_RATE_MIN, rate));
  applyPlaybackRateToActiveVoices(currentPlaybackRate);
  if (persist) saveStoredPlaybackRate(currentPlaybackRate);
}

// PLAY: buffer ya en RAM, start(0), sin await
function playTomSampler(tomId, { force = false } = {}) {
  const fileName = tomAudioMap[tomId];
  if (!fileName) return;
  const url = samplerUrl(fileName);
  const buffer = tomSamplerBuffers[fileName] || globalSamplerCache[url];
  if (!buffer) {
    // iOS: first tap often lands before decode — play when buffer ready (ctx already unlocked)
    void preloadSamplerFile(fileName).then((buf) => {
      if (!buf) return;
      tomSamplerBuffers[fileName] = buf;
      playTomSampler(tomId, { force: true });
    });
    return;
  }
  playSamplerVoice(buffer, `tom:${tomId}`, { force });
}

/** @param {HTMLElement | null | undefined} el */
function flashHitElement(el) {
  if (!el || modoEdicion) return;
  if (el._flashTimer) {
    clearTimeout(el._flashTimer);
    el._flashTimer = undefined;
  }

  // Web Animations API: restarts cleanly at 0% on EVERY rapid tap, never sticks, zero reflow
  if (typeof el.animate === 'function') {
    const isReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const scalePeak = isReduced ? 1.045 : 1.075;
    const brightPeak = isDark ? 1.32 : 1.30;

    el.classList.add('is-hitting');
    if (el._hitAnim) el._hitAnim.cancel();
    el._hitAnim = el.animate(
      [
        { transform: `scale(${scalePeak})`, filter: `brightness(${brightPeak}) saturate(1.16)`, offset: 0 },
        { transform: `scale(${isReduced ? 1.02 : 1.035})`, filter: `brightness(${isDark ? 1.16 : 1.14}) saturate(1.08)`, offset: 0.45 },
        { transform: 'scale(1)', filter: 'brightness(1) saturate(1)', offset: 1 },
      ],
      { duration: HIT_FLASH_MS, easing: 'ease-out' }
    );

    let flashEl = el._flashEl;
    if (!flashEl) {
      flashEl = document.createElement('span');
      flashEl.className = 'hit-flash-overlay';
      flashEl.setAttribute('aria-hidden', 'true');
      el.appendChild(flashEl);
      el._flashEl = flashEl;
    }
    if (el._burstAnim) el._burstAnim.cancel();
    el._burstAnim = flashEl.animate(
      [
        { opacity: isDark ? 0.78 : 0.85, transform: 'scale(0.86)' },
        { opacity: 0, transform: 'scale(1.18)' },
      ],
      { duration: HIT_FLASH_MS, easing: 'ease-out' }
    );

    el._flashTimer = setTimeout(() => {
      el.classList.remove('is-hitting');
      el._flashTimer = undefined;
    }, HIT_FLASH_MS + 10);
    return;
  }

  // Fallback for very old browsers
  el.classList.remove('active');
  requestAnimationFrame(() => {
    el.classList.add('active');
    el._flashTimer = setTimeout(() => {
      el.classList.remove('active');
      el._flashTimer = undefined;
    }, HIT_FLASH_MS);
  });
}

function flashTomButton(tomId) {
  flashHitElement(document.getElementById(tomId));
}

function activateTomSampler(tomId, { flash = true } = {}) {
  // iOS: play in the same turn as the gesture — don't wait only on resume().then()
  const needsUnlock = audioCtx.state !== 'running';
  if (needsUnlock) void audioCtx.resume();
  playTomSampler(tomId);
  if (needsUnlock) {
    void audioCtx.resume().then(() => {
      if (audioCtx.state === 'running') playTomSampler(tomId, { force: true });
    });
  }
  if (isPatternCapturing()) notifyPatternHit({ kind: 'tom', id: tomId });
  if (flash) flashTomButton(tomId);
}

function beginTomNoteRepeat(tomId) {
  if (!isNoteRepeatEnabled()) return;
  const key = tomVoiceKey(tomId);
  startNoteRepeat(key, () => {
    flashTomButton(tomId);
    playTomSampler(tomId, { force: true });
  });
}

function endTomNoteRepeat(tomId) {
  stopNoteRepeat(tomVoiceKey(tomId));
}

// Pads view functions
function generateGridOptions() {
  const container = document.getElementById('grid-options');
  if (!container) return;
  container.innerHTML = '';
  Object.entries(gridConfigs).forEach(([key, config]) => {
    const btn = document.createElement('button');
    btn.className = 'grid-opt' + (key === currentGridType ? ' active' : '');
    btn.dataset.grid = key;
    btn.title = config.total + ' pads';
    btn.textContent = config.total;
    btn.addEventListener('click', () => changeGrid(key));
    container.appendChild(btn);
  });
}

function switchView(_view) {
  // Pads-only product surface — battery view removed from UI.
  currentViewMode = 'pads';
  localStorage.setItem('pianoChampeteroViewMode', 'pads');

  const padsView = document.getElementById('pads-view');
  const gridSelector = document.getElementById('grid-selector');
  if (padsView) padsView.classList.remove('hidden');
  if (gridSelector) gridSelector.style.display = 'flex';
  generateGridOptions();
  generatePadsView();
  scheduleResponsivePadsLayout();
  refreshBatteryPresets();
}

function changeGrid(gridType) {
  currentGridType = gridType;
  localStorage.setItem('pianoChampeteroGridType', gridType);
  padsViewState = loadPadsViewSounds(gridType);
  generateGridOptions();
  const padsGrid = document.getElementById('pads-grid');
  padsGrid.className = 'pads-grid grid-' + gridType;
  generatePadsView();
  scheduleResponsivePadsLayout();
}

async function preloadPadsViewBuffer(index) {
  const fileName = padsViewState[index];
  if (!fileName) return null;
  return await preloadSamplerFile(fileName);
}

function playPadSound(index, { force = false } = {}) {
  const fileName = padsViewState[index];
  const url = fileName ? samplerUrl(fileName) : '';
  const buffer = padsViewBuffers[index] || (url ? globalSamplerCache[url] : null);
  if (!buffer) {
    if (!fileName) return;
    // iOS: flash ran but buffer still decoding → play as soon as ready
    void preloadPadsViewBuffer(index).then((buf) => {
      if (!buf) return;
      padsViewBuffers[index] = buf;
      playPadSound(index, { force: true });
    });
    return;
  }
  playSamplerVoice(buffer, `pad:${index}`, { force });
}

function flashPadButton(index) {
  flashHitElement(document.getElementById('pads-grid')?.children[index]);
}

function activatePadSound(index, { flash = true } = {}) {
  // iOS: resume().then(play) alone often loses the user-gesture → flash, no sound
  const needsUnlock = audioCtx.state !== 'running';
  if (needsUnlock) void audioCtx.resume();
  playPadSound(index);
  if (needsUnlock) {
    void audioCtx.resume().then(() => {
      if (audioCtx.state === 'running') playPadSound(index, { force: true });
    });
  }
  if (isPatternCapturing()) notifyPatternHit({ kind: 'pad', id: index });
  if (flash) flashPadButton(index);
}

function beginPadNoteRepeat(index) {
  if (!isNoteRepeatEnabled()) return;
  const key = padVoiceKey(index);
  startNoteRepeat(key, () => {
    flashPadButton(index);
    playPadSound(index, { force: true });
  });
}

function endPadNoteRepeat(index) {
  stopNoteRepeat(padVoiceKey(index));
}

function generatePadsView() {
  const padsGrid = document.getElementById('pads-grid');
  if (!padsGrid) return;

  const config = gridConfigs[currentGridType];
  rebuildPadKeyIndexMap();
  padsGrid.innerHTML = '';
  padsGrid.className = 'pads-grid grid-' + currentGridType;
  // iOS Safari: kill text-selection UI (blue handles / underline under finger)
  if (!padsGrid._iosSelectGuard) {
    padsGrid._iosSelectGuard = true;
    const clearPadSelection = () => {
      if (typeof window.getSelection !== 'function') return;
      const sel = window.getSelection();
      if (sel && sel.rangeCount) sel.removeAllRanges();
    };
    padsGrid.addEventListener('selectstart', (e) => e.preventDefault());
    padsGrid.addEventListener('touchstart', clearPadSelection, { passive: true });
    document.addEventListener('selectionchange', () => {
      if (!padsGrid.isConnected) return;
      if (!padsGrid.querySelector('.pad-item:active, .pad-item.active')) return;
      clearPadSelection();
    });
  }

  for (let i = 0; i < config.total; i++) {
    const pad = document.createElement('button');
    pad.type = 'button';
    pad.className = 'pad-item';
    pad.dataset.padIndex = String(i);

    const keyText = padKeyDisplayLabel(i, config.total);
    const soundText = prettyName(padsViewState[i]) || '—';
    pad.setAttribute('aria-label', `${keyText}, ${soundText}`);

    const keyLabel = document.createElement('span');
    keyLabel.className = 'pad-key';
    keyLabel.setAttribute('aria-hidden', 'true');
    keyLabel.dataset.label = keyText;

    const soundLabel = document.createElement('span');
    soundLabel.className = 'pad-sound';
    soundLabel.setAttribute('aria-hidden', 'true');
    soundLabel.dataset.label = soundText;

    pad.appendChild(keyLabel);
    pad.appendChild(soundLabel);
    padsGrid.appendChild(pad);

    // Touch fast-path: fires immediately before synthesized pointerdown on iOS/Android
    pad.addEventListener('touchstart', (e) => {
      if (modoEdicion) {
        e.preventDefault();
        if (openPadEditModalRef) openPadEditModalRef(i);
        return;
      }
      activatePadSound(i);
      beginPadNoteRepeat(i);
      const target = { kind: 'pad', id: i };
      for (let t = 0; t < e.changedTouches.length; t++) {
        touchGlideMap.set(e.changedTouches[t].identifier, target);
      }
      e.preventDefault();
    }, { passive: false });

    pad.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return;
      if (e.button !== 0) return;
      if (modoEdicion) {
        e.preventDefault();
        if (openPadEditModalRef) openPadEditModalRef(i);
        return;
      }
      e.preventDefault();
      const target = { kind: 'pad', id: i };
      activatePadSound(i);
      beginPadNoteRepeat(i);
      beginPlayGlide(e, target);
    });
  }

  // Preload buffers en paralelo para pads view
  Object.keys(padsViewBuffers).forEach(k => delete padsViewBuffers[k]);
  if (config.total > 0) {
    Promise.all(Array.from({length: config.total}, (_, i) =>
      preloadPadsViewBuffer(i).then(buf => { if (buf) padsViewBuffers[i] = buf; })
    ));
  }
}

let refreshBatteryPresets = () => {};
/** @type {{ refresh?: () => void, onEditEnter?: () => void, onEditExit?: () => void } | null} */
let batteryPresetsCtl = null;
let tomSeleccionado = null;
let samplerSeleccionado = null;
let activeTab = 'sampler';
let lastCapturedCode = null;
let padSeleccionado = null;
let padSamplerSeleccionado = null;

function actualizarNombresPads() {
  const tomToKeys = {};
  Object.entries(keyToTomId).forEach(([key, tomId]) => { tomToKeys[tomId] = tomToKeys[tomId] || []; tomToKeys[tomId].push(key); });
  Object.keys(tomAudioMap).forEach(tomId => {
    const boton = document.getElementById(tomId);
    if (!boton) return;
    const soundSpan = boton.querySelector('.battery-tom-info-sound');
    if (soundSpan) {
      const fullName = prettyName(tomAudioMap[tomId]);
      soundSpan.textContent = fullName || '—';
      soundSpan.title = fullName || 'Sin sonido';
    }
  });
}

function actualizarEtiquetasTeclas(keyMap) {
  const tomToKeys = {};
  Object.entries(keyMap).forEach(([key, tomId]) => { tomToKeys[tomId] = tomToKeys[tomId] || []; tomToKeys[tomId].push(key); });
  Object.keys(tomAudioMap).forEach(tomId => {
    const boton = document.getElementById(tomId);
    if (!boton) return;
    const span = boton.querySelector('.battery-tom-key');
    const keys = tomToKeys[tomId] || [];
    if (span) span.textContent = keys.map(k => prettyLabelFromId(k)).join(' / ');
  });
}

const IMMERSION_STORAGE_KEY = 'pianoChampeteroImmersionMode';

function setImmersionMode(on) {
  document.body.classList.toggle('immersion-mode', on);
  const btn = document.getElementById('immersion-btn');
  if (btn) {
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = on ? 'Mostrar menú y cinta' : 'Ocultar menú y cinta para más espacio';
    const icon = btn.querySelector('i');
    const label = btn.querySelector('.immersion-btn-label');
    if (icon) icon.className = on ? 'fa-solid fa-compress' : 'fa-solid fa-expand';
    if (label) label.textContent = on ? 'Salir' : 'Inmersión';
  }
  try { localStorage.setItem(IMMERSION_STORAGE_KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
  setTimeout(scheduleResponsivePadsLayout, 450);
}

function initImmersionMode() {
  const btn = document.getElementById('immersion-btn');
  if (!btn) return;
  setImmersionMode(document.body.classList.contains('immersion-mode'));
  btn.addEventListener('click', () => {
    setImmersionMode(!document.body.classList.contains('immersion-mode'));
  });
}

/**
 * "Más" only when options don't fit ONE row — all tiers (incl. desktop).
 * Never wrap the bar to fake more space; wrap only when panel is open.
 */
function initMoreControls() {
  const bar = document.querySelector('.virtual-page .controls-bar');
  const btn = document.getElementById('more-controls-btn');
  const panel = document.getElementById('more-controls-panel');
  if (!bar || !btn || !panel) return;

  const TOLERANCE_ENTER_PX = 4;
  const TOLERANCE_EXIT_PX = 12;

  let open = false;
  let syncing = false;
  /** Hysteresis: stay in overflow until clearly fits. */
  let overflowOn = false;

  const applyExpanded = () => {
    bar.classList.remove('controls-bar--overflow', 'controls-bar--more-open', 'controls-bar--roomy');
    btn.hidden = true;
    panel.hidden = false;
    btn.setAttribute('aria-expanded', 'false');
    overflowOn = false;
  };

  const applyOverflow = (isOpen) => {
    bar.classList.remove('controls-bar--roomy');
    bar.classList.add('controls-bar--overflow');
    bar.classList.toggle('controls-bar--more-open', isOpen);
    btn.hidden = false;
    panel.hidden = !isOpen;
    btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    overflowOn = true;
  };

  const setOpen = (next) => {
    if (!overflowOn || !bar.classList.contains('controls-bar--overflow')) {
      open = false;
      applyExpanded();
      return;
    }
    open = !!next;
    applyOverflow(open);
  };

  /** Visible chrome pieces excluding Más (unwrap panel children). */
  const collectPieces = () => {
    const pieces = [];
    for (const el of bar.children) {
      if (el === btn) continue;
      if (el === panel) {
        for (const child of panel.children) {
          if (child instanceof HTMLElement) pieces.push(child);
        }
        continue;
      }
      if (el instanceof HTMLElement) pieces.push(el);
    }
    return pieces;
  };

  const sumPieceWidths = (pieces, gap) => {
    let total = 0;
    let counted = 0;
    for (const el of pieces) {
      if (getComputedStyle(el).display === 'none') continue;
      const w = el.getBoundingClientRect().width;
      if (w <= 0) continue;
      total += w + (counted > 0 ? gap : 0);
      counted += 1;
    }
    return total;
  };

  /**
   * Force expanded + single row, measure intrinsic chrome width vs bar.
   * Temporarily override panel `display:contents` → flex row (measure-safe),
   * force nowrap/no-shrink on chrome pieces, then sum flat widths.
   */
  const measureNeedsOverflow = () => {
    const prevBarWrap = bar.style.flexWrap;
    const prevPanelDisplay = panel.style.display;
    const prevPanelFlex = panel.style.flexFlow;
    const prevPanelWidth = panel.style.width;
    const prevPanelGap = panel.style.gap;
    const prevPanelShrink = panel.style.flexShrink;

    bar.classList.remove('controls-bar--overflow', 'controls-bar--more-open', 'controls-bar--roomy');
    btn.hidden = true;
    panel.hidden = false;
    bar.style.flexWrap = 'nowrap';
    // display:contents can report wrong widths — measure panel as flex row
    panel.style.display = 'flex';
    panel.style.flexFlow = 'row nowrap';
    panel.style.width = 'max-content';
    panel.style.flexShrink = '0';
    panel.style.gap = getComputedStyle(bar).gap || '0px';

    const pieces = collectPieces();
    const styleBackup = pieces.map((el) => ({
      el,
      wrap: el.style.flexWrap,
      shrink: el.style.flexShrink,
    }));
    for (const el of pieces) {
      el.style.flexWrap = 'nowrap';
      el.style.flexShrink = '0';
    }
    void bar.offsetWidth;

    const gap = parseFloat(getComputedStyle(bar).columnGap || getComputedStyle(bar).gap) || 0;
    // Flat sum of all chrome pieces (as if panel were display:contents in one row)
    let used = sumPieceWidths(pieces, gap);
    // Sanity: if pieces under-reported, fall back to primary + panel box
    if (used <= 0) {
      const primary = [...bar.children].filter((el) => el !== btn && el !== panel);
      let total = 0;
      let counted = 0;
      for (const el of primary) {
        const w = el.getBoundingClientRect().width;
        if (w <= 0) continue;
        total += w + (counted > 0 ? gap : 0);
        counted += 1;
      }
      const panelW = panel.getBoundingClientRect().width;
      if (panelW > 0) total += panelW + (counted > 0 ? gap : 0);
      used = total;
    }
    const avail = bar.clientWidth;

    for (const { el, wrap, shrink } of styleBackup) {
      el.style.flexWrap = wrap;
      el.style.flexShrink = shrink;
    }
    bar.style.flexWrap = prevBarWrap;
    panel.style.display = prevPanelDisplay;
    panel.style.flexFlow = prevPanelFlex;
    panel.style.width = prevPanelWidth;
    panel.style.gap = prevPanelGap;
    panel.style.flexShrink = prevPanelShrink;

    if (overflowOn) return used > avail - TOLERANCE_EXIT_PX;
    return used > avail + TOLERANCE_ENTER_PX;
  };

  const syncOverflow = () => {
    if (syncing) return;
    syncing = true;
    placeKitRail(); // rail ↔ barra: reubica el panel "Más" según el ancho (idempotente)
    const wasOpen = open;
    const needs = measureNeedsOverflow();
    if (needs) {
      open = wasOpen;
      applyOverflow(open);
    } else {
      open = false;
      applyExpanded();
    }
    // Safety: never leave Más visible without overflow class
    if (!bar.classList.contains('controls-bar--overflow')) {
      btn.hidden = true;
    }
    syncing = false;
  };

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (!bar.classList.contains('controls-bar--overflow')) {
      btn.hidden = true;
      return;
    }
    setOpen(!open);
  });

  document.addEventListener('pointerdown', (e) => {
    if (!open) return;
    const t = e.target;
    if (t instanceof Node && (panel.contains(t) || btn.contains(t))) return;
    setOpen(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !open) return;
    setOpen(false);
    btn.focus();
  });

  let raf = 0;
  const scheduleSync = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(syncOverflow);
  };

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(scheduleSync);
    ro.observe(bar);
    // Child chrome can grow/shrink without changing bar box (theme label, redoble rate)
    for (const el of collectPieces()) ro.observe(el);
    ro.observe(panel);
  }
  window.addEventListener('resize', scheduleSync);
  document.documentElement.addEventListener('themechange', scheduleSync);
  if (document.fonts?.ready) {
    document.fonts.ready.then(scheduleSync).catch(() => {});
  }
  // Al volver a la pestaña: el rAF quedó pausado en segundo plano → re-medir todo
  document.addEventListener('visibilitychange', scheduleSync);

  syncOverflow();
}

/* ===================== RAIL PC ≥1180 =====================
   Simetría: configuración a la IZQUIERDA, visualizador a la DERECHA (CSS en
   virtual.css, var --kit-rail-width). El panel "Más" se muda al rail izquierdo
   por DOM (appendChild conserva listeners); <1180px vuelve a la barra. */
const KIT_RAIL_MQ = window.matchMedia('(min-width: 1180px)');

function placeKitRail() {
  const panel = document.getElementById('more-controls-panel');
  const rail = document.getElementById('kit-play-sidebar');
  if (!panel || !rail) return false;
  if (!panel._kitRailHome) panel._kitRailHome = panel.parentElement;
  if (KIT_RAIL_MQ.matches) {
    if (panel.parentElement === rail) return false;
    rail.prepend(panel);
    return true;
  }
  if (panel.parentElement === panel._kitRailHome) return false;
  panel._kitRailHome.appendChild(panel);
  return true;
}

function initKitRail() {
  placeKitRail();
  window.addEventListener('resize', placeKitRail);
}

/** Sin scroll en virtual.html; excepción listas en modales/nav. */
const SCROLL_ALLOW_SELECTOR = '.sampler-list, .nav-menu.active, .help-content, .kit-share-content textarea';

function initPageScrollLock() {
  const allowScroll = (target) => target instanceof Element && target.closest(SCROLL_ALLOW_SELECTOR);
  const allowRateDrag = (target) =>
    target instanceof Element &&
    target.closest('#rate-slider, .battery-rate-container, #volume-slider, .battery-volume-container, .kit-audio-controls');

  document.addEventListener('touchmove', (e) => {
    if (allowScroll(e.target) || allowRateDrag(e.target)) return;
    e.preventDefault();
  }, { passive: false });

  document.addEventListener('wheel', (e) => {
    if (allowScroll(e.target)) return;
    e.preventDefault();
  }, { passive: false });
}

/**
 * Pad layout — exactly 3 tiers (tokens.css / site-config):
 * mobile ≤767 | tablet 768–1023 | desktop ≥1024
 * Pads always square (1:1). Gutters from CSS vars (--pad-gap / --pad-grid-pad).
 */
let padsLayoutFrame = 0;
let padsLayoutTimer = 0;
let padsLayoutSettle = 0;

/** @typedef {'mobile'|'tablet'|'desktop'} PadViewportTier */

/** Size math only — gap/gridPad come from tokens.css via readPadGutterVars(). */
const PAD_LAYOUT_BY_TIER = {
  mobile: {
    sideInset: 12,
    topInset: 4,
    // No low artificial cap — padSquareSize already fits avail box (keeps ~safe margins).
    maxCap: 168,
    minPad: 44,
    volFloor: 64,
    volExtra: 8,
    sizeScale: 1,
    pickLayout: true,
  },
  tablet: {
    sideInset: 40,
    topInset: 8,
    maxCap: 120,
    minPad: 48,
    volFloor: 48,
    volExtra: 12,
    sizeScale: 1,
    pickLayout: true,
  },
  desktop: {
    // Fuller stage: bigger squares, modest margins (not edge-flush)
    sideInset: 32,
    topInset: 8,
    maxCap: 176,
    minPad: 48,
    volFloor: 48,
    volExtra: 10,
    sizeScale: 1,
    pickLayout: true,
  },
};

function getPadViewportTier() {
  const w = window.innerWidth;
  if (w <= NAV_MOBILE_MAX_PX) return 'mobile';
  if (w < BREAKPOINT_DESKTOP_MIN_PX) return 'tablet';
  return 'desktop';
}

/** Sync JS size math with tokens.css --pad-gap / --pad-grid-pad. */
function readPadGutterVars() {
  const cs = getComputedStyle(document.documentElement);
  const gap = parseFloat(cs.getPropertyValue('--pad-gap')) || 8;
  const gridPad = parseFloat(cs.getPropertyValue('--pad-grid-pad')) || 8;
  return { gap, gridPad };
}

function factorPadGridPairs(total) {
  const pairs = [];
  for (let cols = 1; cols <= total; cols++) {
    if (total % cols !== 0) continue;
    pairs.push({ cols, rows: total / cols });
  }
  return pairs;
}

/** Square pad size that fits cols×rows in avail box. */
function padSquareSize(cols, rows, availW, availH, gap, gridPad, maxCap) {
  const sizeW = (availW - (cols - 1) * gap - 2 * gridPad) / cols;
  const sizeH = (availH - (rows - 1) * gap - 2 * gridPad) / rows;
  return Math.min(sizeW, sizeH, maxCap);
}

/**
 * Pick cols×rows for square pads at any viewport size.
 * Llena el hueco real (ancho Y alto). No depende de una altura fija:
 * más alto → más filas, más ancho → más columnas, sin quedar plano si sobra alto.
 */
function pickResponsivePadLayout(total, availW, availH, gap, gridPad, maxCap, minPad, cfg) {
  const candidates = [];
  const maxCols = availH < 180 ? 12 : 8;

  for (const { cols, rows } of factorPadGridPairs(total)) {
    if (cols > maxCols || rows > 8) continue;
    const size = padSquareSize(cols, rows, availW, availH, gap, gridPad, maxCap);
    if (!(size > 0)) continue;

    const widthUsed = cols * size + (cols - 1) * gap + 2 * gridPad;
    const heightUsed = rows * size + (rows - 1) * gap + 2 * gridPad;
    const fillW = widthUsed / Math.max(1, availW);
    const fillH = heightUsed / Math.max(1, availH);
    candidates.push({
      cols,
      rows,
      size,
      fillW,
      fillH,
      // Área usada del hueco. Un 8×2 grande pero con hueco abajo pierde contra un 4×4 que lo llena.
      score: size * Math.min(fillW, 1) * Math.min(fillH, 1),
    });
  }

  if (!candidates.length) return { cols: cfg.cols, rows: cfg.rows };

  // Si la pantalla es tan baja que ningún pad llega al mínimo ideal, conserva
  // el mayor tamaño posible en vez de caer al reparto base y encogerlos más.
  const viable = candidates.filter((candidate) => candidate.size >= minPad);
  const pool = viable.length ? viable : candidates;

  // La forma del hueco manda, en cualquier alto: no una altura fija ni el pad 2px más grande.
  // Entre los que no se achican de más, elige el reparto más parecido al espacio (ancho/alto).
  const box = availW / Math.max(1, availH);
  const maxSize = Math.max(...pool.map((c) => c.size));
  const near = pool.filter((c) => c.size >= maxSize * 0.7);
  const shaped = near.length ? near : pool;
  const shapeDist = (c) => Math.abs(c.cols / c.rows - box);
  shaped.sort((a, b) => {
    const dShape = shapeDist(a) - shapeDist(b);
    if (Math.abs(dShape) > 0.12) return dShape;
    return b.size - a.size;
  });

  let best = shaped[0];
  // Si el ganador deja canaletas a los lados, usa uno más ancho que siga pareciéndose al hueco.
  if (best.fillW < 0.75) {
    const wide = shaped
      .filter((c) => c.fillW >= 0.85 && c.size >= maxSize * 0.7 && shapeDist(c) <= shapeDist(best) + 0.45)
      .sort((a, b) => b.size - a.size)[0];
    if (wide) best = wide;
  }
  // Al final: un 6×2 / 8×2 solo si no cabe algo más cuadrado. Vale en cualquier alto.
  if (best.cols > best.rows * 1.6) {
    const squarer = pool
      .filter((c) => c.cols <= c.rows * 1.5 && c.size >= 56)
      .sort((a, b) => b.size - a.size)[0];
    if (squarer) best = squarer;
  }

  console.assert(best.cols * best.rows === total);
  const preferTall = window.innerHeight > window.innerWidth;
  if (total === 12 && preferTall && availW >= 300) {
    console.assert(best.cols >= 3, 'mobile 12-pad layout should use ≥3 columns');
  }
  return { cols: best.cols, rows: best.rows };
}

function layoutResponsivePads() {
  const view = document.getElementById('pads-view');
  const kitPlay = document.querySelector('.virtual-page .kit-play');
  if (!view || view.classList.contains('hidden') || !kitPlay) return;

  const cfg = gridConfigs[currentGridType] || gridConfigs['3x4'];
  view.style.removeProperty('--pad-cols');
  view.style.removeProperty('--pad-rows');
  view.style.removeProperty('--pad-size');
  view.style.removeProperty('--pad-size-w');
  view.style.removeProperty('--pad-size-h');

  const tier = getPadViewportTier();
  const L = PAD_LAYOUT_BY_TIER[tier];
  const { sideInset, topInset, maxCap, minPad, volFloor, volExtra, sizeScale } = L;
  const { gap, gridPad } = readPadGutterVars();

  const vol = kitPlay.querySelector('.kit-audio-controls') || kitPlay.querySelector('.battery-volume-container');
  // Mide el stage y busca su grid real: .kit-play puede ser display:contents en PC.
  const stageEl = view.closest('.kit-play-stage') || kitPlay;
  let stageH = stageEl.getBoundingClientRect().height;
  let stageHost = stageEl.parentElement;
  while (stageHost && getComputedStyle(stageHost).display === 'contents') {
    stageHost = stageHost.parentElement;
  }
  let hostIsGridTrack = false;
  if (stageHost && getComputedStyle(stageHost).display === 'grid') {
    const rows = (getComputedStyle(stageHost).gridTemplateRows || '')
      .split(' ')
      .map((v) => parseFloat(v))
      .filter(Number.isFinite);
    if (rows.length) { stageH = rows[rows.length - 1]; hostIsGridTrack = true; }
  }
  const playRect = { width: stageEl.getBoundingClientRect().width, height: stageH };
  const volH = Math.max(vol ? vol.offsetHeight : 0, volFloor) + volExtra;
  // Prefer pads-view width (already has CSS gutters); sideInset = fallback only
  const availW = Math.max(60, view.clientWidth > 40 ? view.clientWidth : playRect.width - sideInset);
  const viewH = view.clientHeight;
  const stageBudget = Math.max(0, playRect.height - volH - topInset);
  // PC ≥1180: la caja del stage es un track del grid (no depende del contenido) → presupuesto
  // real; capar contra la altura del contenido actual congelaría el reparto tras la 1.ª carga.
  // <1180: el stage crece con el contenido → capar con la altura actual (sin bucle infinito).
  const availH = hostIsGridTrack
    ? Math.max(60, stageBudget - gridPad * 2)
    : viewH > 80
      ? Math.max(60, Math.min(viewH, stageBudget) - gridPad * 2)
      : Math.max(60, stageBudget - gridPad * 2);
  if (availW < 60 || availH < 60) return;

  if (cfg.cols * cfg.rows !== cfg.total) return;

  let layoutCols = cfg.cols;
  let layoutRows = cfg.rows;
  if (L.pickLayout) {
    ({ cols: layoutCols, rows: layoutRows } = pickResponsivePadLayout(cfg.total, availW, availH, gap, gridPad, maxCap, minPad, cfg));
  } else {
    const fixedSize = padSquareSize(layoutCols, layoutRows, availW, availH, gap, gridPad, maxCap);
    // Preserve the configured grid structure; only re-flow when pads get unusably tiny
    if (fixedSize < 40) {
      ({ cols: layoutCols, rows: layoutRows } = pickResponsivePadLayout(cfg.total, availW, availH, gap, gridPad, maxCap, minPad, cfg));
    }
  }
  if (layoutCols * layoutRows !== cfg.total) return;

  const size = padSquareSize(layoutCols, layoutRows, availW, availH, gap, gridPad, maxCap);
  if (!(size > 0)) return;

  // ponytail: square only — known ceiling if non-1:1 returns; never reintroduce -w/-h
  console.assert(Number.isFinite(size) && size > 0);
  view.style.setProperty('--pad-cols', String(layoutCols));
  view.style.setProperty('--pad-rows', String(layoutRows));
  view.style.setProperty('--pad-size', `${Math.floor(size * sizeScale)}px`);
}

function scheduleResponsivePadsLayout() {
  cancelAnimationFrame(padsLayoutFrame);
  clearTimeout(padsLayoutTimer);
  clearTimeout(padsLayoutSettle);
  padsLayoutFrame = requestAnimationFrame(() => {
    padsLayoutFrame = requestAnimationFrame(layoutResponsivePads);
  });
  // rAF se pausa en pestañas de fondo; los timers garantizan layout al volver a primer plano.
  // El de asentamiento re-mide cuando el grid del stage termina de recolocar sus tracks.
  padsLayoutTimer = setTimeout(layoutResponsivePads, 300);
  padsLayoutSettle = setTimeout(layoutResponsivePads, 700);
}

function initResponsivePadsLayout() {
  scheduleResponsivePadsLayout();
  const kitPlay = document.querySelector('.virtual-page .kit-play');
  if (kitPlay && typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => scheduleResponsivePadsLayout());
    ro.observe(kitPlay);
  }
  window.addEventListener('resize', scheduleResponsivePadsLayout);
  // La barra del navegador (o la de depuración) cambia el alto visible sin un resize clásico.
  window.visualViewport?.addEventListener('resize', scheduleResponsivePadsLayout);
  // rAF pausado en pestañas ocultas: al volver, recalcular el layout de pads
  document.addEventListener('visibilitychange', scheduleResponsivePadsLayout);
}

function initNoteRepeatToggle() {
  const btn = document.getElementById('note-repeat-btn');
  const label = document.getElementById('note-repeat-btn-label');
  const rateSlider = document.getElementById('note-repeat-rate');
  const rateLabel = document.getElementById('note-repeat-rate-label');
  if (!btn) return undefined;

  const syncRateUi = () => {
    const ms = noteRepeatIntervalMs();
    if (rateSlider) {
      rateSlider.value = String(noteRepeatMsToSlider(ms));
      rateSlider.setAttribute('aria-valuetext', noteRepeatRateLabel(ms));
    }
    if (rateLabel) rateLabel.textContent = noteRepeatRateLabel(ms);
  };

  const apply = (on) => {
    setNoteRepeatEnabled(on);
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (label) label.textContent = on ? 'Activo' : 'Apagado';
    document.querySelector('.note-repeat-rate')?.classList.toggle('note-repeat-rate--on', on);
    btn.title = on
      ? 'Redoble activo (Note Repeat): mantén tecla o pad para repetir el sonido. Pulsa otra vez para volver a one-shot.'
      : 'Activa el redoble: al sostener tecla o pad, el sonido repite en ráfaga — como Note Repeat en el MPC. Apagado = un golpe por pulsación.';
  };

  if (rateSlider) {
    rateSlider.addEventListener('input', () => {
      const ms = noteRepeatSliderToMs(rateSlider.value);
      setNoteRepeatIntervalMs(ms);
      syncRateUi();
    });
  }

  syncRateUi();
  apply(isNoteRepeatEnabled());
  btn.addEventListener('click', () => apply(!isNoteRepeatEnabled()));
  return apply;
}

function readPadsSoundsFromStorage(gridType) {
  try {
    const raw = localStorage.getItem(`pianoChampeteroPads_${gridType}`);
    if (raw === null) return null;
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : null;
  } catch {
    return null;
  }
}

function emptyPadsByGrid() {
  const out = {};
  for (const gt of PAD_GRID_SIZE_ORDER) {
    out[gt] = Array(gridConfigs[gt].total).fill('');
  }
  return out;
}

function emptyPadKeysByGrid() {
  const out = {};
  for (const gt of PAD_GRID_SIZE_ORDER) out[gt] = {};
  return out;
}

function defaultPadKeysCanonical(gridType) {
  const total = gridConfigs[gridType]?.total || 0;
  const map = buildPadKeyIndexMap(total);
  normalizePlayablePadKeyMap(map, total);
  const canon = Object.create(null);
  for (let p = 0; p < total; p++) {
    const c = findCanonicalCodeForPad(map, p);
    if (c) canon[c] = p;
  }
  return canon;
}

/** Kit 1 factory keys — same for default kit and «Aleatorio» (only sounds differ). */
function factoryDefaultKeysPayload() {
  return {
    keyMap: normalizeKeyMap(keyToTomIdDefaults),
    padKeys: Object.fromEntries(
      PAD_GRID_SIZE_ORDER.map((gt) => [gt, defaultPadKeysCanonical(gt)]),
    ),
  };
}

function capturePadKeysForGrid(gridType) {
  const total = gridConfigs[gridType]?.total || 0;
  if (gridType === currentGridType) {
    const canon = Object.create(null);
    for (let p = 0; p < total; p++) {
      const c = findCanonicalCodeForPad(keyToPadIndex, p);
      if (c) canon[c] = p;
    }
    return canon;
  }
  const saved = loadPadKeysSavedObject(gridType);
  if (saved !== null) return { ...saved };
  return defaultPadKeysCanonical(gridType);
}

function capturePadsForGrid(gridType) {
  if (gridType === currentGridType) {
    return padsViewState.map((s) => (s ? s.replace(/\\/g, '/') : ''));
  }
  const stored = readPadsSoundsFromStorage(gridType);
  if (stored) return stored.map((s) => (s ? String(s).replace(/\\/g, '/') : ''));
  return loadPadsViewSounds(gridType).map((s) => (s ? s.replace(/\\/g, '/') : ''));
}

function restoreDefaultPadsAndKeys() {
  const { padKeys } = factoryDefaultKeysPayload();
  for (const gt of PAD_GRID_SIZE_ORDER) {
    savePadsViewSounds(gt, getDefaultPadsSounds(gridConfigs[gt].total));
  }
  applyKitPadsAndKeys({ padKeys });
}

function applyKitPadsAndKeys(preset) {
  if (preset.gridType && gridConfigs[preset.gridType]) {
    currentGridType = preset.gridType;
    localStorage.setItem('pianoChampeteroGridType', currentGridType);
  }

  if (preset.pads) {
    for (const gt of PAD_GRID_SIZE_ORDER) {
      if (!Object.prototype.hasOwnProperty.call(preset.pads, gt)) continue;
      const total = gridConfigs[gt].total;
      const sounds = preset.pads[gt].slice(0, total);
      while (sounds.length < total) sounds.push('');
      savePadsViewSounds(gt, sounds);
    }
  }

  if (preset.padKeys) {
    for (const gt of PAD_GRID_SIZE_ORDER) {
      if (!Object.prototype.hasOwnProperty.call(preset.padKeys, gt)) continue;
      try {
        localStorage.setItem(padKeysStorageKey(gt), JSON.stringify(preset.padKeys[gt] || {}));
      } catch { /* ignore */ }
    }
  }

  padsViewState = loadPadsViewSounds(currentGridType);
  rebuildPadKeyIndexMap();
  Object.keys(padsViewBuffers).forEach((k) => delete padsViewBuffers[k]);
}

function captureBatteryState() {
  const pads = {};
  const padKeys = {};
  for (const gt of PAD_GRID_SIZE_ORDER) {
    pads[gt] = capturePadsForGrid(gt);
    padKeys[gt] = capturePadKeysForGrid(gt);
  }

  const samplers = {};
  Object.keys(tomAudioMap).forEach((k) => {
    samplers[k] = tomAudioMap[k] ? tomAudioMap[k].replace(/\\/g, '/') : '';
  });
  return {
    samplers,
    keyMap: { ...keyToTomId },
    volume: currentVolume,
    gridType: currentGridType,
    pads,
    padKeys,
  };
}

function syncActiveKitIfAny() {
  syncActiveKit(captureBatteryState);
}

function getBatteryTemplate(kind) {
  const tomIds = Object.keys(tomSamplersDefaults);
  const factoryKeys = factoryDefaultKeysPayload();
  if (kind === 'empty') {
    return {
      blank: true,
      samplers: Object.fromEntries(tomIds.map((k) => [k, ''])),
      keyMap: {},
      volume: DEFAULT_VOLUME,
      gridType: currentGridType,
      pads: emptyPadsByGrid(),
      padKeys: emptyPadKeysByGrid(),
    };
  }
  if (kind === 'random') {
    const pool = [...samplerList];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const samplers = {};
    tomIds.forEach((id, i) => {
      samplers[id] = pool[i % pool.length] || '';
    });
    const pads = {};
    let poolIdx = 0;
    for (const gt of PAD_GRID_SIZE_ORDER) {
      const total = gridConfigs[gt].total;
      pads[gt] = Array.from({ length: total }, () => {
        const file = pool[poolIdx % pool.length] || '';
        poolIdx += 1;
        return file;
      });
    }
    return {
      samplers,
      ...factoryKeys,
      volume: DEFAULT_VOLUME,
      gridType: currentGridType,
      pads,
    };
  }
  return {
    samplers: { ...tomSamplersDefaults },
    ...factoryKeys,
    volume: DEFAULT_VOLUME,
    gridType: currentGridType,
    pads: Object.fromEntries(PAD_GRID_SIZE_ORDER.map((gt) => {
      const total = gridConfigs[gt].total;
      return [gt, getDefaultPadsSounds(total, tomSamplersDefaults)];
    })),
  };
}

function kitNeedsFactoryRestore(kit) {
  if (!isDefaultKit(kit)) return false;
  if (kit.blank) return true;
  const tomIds = Object.keys(tomSamplersDefaults);
  if (tomIds.every((id) => !kit.samplers?.[id])) return true;
  if (!kit.keyMap || Object.keys(kit.keyMap).length === 0) return true;
  return false;
}

function normalizeKitForApply(kit) {
  if (!kitNeedsFactoryRestore(kit)) return kit;
  const factory = getBatteryTemplate();
  const { blank, ...rest } = kit;
  return { ...rest, ...factory };
}

async function applyStoredActiveKit() {
  const id = getActiveKitId();
  if (!id) return;
  const raw = getBatteryKit(id);
  if (!raw) return;
  const kit = normalizeKitForApply(raw);
  if (kitNeedsFactoryRestore(raw)) {
    const { blank, ...toSave } = kit;
    updateBatteryKit(id, toSave);
  }
  await applyBatteryPreset(kit);
}

async function applyBatteryPreset(preset) {
  applyingBlankPreset = preset.blank === true;
  try {
    if (preset.samplers) {
      Object.keys(tomAudioMap).forEach((k) => {
        tomAudioMap[k] = Object.prototype.hasOwnProperty.call(preset.samplers, k)
          ? (preset.samplers[k] || '')
          : '';
      });
      saveSamplers();
    }
    if (preset.blank || preset.keyMap) {
      keyToTomId = normalizeKeyMap(preset.keyMap || {});
      saveKeyMapping(keyToTomId);
    } else {
      keyToTomId = normalizeKeyMap(keyToTomIdDefaults);
      saveKeyMapping(keyToTomId);
    }
    if (typeof preset.volume === 'number' && Number.isFinite(preset.volume)) {
      currentVolume = Math.min(1, Math.max(0, preset.volume));
      setMasterVolume(currentVolume);
      saveStoredVolume(currentVolume);
      const sliderVolumen = document.getElementById('volume-slider');
      const labelPorcentaje = document.getElementById('volume-percent');
      if (sliderVolumen) sliderVolumen.value = String(currentVolume);
      if (labelPorcentaje) labelPorcentaje.textContent = `${Math.round(currentVolume * 100)}%`;
    }
    if (preset.pads || preset.padKeys || preset.gridType) {
      applyKitPadsAndKeys(preset);
    } else if (!preset.blank) {
      restoreDefaultPadsAndKeys();
    }
    await preloadAllSamplers();
    actualizarEtiquetasTeclas(keyToTomId);
    actualizarNombresPads();
    if (currentViewMode === 'pads') {
      generateGridOptions();
      generatePadsView();
    }
  } finally {
    applyingBlankPreset = false;
  }
}

async function applyImportedKit(snapshot) {
  // Save current kit first — import must not overwrite it
  syncActiveKitIfAny();

  if (listBatteryKits().length >= 12) {
    throw new Error('Máximo 12 kits. Borrá uno para importar otro.');
  }

  const kitName = String(snapshot.n || '').trim().slice(0, 32) || 'Kit importado';

  persistKitSnapshot(snapshot);

  if (snapshot.s && typeof snapshot.s === 'object') {
    Object.keys(tomAudioMap).forEach((tomId) => {
      tomAudioMap[tomId] = snapshot.s[tomId] ?? tomSamplersDefaults[tomId];
    });
    saveSamplers();
  }

  const savedKeys = loadKeyMapping();
  keyToTomId = savedKeys ? normalizeKeyMap(savedKeys) : normalizeKeyMap(keyToTomIdDefaults);

  currentGridType = localStorage.getItem('pianoChampeteroGridType') || '3x4';
  if (!gridConfigs[currentGridType]) currentGridType = '3x4';

  padsViewState = loadPadsViewSounds(currentGridType);
  rebuildPadKeyIndexMap();

  currentVolume = readStoredVolume();
  setMasterVolume(currentVolume);

  await preloadAllSamplers();
  actualizarEtiquetasTeclas(keyToTomId);
  actualizarNombresPads();

  switchView('pads');

  const noteRepeatBtn = document.getElementById('note-repeat-btn');
  const noteRepeatLabel = document.getElementById('note-repeat-btn-label');
  const nrOn = isNoteRepeatEnabled();
  if (noteRepeatBtn) {
    noteRepeatBtn.classList.toggle('active', nrOn);
    noteRepeatBtn.setAttribute('aria-pressed', nrOn ? 'true' : 'false');
  }
  if (noteRepeatLabel) noteRepeatLabel.textContent = nrOn ? 'Activo' : 'Apagado';

  // New kit entry with shared name; previous active kit stays in the picker
  createBatteryKit({
    name: kitName,
    ...captureBatteryState(),
  });
}

function initKitConfigShare(noteRepeatApply) {
  const nameInput = document.getElementById('kit-share-name');
  const exportField = document.getElementById('kit-share-payload');
  const importField = document.getElementById('kit-import-payload');
  const statusEl = document.getElementById('kit-import-status');
  const copyBtn = document.getElementById('kit-share-copy-btn');
  const whatsappBtn = document.getElementById('kit-share-whatsapp-btn');
  const importBtn = document.getElementById('kit-import-btn');
  const resultTitle = document.getElementById('kit-import-result-title');
  const resultMsg = document.getElementById('kit-import-result-msg');

  if (!exportField || !importField) {
    return { consumeUrlKit: async () => false };
  }

  const setStatus = (text, isError = false) => {
    if (!statusEl) return;
    statusEl.hidden = !text;
    statusEl.textContent = text;
    statusEl.classList.toggle('kit-import-status--error', isError);
  };

  const resultModal = initModal('modal-kit-import-result', {
    closeBtnId: 'kit-import-result-ok-btn',
    focusOnOpen: true,
  });

  const showImportResult = (ok, title, msg) => {
    if (resultTitle) resultTitle.textContent = title;
    if (resultMsg) {
      resultMsg.textContent = msg;
      resultMsg.classList.toggle('kit-import-status--error', !ok);
    }
    resultModal?.open();
  };

  const refreshExportPayload = async () => {
    // compact + deflate: one grid — WhatsApp truncates fat ?kit= links
    const snapshot = collectKitSnapshot(nameInput?.value || '', {
      compact: true,
      gridType: currentGridType,
    });
    const code = await encodeKitSnapshot(snapshot);
    exportField.value = code;
    exportField.dataset.shareUrl = buildKitShareUrl(code);
  };

  if (nameInput) nameInput.addEventListener('input', () => { void refreshExportPayload(); });

  initModal('modal-kit-share', {
    openBtnId: 'share-kit-btn',
    closeBtnId: 'kit-share-close-btn',
    focusOnOpen: false,
    onOpen: () => {
      setStatus('');
      // Always use active kit name so shared codes carry the right label
      if (nameInput) {
        const active = getActiveKitId() ? getBatteryKit(getActiveKitId()) : null;
        nameInput.value = active?.name || '';
      }
      void refreshExportPayload();
    },
  });

  copyBtn?.addEventListener('click', async () => {
    await refreshExportPayload();
    const text = exportField.value;
    if (!text) {
      setStatus('No hay código para copiar.', true);
      return;
    }
    const ok = await copyTextToClipboard(text, exportField);
    if (ok) {
      setStatus('Código copiado.');
      return;
    }
    try {
      exportField.focus({ preventScroll: true });
      exportField.select();
    } catch { /* ignore */ }
    setStatus('No se pudo copiar solo. El código quedó seleccionado — pulsá Ctrl+C (o ⌘+C).', true);
  });

  whatsappBtn?.addEventListener('click', async () => {
    await refreshExportPayload();
    const snapshot = collectKitSnapshot(nameInput?.value || '', {
      compact: true,
      gridType: currentGridType,
    });
    const code = exportField.value;
    if (!code) {
      setStatus('No hay enlace para compartir.', true);
      return;
    }
    const msg = buildShareMessage(snapshot, code);
    window.open(buildWhatsAppSendUrl(msg), '_blank', 'noopener,noreferrer');
  });

  const runImport = async (raw) => {
    const snapshot = await decodeKitToken(raw);
    await applyImportedKit(snapshot);
    if (noteRepeatApply) noteRepeatApply(isNoteRepeatEnabled());
    refreshBatteryPresets?.();
    const label = snapshot.n ? `"${String(snapshot.n).trim()}"` : '"Kit importado"';
    return label;
  };

  importBtn?.addEventListener('click', async () => {
    setStatus('');
    try {
      const label = await runImport(importField.value);
      setStatus(`${label} creado. Tu kit anterior sigue en la lista.`);
      importField.value = '';
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'No se pudo importar.', true);
    }
  });

  const pendingUrlKit = kitTokenFromPageUrl();
  if (pendingUrlKit) {
    try {
      const clean = new URL(location.href);
      clean.searchParams.delete('kit');
      if (clean.hash) {
        const hp = new URLSearchParams(clean.hash.replace(/^#/, ''));
        if (hp.has('kit')) {
          hp.delete('kit');
          clean.hash = hp.toString() ? `#${hp.toString()}` : '';
        }
      }
      history.replaceState({}, '', `${clean.pathname}${clean.search}${clean.hash}`);
    } catch {
      history.replaceState({}, '', location.pathname);
    }
  }

  return {
    /** @returns {Promise<boolean>} true if a URL kit was handled */
    async consumeUrlKit() {
      if (!pendingUrlKit) return false;
      try {
        const label = await runImport(pendingUrlKit);
        showImportResult(
          true,
          'Kit importado correctamente',
          `${label} creado. Tu kit anterior sigue en la lista.`,
        );
        return true;
      } catch (err) {
        showImportResult(
          false,
          'No se pudo importar',
          (err instanceof Error ? err.message : 'No se pudo leer el enlace.')
            + ' Pedí el código BC1 y pegalo en Imp/Exp → Importar.',
        );
        return false;
      }
    },
  };
}

document.addEventListener('DOMContentLoaded', async () => {
  const isMainPage = document.getElementById('pads-grid') !== null;
  setLoaderProgress(15);
  await initSiteChrome();
  setLoaderProgress(55);
  const navVirtual = document.getElementById('nav-virtual');
  if (navVirtual) navVirtual.classList.add('active');
  setYearFooter();
  const communityLink = document.getElementById('community-whatsapp-btn');
  if (communityLink && WHATSAPP_COMMUNITY_URL) {
    communityLink.href = WHATSAPP_COMMUNITY_URL;
    communityLink.hidden = false;
  }
  resumeOnUserGesture();

  if (!isMainPage) {
    releasePageLoader();
    return;
  }

  setLoaderProgress(70);

  initAudioVisualizer({ analyser });
  initAudioWarmup();
  initPageScrollLock();
  initResponsivePadsLayout();
  const applyNoteRepeat = initNoteRepeatToggle();
  const kitShare = initKitConfigShare(applyNoteRepeat);
  const batteryPresets = initBatteryPresets({
    captureState: captureBatteryState,
    applyPreset: applyBatteryPreset,
    getTemplate: getBatteryTemplate,
    getFactoryKeys: factoryDefaultKeysPayload,
    enterEditMode: () => {
      if (!modoEdicion) document.getElementById('edit-btn')?.click();
    },
  });
  batteryPresetsCtl = batteryPresets;
  refreshBatteryPresets = batteryPresets?.refresh ?? (() => {});
  await applyStoredActiveKit();
  // Link ?kit= → import automático (después del kit guardado, para que gane el enlace)
  await kitShare?.consumeUrlKit?.();

  /** @type {'audio' | 'loop' | null} */
  let sidebarMode = null;
  const sidebarEl = document.getElementById('kit-play-sidebar');
  let refreshAudioSidebar = () => {};
  let refreshLoopSidebar = () => {};
  const setSidebarMode = (mode) => {
    sidebarMode = mode;
    if (sidebarEl) {
      if (mode) sidebarEl.dataset.sidebarMode = mode;
      else delete sidebarEl.dataset.sidebarMode;
    }
    refreshAudioSidebar();
    refreshLoopSidebar();
  };
  const getSidebarMode = () => sidebarMode;
  const sidebarOpts = {
    getSidebarMode,
    registerRefresh: (fn) => { refreshAudioSidebar = fn; },
  };
  const loopSidebarOpts = {
    getSidebarMode,
    registerRefresh: (fn) => { refreshLoopSidebar = fn; },
  };

  const sessionRecorder = initSessionRecorder({
    audioCtx,
    getMasterGain,
    recordBtn: document.getElementById('session-record-btn'),
    recordLabel: document.getElementById('session-record-label'),
    panel: document.getElementById('session-recordings-panel'),
    sidebarEl,
    listEl: document.getElementById('session-recordings-list'),
    statusEl: document.getElementById('session-record-status'),
    onBeforeRecord: stopPatternLoop,
    onActivate: () => setSidebarMode('audio'),
    ...sidebarOpts,
  });

  initPatternLoops({
    recordBtn: document.getElementById('pattern-loop-btn'),
    recordLabel: document.getElementById('pattern-loop-label'),
    panel: document.getElementById('pattern-loops-panel'),
    listEl: document.getElementById('pattern-loops-list'),
    statusEl: document.getElementById('pattern-loop-status'),
    onBeforeCapture: () => sessionRecorder?.stopIfRecording?.(),
    onActivate: () => setSidebarMode('loop'),
    ...loopSidebarOpts,
    getContext: () => ({
      view: 'pads',
      gridType: currentGridType,
    }),
    ensureContext: async (pattern) => {
      switchView('pads');
      if (pattern.gridType && pattern.gridType !== currentGridType) changeGrid(pattern.gridType);
    },
    playHit: (hit) => {
      if (hit.kind === 'tom') activateTomSampler(hit.id, { flash: true });
      else activatePadSound(hit.id, { flash: true });
    },
  });

  const hasAudio = listSessionRecordings().length > 0;
  const hasLoops = listPatternLoops().length > 0;
  if (hasLoops && !hasAudio) setSidebarMode('loop');
  else if (hasAudio && !hasLoops) setSidebarMode('audio');
  else if (hasLoops && hasAudio) setSidebarMode('loop');

  // Preload agresivo de samplers (applyStoredActiveKit ya aplicó kit activo + teclas)
  await preloadAllSamplers();
  actualizarEtiquetasTeclas(keyToTomId);
  actualizarNombresPads();

  const sliderVolumen = document.getElementById('volume-slider');
  const labelPorcentaje = document.getElementById('volume-percent');
  if (sliderVolumen) {
    const actualizarLabel = v => labelPorcentaje && (labelPorcentaje.textContent = Math.round(v * 100) + '%');
    sliderVolumen.value = String(currentVolume);
    if (labelPorcentaje) actualizarLabel(currentVolume);
    sliderVolumen.addEventListener('input', e => {
      currentVolume = +e.target.value;
      setMasterVolume(currentVolume);
      saveStoredVolume(currentVolume);
      if (labelPorcentaje) actualizarLabel(currentVolume);
      syncActiveKitIfAny();
    });
    sliderVolumen.addEventListener('wheel', e => {
      e.preventDefault();
      const step = parseFloat(sliderVolumen.step) || 0.01;
      let nuevoValor = parseFloat(sliderVolumen.value) + (e.deltaY < 0 ? step : -step);
      nuevoValor = Math.max(parseFloat(sliderVolumen.min), Math.min(parseFloat(sliderVolumen.max), nuevoValor));
      sliderVolumen.value = nuevoValor;
      sliderVolumen.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  const sliderRate = document.getElementById('rate-slider');
  const labelRate = document.getElementById('rate-percent');
  const rateFixedCheck = document.getElementById('rate-fixed');
  const rateSurface = sliderRate?.closest('.battery-rate-container') || sliderRate;
  if (sliderRate && rateSurface) {
    // Mobile-first: hold + drag sideways on the whole control until finger up.
    let ratePointerId = null;

    const syncRateUi = (rate) => {
      sliderRate.value = String(sliderFromPlaybackRate(rate));
      if (labelRate) labelRate.textContent = formatPlaybackRate(rate);
    };
    const snapRateToCenter = () => {
      setPlaybackRate(DEFAULT_PLAYBACK_RATE, { persist: true });
      syncRateUi(DEFAULT_PLAYBACK_RATE);
    };
    const rateFromClientX = (clientX) => {
      const rect = sliderRate.getBoundingClientRect();
      if (rect.width <= 0) return 50;
      const t = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return Math.round(t * 100);
    };
    const applyRateSliderValue = (sliderVal) => {
      setPlaybackRate(playbackRateFromSlider(sliderVal), { persist: playbackRateFixed });
      sliderRate.value = String(sliderVal);
      if (labelRate) labelRate.textContent = formatPlaybackRate(currentPlaybackRate);
    };

    if (rateFixedCheck) rateFixedCheck.checked = playbackRateFixed;
    if (playbackRateFixed) {
      syncRateUi(currentPlaybackRate);
    } else {
      currentPlaybackRate = DEFAULT_PLAYBACK_RATE;
      syncRateUi(DEFAULT_PLAYBACK_RATE);
      saveStoredPlaybackRate(DEFAULT_PLAYBACK_RATE);
    }

    rateSurface.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest('.rate-fixed-label')) return;
      e.preventDefault();
      ratePointerId = e.pointerId;
      try { rateSurface.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      applyRateSliderValue(rateFromClientX(e.clientX));
    });
    rateSurface.addEventListener('pointermove', (e) => {
      if (ratePointerId !== e.pointerId) return;
      e.preventDefault();
      applyRateSliderValue(rateFromClientX(e.clientX));
    });
    const endRateDrag = (e) => {
      if (ratePointerId == null) return;
      if (e.pointerId != null && e.pointerId !== ratePointerId) return;
      ratePointerId = null;
      try { rateSurface.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (!playbackRateFixed) snapRateToCenter();
    };
    rateSurface.addEventListener('pointerup', endRateDrag);
    rateSurface.addEventListener('pointercancel', endRateDrag);
    window.addEventListener('blur', () => {
      if (ratePointerId == null) return;
      ratePointerId = null;
      if (!playbackRateFixed) snapRateToCenter();
    });

    // Keyboard / a11y when not finger-dragging.
    sliderRate.addEventListener('input', (e) => {
      if (ratePointerId != null) return;
      applyRateSliderValue(Number(e.target.value));
    });

    rateFixedCheck?.addEventListener('change', () => {
      playbackRateFixed = !!rateFixedCheck.checked;
      saveStoredRateFixed(playbackRateFixed);
      if (playbackRateFixed) {
        saveStoredPlaybackRate(currentPlaybackRate);
      } else {
        snapRateToCenter();
      }
    });
  }

  const editBtn = document.getElementById('edit-btn');
  const modal = document.getElementById('modal-edit');
  const samplerListEl = document.getElementById('sampler-list');
  const samplerBrowserRoot = document.getElementById('sampler-browser');
  const tabSampler = document.getElementById('tab-sampler');
  const tabKey = document.getElementById('tab-key');
  const keyInput = document.getElementById('new-key-input');
  const saveBtn = document.getElementById('save-edit-btn');
  const cancelBtn = document.getElementById('cancel-edit-btn');
  const tabs = modal ? modal.querySelectorAll('.modal-tab') : [];

  const previewDeps = {
    getVolume: () => currentVolume,
    getPlaybackRate: () => currentPlaybackRate,
    loadBuffer: loadSamplerBuffer,
    connectHit: connectHitToOutput,
    pulseViz: pulseAudioVisualizer,
    onError: (path, err) => {
      setDuplicateNote(`No se pudo reproducir «${path}». ${err?.message || 'Audio no válido.'}`);
    },
  };

  function previewSamplerFile(relativePath) {
    void previewSamplerPath(audioCtx, relativePath, previewDeps);
  }

  function handleSamplerPicked(path) {
    if (padSeleccionado !== null && padSeleccionado !== undefined) padSamplerSeleccionado = path;
    else samplerSeleccionado = path;
    void refreshDuplicateNote(path);
  }

  function fillSamplerTab(currentPath, onPick) {
    if (!samplerBrowserRoot) return;
    mountSamplerBrowser(samplerBrowserRoot, {
      currentPath,
      legacyList: samplerList,
      onSelect: (path) => {
        onPick(path);
        handleSamplerPicked(path);
      },
      onPreview: previewSamplerFile,
      // Marca sonidos que ya están puestos en otro pad/tom.
      getUsage: (path) => (
        padSeleccionado !== null && padSeleccionado !== undefined
          ? padUsageLabels(path, padSeleccionado)
          : tomUsageLabels(path, tomSeleccionado?.id)
      ),
    });
  }

  function switchTab(tab) {
    activeTab = tab;
    tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    if (tabSampler) tabSampler.style.display = tab === 'sampler' ? '' : 'none';
    if (tabKey) tabKey.style.display = tab === 'key' ? '' : 'none';
    if (tab === 'key' && keyInput) {
      if (padSeleccionado !== null && padSeleccionado !== undefined) {
        const total = gridConfigs[currentGridType]?.total || 0;
        keyInput.value = padKeyDisplayLabel(padSeleccionado, total);
      } else if (tomSeleccionado) {
        const tomId = tomSeleccionado.id;
        const codes = Object.keys(keyToTomId)
          .filter(k => keyToTomId[k] === tomId)
          .map(k => {
            if (/^Key[A-Z]$/.test(k) || /^Digit[0-9]$/.test(k) || /^Numpad[0-9]$/.test(k)) return k;
            if (/^[a-z]$/.test(k)) return 'Key' + k.toUpperCase();
            if (/^[0-9]$/.test(k)) return 'Digit' + k;
            return null;
          })
          .filter(Boolean)
          .sort();
        keyInput.value = codes.length ? prettyLabelFromId(codes[0]) : '';
      } else {
        keyInput.value = '';
      }
      keyInput.focus();
    }
  }

  tabs.forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  function abrirModal(boton) {
    tomSeleccionado = boton;
    padSeleccionado = null;
    lastCapturedCode = null;
    switchTab('sampler');
    samplerSeleccionado = tomAudioMap[boton.id] || null;
    padSamplerSeleccionado = null;
    fillSamplerTab(samplerSeleccionado || '', (path) => { samplerSeleccionado = path; });
    void refreshDuplicateNote('');
    if (keyInput) keyInput.value = '';

    if (editModal) editModal.open();
    else if (modal) modal.style.display = 'flex';
  }

  function cerrarModal() {
    stopSamplerPreview();
    tomSeleccionado = null;
    samplerSeleccionado = null;
    if (editModal) editModal.close();
    else if (modal) modal.style.display = 'none';
  }

  /** @type {ReturnType<typeof initModal> | null} */
  let editModal = null;

  if (editBtn) editBtn.addEventListener('click', () => {
    const wasEditing = modoEdicion;
    modoEdicion = !modoEdicion;
    if (wasEditing) {
      persistPadKeysForCurrentGrid();
      batteryPresetsCtl?.onEditExit?.();
    } else batteryPresetsCtl?.onEditEnter?.();
    editBtn.innerHTML = modoEdicion
      ? '<i class="fa-solid fa-check" aria-hidden="true"></i> Listo'
      : '<i class="fa-solid fa-pencil" aria-hidden="true"></i> Editar';
    editBtn.classList.toggle('edit-mode-active', modoEdicion);
    editBtn.setAttribute('aria-pressed', modoEdicion ? 'true' : 'false');
    editBtn.title = modoEdicion
      ? 'Salir del modo edición y volver a tocar la batería'
      : 'Cambiar sonidos y teclas de los pads';
    document.body.classList.toggle('edit-mode', modoEdicion);
    const editHint = document.getElementById('edit-mode-hint');
    if (editHint) editHint.hidden = !modoEdicion;
    if (modoEdicion) {
      actualizarNombresPads();
      keysHeldForRepeat.clear();
      stopAllNoteRepeat();
      stopPatternLoop();
      if (isPatternCapturing()) stopPatternCapture();
    }
    if (!modoEdicion) cerrarModal();
    refreshBatteryPresets();
    scheduleResponsivePadsLayout();
  });

  // Pads-only — no battery/pads view toggle
  const gridOptionsRoot = document.getElementById('grid-options');
  if (gridOptionsRoot) {
    gridOptionsRoot.addEventListener('click', e => {
      const btn = e.target.closest('.grid-opt');
      if (!btn || !btn.dataset.grid) return;
      changeGrid(btn.dataset.grid);
    });
  }

  // Pad edit modal for pads view (wired to module-level generatePadsView via openPadEditModalRef)
  function openPadEditModal(padIndex) {
    tomSeleccionado = null;
    padSeleccionado = padIndex;
    padSamplerSeleccionado = padsViewState[padIndex] || null;
    samplerSeleccionado = null;
    lastCapturedCode = null;
    switchTab('sampler');
    fillSamplerTab(padSamplerSeleccionado || '', (path) => { padSamplerSeleccionado = path; });
    if (editModal) editModal.open();
    else if (modal) modal.style.display = 'flex';
  }
  openPadEditModalRef = openPadEditModal;

  switchView('pads');
  setLoaderProgress(90);
  // Pads ya pintados: soltar la barra (espera a load + red de seguridad).
  releasePageLoader();

  // Navegación con flechas en la lista de samplers
  if (modal) {
    modal.addEventListener('keydown', e => {
      if (activeTab === 'sampler' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const items = samplerListEl ? Array.from(samplerListEl.querySelectorAll('.sampler-item')) : [];
        if (items.length === 0) return;
        const currentIndex = items.findIndex(item => item.classList.contains('selected'));
        let newIndex;
        if (e.key === 'ArrowDown') {
          newIndex = currentIndex < items.length - 1 ? currentIndex + 1 : 0;
        } else {
          newIndex = currentIndex > 0 ? currentIndex - 1 : items.length - 1;
        }
        items[newIndex].click();
        items[newIndex].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
  }

  if (keyInput) keyInput.addEventListener('keydown', ev => {
    ev.stopPropagation();
    lastCapturedCode = ev.code || null;
    if (ev.key === 'Escape') { cerrarModal(); return; }
    if (ev.key === 'Enter') { if (saveBtn) saveBtn.click(); return; }
    ev.preventDefault();
    const label = prettyLabelFromId(ev.code);
    keyInput.value = label;
  });

  Object.keys(tomAudioMap).forEach(tomId => {
    const boton = document.getElementById(tomId);
    if (boton) {
      boton.addEventListener('touchstart', e => {
        if (modoEdicion) {
          e.preventDefault();
          e.stopPropagation();
          abrirModal(boton);
          return;
        }
        activateTomSampler(tomId);
        beginTomNoteRepeat(tomId);
        const target = { kind: 'tom', id: tomId };
        for (let t = 0; t < e.changedTouches.length; t++) {
          touchGlideMap.set(e.changedTouches[t].identifier, target);
        }
        e.preventDefault();
      }, { passive: false });

      boton.addEventListener('pointerdown', e => {
        if (e.pointerType === 'touch') return;
        if (e.button !== 0) return;
        if (modoEdicion) {
          e.preventDefault();
          e.stopPropagation();
          abrirModal(boton);
          return;
        }
        e.preventDefault();
        const target = { kind: 'tom', id: tomId };
        activateTomSampler(tomId);
        beginTomNoteRepeat(tomId);
        beginPlayGlide(e, target);
      });
    }
  });

  function isEditableKeyboardTarget(target) {
    if (!(target instanceof Element)) return false;
    const field = target.closest('input, textarea, select, [contenteditable="true"]');
    if (!field) return false;
    if (field instanceof HTMLInputElement) {
      const type = (field.type || 'text').toLowerCase();
      return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'file'].includes(type);
    }
    return true;
  }

  const PLAY_KEYBOARD_BLOCK_MODALS = ['modal-edit', 'modal-kit-share', 'modal-kit-import-result', 'modal-help', 'modal-confirm-reset', 'modal-pc-audio-guide', 'modal-new-sounds'];

  function shouldBlockPlayKeyboard(e) {
    if (modoEdicion) return true;
    if (isEditableKeyboardTarget(e.target)) return true;
    return PLAY_KEYBOARD_BLOCK_MODALS.some(isModalOpen);
  }

  function keyboardHoldId(e) {
    return e.code || e.key || '';
  }

  function releaseKeyboardHold(e) {
    const holdId = keyboardHoldId(e);
    if (!holdId || !keysHeldForRepeat.has(holdId)) return;
    keysHeldForRepeat.delete(holdId);

    if (currentViewMode === 'pads') {
      const padIndex = resolvePadIndexFromKeyboard(e, keyToPadIndex);
      if (padIndex !== undefined) endPadNoteRepeat(padIndex);
      return;
    }

    const code = e.code || '';
    const inferredKey = (/^[0-9]$/.test(e.key)) ? ('Digit' + e.key) : ('Key' + (e.key || '').toUpperCase());
    const tomId = keyToTomId[code] || keyToTomId[inferredKey] || keyToTomId[(e.key || '').toLowerCase()];
    if (tomId) endTomNoteRepeat(tomId);
  }

  document.addEventListener('keydown', e => {
    if (shouldBlockPlayKeyboard(e)) return;
    if (e.repeat) return;
    const code = e.code || '';
    if (!e.key && !code) return;
    const holdId = keyboardHoldId(e);
    if (keysHeldForRepeat.has(holdId)) return;

    const inferredKey = (/^[0-9]$/.test(e.key)) ? ('Digit' + e.key) : ('Key' + (e.key || '').toUpperCase());

    if (currentViewMode === 'pads') {
      const padIndex = resolvePadIndexFromKeyboard(e, keyToPadIndex);
      if (padIndex === undefined) return;
      e.preventDefault();
      keysHeldForRepeat.add(holdId);
      activatePadSound(padIndex);
      beginPadNoteRepeat(padIndex);
    } else {
      const tomId = keyToTomId[code] || keyToTomId[inferredKey] || keyToTomId[(e.key || '').toLowerCase()];
      if (!tomId) return;
      e.preventDefault();
      keysHeldForRepeat.add(holdId);
      activateTomSampler(tomId);
      beginTomNoteRepeat(tomId);
    }
  }, true);

  document.addEventListener('keyup', e => {
    if (shouldBlockPlayKeyboard(e)) return;
    releaseKeyboardHold(e);
  }, true);

  window.addEventListener('blur', () => {
    keysHeldForRepeat.clear();
    stopAllNoteRepeat();
  });

  window.addEventListener('focus', async () => {
    ensurePlaybackAudioSession();
    if (audioCtx.state !== 'running') await audioCtx.resume();
    await preloadAllSamplers();
    if (currentViewMode === 'pads') {
      const config = gridConfigs[currentGridType];
      for (let i = 0; i < config.total; i++) {
        const buf = await preloadPadsViewBuffer(i);
        if (buf) padsViewBuffers[i] = buf;
      }
    }
  });

  // ===== INICIALIZAR MODALES =====

  editModal = initModal('modal-edit', {
    closeBtnId: 'cancel-edit-btn',
    confirmBtnId: 'save-edit-btn',
    focusOnOpen: false,
    onConfirm: async () => {
      if (padSeleccionado !== null && padSeleccionado !== undefined) {
        const totalPads = gridConfigs[currentGridType]?.total || 0;
        let padModalDidChange = false;
        if (padSamplerSeleccionado) {
          padsViewState[padSeleccionado] = padSamplerSeleccionado;
          savePadsViewSounds(currentGridType, padsViewState);
          const buf = await preloadPadsViewBuffer(padSeleccionado);
          if (buf) padsViewBuffers[padSeleccionado] = buf;
          padModalDidChange = true;
        }
        if (lastCapturedCode) {
          Object.keys(keyToPadIndex).forEach(k => {
            if (keyToPadIndex[k] === padSeleccionado) delete keyToPadIndex[k];
          });
          delete keyToPadIndex[lastCapturedCode];
          const mkPad = /^Key([A-Z])$/.exec(lastCapturedCode);
          if (mkPad) delete keyToPadIndex[mkPad[1].toLowerCase()];
          keyToPadIndex[lastCapturedCode] = padSeleccionado;
          if (mkPad) keyToPadIndex[mkPad[1].toLowerCase()] = padSeleccionado;
          normalizePlayablePadKeyMap(keyToPadIndex, totalPads);
          persistPadKeysForCurrentGrid();
          padModalDidChange = true;
        }
        if (padModalDidChange) generatePadsView();
        syncActiveKitIfAny();
      } else if (tomSeleccionado) {
        const tomId = tomSeleccionado.id;
        if (samplerSeleccionado) {
          tomAudioMap[tomId] = samplerSeleccionado;
          const buf = await preloadSamplerFile(samplerSeleccionado);
          if (buf) tomSamplerBuffers[samplerSeleccionado] = buf;
          saveSamplers();
          actualizarNombresPads();
        }
        if (lastCapturedCode) {
          Object.keys(keyToTomId).forEach(k => { if (keyToTomId[k] === tomId) delete keyToTomId[k]; });
          if (keyToTomId[lastCapturedCode]) delete keyToTomId[lastCapturedCode];
          keyToTomId[lastCapturedCode] = tomId;
          saveKeyMapping(keyToTomId);
          actualizarEtiquetasTeclas(keyToTomId);
          actualizarNombresPads();
        }
        syncActiveKitIfAny();
      }
    },
    onClose: () => {
      stopSamplerPreview();
      tomSeleccionado = null;
      samplerSeleccionado = null;
      padSeleccionado = null;
      padSamplerSeleccionado = null;
    }
  });

  initModal('modal-confirm-reset', {
    openBtnId: 'reset-settings-btn',
    closeBtnId: 'cancel-reset-btn',
    confirmBtnId: 'confirm-reset-btn',
    onConfirm: async () => {
      resetSettings();
      await preloadAllSamplers();
      keyToTomId = normalizeKeyMap(keyToTomIdDefaults);
      actualizarEtiquetasTeclas(keyToTomId);
      actualizarNombresPads();
      if (currentViewMode === 'pads') generatePadsView();
    }
  });

  initModal('modal-help', {
    openBtnId: 'help-btn',
    closeBtnId: 'close-help-btn'
  });

  const newSoundsNoticeKey = 'pianoChampeteroNewSoundsNotice';
  const newSoundsNoticeVersion = 'guarapo-makias-2026-10';
  const newSoundsModal = document.getElementById('modal-new-sounds');
  const newSoundsNotice = initModal('modal-new-sounds', {
    closeBtnId: 'new-sounds-later-btn',
    onOpen: () => {
      newSoundsModal?.classList.add('is-open');
      newSoundsModal?.setAttribute('aria-hidden', 'false');
      try { localStorage.setItem(newSoundsNoticeKey, newSoundsNoticeVersion); } catch {}
    },
    onClose: () => {
      newSoundsModal?.classList.remove('is-open');
      newSoundsModal?.setAttribute('aria-hidden', 'true');
    },
  });
  document.getElementById('new-sounds-try-btn')?.addEventListener('click', () => newSoundsNotice?.close());

  let hasSeenNewSoundsNotice = false;
  try { hasSeenNewSoundsNotice = localStorage.getItem(newSoundsNoticeKey) === newSoundsNoticeVersion; } catch {}
  const hasAnotherModalOpen = [...document.querySelectorAll('.modal-edit')]
    .some(modalElement => modalElement.id !== 'modal-new-sounds' && isModalOpen(modalElement));
  if (!hasSeenNewSoundsNotice && !hasAnotherModalOpen && newSoundsNotice) {
    requestAnimationFrame(() => {
      const modalStillOpen = [...document.querySelectorAll('.modal-edit')]
        .some(modalElement => modalElement.id !== 'modal-new-sounds' && isModalOpen(modalElement));
      if (!modalStillOpen) newSoundsNotice.open();
    });
  }

  initImmersionMode();
  initKitRail();        // mueve el panel "Más" al rail ANTES de medir la barra
  initMoreControls();
  initPlayGlide();
});
