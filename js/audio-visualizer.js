/**
 * Unified visualizer controller — Classic 2D waveform/bars (intact) + 8 GPU WebGL shaders.
 * Reuses the existing AnalyserNode without touching pad trigger logic.
 */

import { NAV_MOBILE_MAX_PX } from './site-config.js';
import { GL_PRESETS, createGlEngine } from './gl-visualizer.js';

const STORAGE_KEY = 'pianoChampeteroVisualizerEnabled';
const PRESET_STORAGE_KEY = 'pianoChampeteroVisualizerPreset';
const BAR_COUNT = 48;
const SILENT_FRAMES_CLASSIC = 45;
const SILENT_FRAMES_GL = 90;
const ACTIVITY_THRESHOLD = 16;

const CLASSIC_PRESET = {
  id: 'clasico',
  label: 'Clásico',
  icon: 'fa-wave-square',
  isClassic: true,
};

/** @type {(() => void) | null} */
let pulseFn = null;

function readInitialVisualizerEnabled() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === null) return true;
  return raw !== 'false';
}

/**
 * @param {{ analyser: AnalyserNode }} options
 */
export function initAudioVisualizer({ analyser }) {
  const panel = document.getElementById('audio-viz-panel');
  const stage = document.getElementById('audio-viz-stage') || panel;
  const canvas2d = document.getElementById('audio-viz-canvas');
  const canvasGl = document.getElementById('audio-viz-gl');
  const toggle = document.getElementById('audio-viz-toggle');
  const prevBtn = document.getElementById('audio-viz-prev');
  const nextBtn = document.getElementById('audio-viz-next');
  const presetBtn = document.getElementById('audio-viz-preset');
  const expandBtn = document.getElementById('audio-viz-expand');
  if (!panel || !canvas2d || !toggle || !analyser) return;

  const glEngine = canvasGl ? createGlEngine(canvasGl, analyser) : null;
  const ALL_PRESETS = glEngine ? [CLASSIC_PRESET, ...GL_PRESETS] : [CLASSIC_PRESET];
  const defaultIndex = glEngine ? 1 : 0; // Alquimia (GPU) when available

  function readInitialPresetIndex() {
    const savedId = localStorage.getItem(PRESET_STORAGE_KEY);
    if (savedId) {
      const idx = ALL_PRESETS.findIndex((p) => p.id === savedId);
      if (idx >= 0) return idx;
    }
    return defaultIndex;
  }

  let enabled = readInitialVisualizerEnabled();
  let presetIndex = readInitialPresetIndex();
  let expanded = false;
  /** @type {number | null} */
  let rafId = null;
  let silentFrames = SILENT_FRAMES_GL;
  let lastHueCss = -1;
  let lastDrawAt = 0;

  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const timeData = new Uint8Array(analyser.fftSize);
  const ctx = canvas2d.getContext('2d');
  if (!ctx) return;

  const isMobileQuery = window.matchMedia(`(max-width: ${NAV_MOBILE_MAX_PX}px)`);
  let cachedColors = readColors();

  function currentPreset() {
    return ALL_PRESETS[presetIndex] || ALL_PRESETS[0];
  }

  function readColors() {
    const style = getComputedStyle(panel);
    return {
      wave: style.getPropertyValue('--viz-wave').trim() || '#FFE066',
      barStart: style.getPropertyValue('--viz-bar-start').trim() || '#00A859',
      barEnd: style.getPropertyValue('--viz-bar-end').trim() || '#ED1C24',
      glow: style.getPropertyValue('--viz-glow').trim() || 'rgba(255, 204, 0, 0.4)',
    };
  }

  function resizeActiveCanvas() {
    const rect = (stage || canvas2d).getBoundingClientRect();
    const isClassic = Boolean(currentPreset().isClassic);
    const maxDpr = expanded ? 1 : (isMobileQuery.matches ? 1 : (isClassic ? 1.5 : 1.25));
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));
    const target = isClassic || !canvasGl ? canvas2d : canvasGl;
    if (target.width !== w || target.height !== h) {
      target.width = w;
      target.height = h;
    }
  }

  /* ===================== ORIGINAL CLASSIC VISUALIZER (INTACT) ===================== */
  function drawClassicIdle(w, h) {
    const colors = cachedColors;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.fillRect(0, 0, w, h);

    const midY = h * 0.38;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = Math.max(1, w / 512);
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const barW = w / BAR_COUNT;
    const baseY = h * 0.92;
    const maxIdleH = h * 0.052;
    const grad = ctx.createLinearGradient(0, baseY - maxIdleH, 0, baseY);
    grad.addColorStop(0, colors.barStart);
    grad.addColorStop(1, colors.barEnd);
    ctx.fillStyle = grad;
    ctx.globalAlpha = 0.22;
    for (let i = 0; i < BAR_COUNT; i++) {
      const idleH = h * 0.04 + Math.sin(i * 0.35) * h * 0.012;
      ctx.fillRect(i * barW + barW * 0.18, baseY - idleH, barW * 0.64, idleH);
    }
    ctx.globalAlpha = 1;
  }

  function drawClassicActive(w, h) {
    const colors = cachedColors;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.fillRect(0, 0, w, h);

    const waveTop = h * 0.08;
    const waveH = h * 0.42;
    const waveMid = waveTop + waveH * 0.5;

    ctx.strokeStyle = colors.wave;
    ctx.lineWidth = Math.max(1.5, w / 320);
    ctx.shadowColor = colors.glow;
    ctx.shadowBlur = w / 80;
    ctx.beginPath();
    const slice = timeData.length / w;
    for (let x = 0; x < w; x++) {
      const idx = Math.min(timeData.length - 1, Math.floor(x * slice));
      const v = (timeData[idx] - 128) / 128;
      const y = waveMid + v * waveH * 0.46;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, waveMid);
    ctx.lineTo(w, waveMid);
    ctx.stroke();

    const barsTop = h * 0.56;
    const barsH = h * 0.36;
    const barW = w / BAR_COUNT;
    const step = Math.max(1, Math.floor(freqData.length / BAR_COUNT));
    const grad = ctx.createLinearGradient(0, barsTop, 0, barsTop + barsH);
    grad.addColorStop(0, colors.barStart);
    grad.addColorStop(0.55, colors.wave);
    grad.addColorStop(1, colors.barEnd);
    ctx.fillStyle = grad;

    for (let i = 0; i < BAR_COUNT; i++) {
      let peak = 0;
      const start = i * step;
      for (let j = 0; j < step; j++) {
        const val = freqData[start + j] || 0;
        if (val > peak) peak = val;
      }
      const norm = peak / 255;
      const barHeight = Math.max(barsH * 0.06, barsH * norm);
      const x = i * barW + barW * 0.14;
      const bw = barW * 0.72;

      ctx.globalAlpha = 0.35 + norm * 0.65;
      ctx.fillRect(x, barsTop + barsH - barHeight, bw, barHeight);
    }
    ctx.globalAlpha = 1;
  }

  function syncHueBorder() {
    if (!glEngine || currentPreset().isClassic) return;
    const h = glEngine.getHueDeg();
    const diff = lastHueCss < 0 ? 360 : Math.min(Math.abs(h - lastHueCss), 360 - Math.abs(h - lastHueCss));
    if (diff >= 12) {
      lastHueCss = h;
      panel.style.setProperty('--viz-hue', String(h));
    }
  }

  function syncCanvasVisibility() {
    const isClassic = Boolean(currentPreset().isClassic);
    canvas2d.classList.toggle('hidden', !isClassic);
    if (canvasGl) canvasGl.classList.toggle('hidden', isClassic);
  }

  function renderSnapshot(idle) {
    resizeActiveCanvas();
    const preset = currentPreset();
    if (preset.isClassic) {
      if (!canvas2d.width || !canvas2d.height) return;
      if (idle) drawClassicIdle(canvas2d.width, canvas2d.height);
      else drawClassicActive(canvas2d.width, canvas2d.height);
    } else if (glEngine && canvasGl && canvasGl.width && canvasGl.height) {
      analyser.getByteFrequencyData(freqData);
      analyser.getByteTimeDomainData(timeData);
      glEngine.render(preset, freqData, timeData, idle);
      syncHueBorder();
    }
  }

  function drawFrame(now) {
    if (document.hidden) {
      rafId = null;
      return;
    }

    const preset = currentPreset();
    // Pace WebGL presets gently on mobile (~35fps) to save battery; desktop runs full 60fps
    if (isMobileQuery.matches && !preset.isClassic && now - lastDrawAt < 28) {
      rafId = requestAnimationFrame(drawFrame);
      return;
    }
    lastDrawAt = now;

    analyser.getByteFrequencyData(freqData);
    analyser.getByteTimeDomainData(timeData);

    let sum = 0;
    for (let i = 0; i < freqData.length; i++) sum += freqData[i];
    const activity = sum / freqData.length;
    const maxSilent = preset.isClassic ? SILENT_FRAMES_CLASSIC : SILENT_FRAMES_GL;
    const isSilent = activity < ACTIVITY_THRESHOLD;

    if (isSilent) {
      silentFrames++;
      if (silentFrames >= maxSilent) {
        if (preset.isClassic) drawClassicIdle(canvas2d.width, canvas2d.height);
        else if (glEngine) {
          glEngine.render(preset, freqData, timeData, true);
          syncHueBorder();
        }
        rafId = null;
        return;
      }
    } else {
      silentFrames = 0;
    }

    if (preset.isClassic) {
      drawClassicActive(canvas2d.width, canvas2d.height);
    } else if (glEngine) {
      glEngine.render(preset, freqData, timeData, isSilent);
      syncHueBorder();
    }

    rafId = requestAnimationFrame(drawFrame);
  }

  function startLoop() {
    if (!enabled || rafId !== null) return;
    silentFrames = 0;
    rafId = requestAnimationFrame(drawFrame);
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function updatePresetUi() {
    const preset = currentPreset();
    const isXp = !preset.isClassic;
    panel.classList.toggle('audio-viz-panel--xp', isXp);
    panel.dataset.vizPreset = preset.id;
    syncCanvasVisibility();
    if (presetBtn) {
      presetBtn.textContent = `${presetIndex + 1}/${ALL_PRESETS.length} · ${preset.label}`;
      presetBtn.setAttribute('aria-label', `Gráfico ${presetIndex + 1} de ${ALL_PRESETS.length}: ${preset.label}. Pulsar para siguiente`);
    }
  }

  function setPreset(nextIndex) {
    presetIndex = ((nextIndex % ALL_PRESETS.length) + ALL_PRESETS.length) % ALL_PRESETS.length;
    const preset = currentPreset();
    localStorage.setItem(PRESET_STORAGE_KEY, preset.id);
    updatePresetUi();
    resizeActiveCanvas();

    if (!preset.isClassic && glEngine) {
      glEngine.pulseVisual();
      silentFrames = Math.max(0, SILENT_FRAMES_GL - 65);
      renderSnapshot(true);
      if (enabled) startLoop();
    } else {
      renderSnapshot(true);
    }
  }

  function applyEnabledState() {
    panel.classList.toggle('audio-viz-panel--off', !enabled);
    toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    toggle.textContent = enabled ? (isMobileQuery.matches ? 'On' : 'Activo') : (isMobileQuery.matches ? 'Off' : 'Inactivo');
    localStorage.setItem(STORAGE_KEY, enabled ? 'true' : 'false');
    if (enabled) {
      renderSnapshot(true);
    } else {
      setExpanded(false);
      stopLoop();
    }
  }

  function setExpanded(nextExpanded) {
    expanded = Boolean(nextExpanded && enabled);
    panel.classList.toggle('audio-viz-panel--expanded', expanded);
    document.body.classList.toggle('viz-show-open', expanded);
    if (expandBtn) {
      expandBtn.setAttribute('aria-pressed', expanded ? 'true' : 'false');
      expandBtn.setAttribute('aria-label', expanded ? 'Cerrar modo show' : 'Agrandar visualizador');
      const icon = expandBtn.querySelector('i');
      if (icon) {
        icon.classList.toggle('fa-expand', !expanded);
        icon.classList.toggle('fa-compress', expanded);
      }
    }
    requestAnimationFrame(() => {
      resizeActiveCanvas();
      if (enabled) renderSnapshot(rafId === null);
    });
  }

  toggle.addEventListener('click', () => {
    enabled = !enabled;
    applyEnabledState();
    if (enabled) {
      if (!currentPreset().isClassic && glEngine) glEngine.pulseVisual();
      startLoop();
    }
  });

  prevBtn?.addEventListener('click', () => setPreset(presetIndex - 1));
  nextBtn?.addEventListener('click', () => setPreset(presetIndex + 1));
  presetBtn?.addEventListener('click', () => setPreset(presetIndex + 1));
  expandBtn?.addEventListener('click', () => setExpanded(!expanded));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && expanded) {
      e.preventDefault();
      setExpanded(false);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
  });

  window.addEventListener('themechange', () => {
    cachedColors = readColors();
    if (enabled && rafId === null && currentPreset().isClassic) {
      renderSnapshot(true);
    }
  });

  isMobileQuery.addEventListener?.('change', () => {
    if (toggle) {
      toggle.textContent = enabled ? (isMobileQuery.matches ? 'On' : 'Activo') : (isMobileQuery.matches ? 'Off' : 'Inactivo');
    }
  });

  const ro = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
        resizeActiveCanvas();
        if (enabled && rafId === null) renderSnapshot(true);
      })
    : null;
  if (ro) ro.observe(stage || canvas2d);
  window.addEventListener('resize', () => resizeActiveCanvas());

  updatePresetUi();
  applyEnabledState();

  pulseFn = () => {
    if (!enabled) return;
    startLoop();
  };
}

export function pulseAudioVisualizer() {
  pulseFn?.();
}
