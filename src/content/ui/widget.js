/**
 * src/content/ui/widget.js
 *
 * The floating player widget. `createWidget({onControl})` returns a small
 * API: { mount, unmount, render(playbackState), showTextFallback(text),
 * toast(level, msg), setPosition(p) }.
 *
 * The widget is a PURE render of PlaybackState (shared_contracts §4) — it
 * never keeps its own playback state. It attaches a Shadow DOM root
 * (#SHADOW_ROOT_ID) at WIDGET_Z_INDEX, is draggable by its header (pointer
 * events, position clamped to the viewport, position:fixed so it survives
 * scrolling, re-anchored on resize), and exposes play/pause, prev/next
 * sentence, a speed selector over RATES, stop, a sentence text preview
 * (doubling as the §10 unmounted-tweet fallback surface), and a settings
 * popover for autoScroll / skipPromoted / announceRetweets.
 *
 * Every control calls `onControl(controlType, payload)` with the exact
 * CONTROL_* shape from shared_contracts §3 — the caller (content/main.js) is
 * responsible for wrapping that into a message envelope and sending it to
 * the background.
 *
 * mount()/unmount() are the widget's whole visibility lifecycle: it "appears
 * on toolbar-icon activation and disappears on stop" (PRD). unmount() is
 * always synchronous/immediate — see the SESSION_ENDED handling below for
 * why a deferred unmount would be actively wrong.
 *
 * The resume offer ("Resume reading?") is a SEPARATE, much smaller component
 * — `createResumeBanner({onDecision})` — with its own Shadow DOM root. It is
 * NOT part of this widget's mount path: RESUME_AVAILABLE can arrive at
 * page-load time (persistence.handleContentReady(), before the user has
 * clicked anything), and offering to resume must never itself summon the
 * full player. Only an explicit user action — clicking "Resume" on the
 * banner, or a fresh toolbar-icon ACTIVATE — mounts the full widget.
 */

import { MSG, TARGET, makeEnvelope, safeSendRuntimeMessage } from '../../shared/messages.js';
import {
  SHADOW_ROOT_ID,
  WIDGET_Z_INDEX,
  RATES,
  DEFAULT_RATE,
  DEFAULT_SPEAKER,
  READING_VOICES,
  HIGHLIGHT_PALETTES,
  DEFAULT_HIGHLIGHT_PALETTE,
} from '../../shared/constants.js';
import { formatTimeLeft } from '../../shared/time-left.js';
import { getWidgetStyles, getResumeBannerStyles } from './widget-styles.js';
import { ICONS } from './icons.js';
import { loadFonts } from './fonts.js';

const DEFAULT_MARGIN_PX = 20;
const TOAST_TTL_MS = 4200;
const MAX_TOASTS = 3;

/** Shadow-DOM host id for the resume banner — deliberately distinct from
 * SHADOW_ROOT_ID (the full widget's), since the two are separate mount
 * paths that are never meant to be conflated. */
const RESUME_BANNER_ROOT_ID = 'boyle-resume-root';

function formatRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n)) return '1×';
  return `${Number.isInteger(n) ? n.toFixed(0) : n}×`;
}

function nearestRateIndex(rate) {
  let bestIdx = 0;
  let bestDelta = Infinity;
  RATES.forEach((r, i) => {
    const delta = Math.abs(r - rate);
    if (delta < bestDelta) {
      bestDelta = delta;
      bestIdx = i;
    }
  });
  return bestIdx;
}

function defaultPlaybackState() {
  return {
    sessionId: null,
    status: 'idle',
    index: -1,
    sentenceId: null,
    unitId: null,
    unitLabel: null,
    currentText: '',
    totalSentences: 0,
    exhausted: false,
    rate: DEFAULT_RATE,
    queuedAhead: 0,
    contentKey: null,
    kind: null,
    error: null,
    title: null,
    progress: null,
    secondsLeft: null,
  };
}

/** The switches of the settings part: [settings key, label, only for this kind]. */
const TOGGLES = [
  ['autoScroll', 'Follow as I listen', null],
  ['centerLine', 'Keep reading line centered', null],
  ['prepareAudio', 'Prepare audio on open', null],
  ['saveAudio', 'Save audio for faster resume', null],
  ['skipPromoted', 'Skip promoted posts', 'twitter'],
  ['announceRetweets', 'Say who reposted', 'twitter'],
];

/** Value of a switch when the stored settings have no entry for it. */
const TOGGLE_DEFAULTS = {
  autoScroll: true,
  centerLine: false,
  prepareAudio: true,
  saveAudio: true,
  skipPromoted: true,
  announceRetweets: true,
};

function tint([r, g, b], alpha) {
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function buildMarkup() {
  const toggles = TOGGLES.map(
    ([key, label, kind]) => `
      <label class="boyle-setting-row" data-key="${key}"${kind ? ` data-only-kind="${kind}" hidden` : ''}>
        <span class="boyle-setting-label">${label}</span>
        <input type="checkbox" role="switch" data-toggle="${key}" />
        <span class="boyle-switch" aria-hidden="true"></span>
      </label>`
  ).join('');

  const swatches = HIGHLIGHT_PALETTES.map(
    (p) => `
      <button type="button" class="boyle-swatch" role="radio" aria-checked="false" data-palette="${p.id}"
        title="${p.label}" aria-label="${p.label}"
        style="--boyle-swatch-light:${tint(p.rgb, 0.3)};--boyle-swatch-strong:${tint(p.rgb, 0.85)}"></button>`
  ).join('');

  return `
<div class="boyle-toasts" data-role="toasts"></div>
<div class="boyle-header" data-role="header">
  <span class="boyle-title" data-role="title">Boyle</span>
  <button type="button" class="boyle-key boyle-close-btn" data-action="stop" title="Stop and close" aria-label="Stop and close">${ICONS.close}</button>
</div>
<div class="boyle-settings" data-role="settings" data-open="false">
  <div class="boyle-settings-inner" data-role="settings-inner" inert>
    <label class="boyle-field-label" for="boyle-voice">Reading voice</label>
    <div class="boyle-select-wrap">
      <select id="boyle-voice" data-role="voice"></select>
      <span class="boyle-select-chevron">${ICONS.chevronDown}</span>
    </div>
    <div class="boyle-toggles">${toggles}</div>
    <div class="boyle-section-head">
      <span>Highlight colors</span>
      <button type="button" class="boyle-link-btn" data-action="reset-colors">Reset</button>
    </div>
    <div class="boyle-swatches" role="radiogroup" aria-label="Highlight colors">${swatches}</div>
    <div class="boyle-chips">
      <span class="boyle-chip"><i data-role="chip-sentence"></i>Sentence</span>
      <span class="boyle-chip"><i data-role="chip-word"></i>Current word</span>
    </div>
    <button type="button" class="boyle-key boyle-wide-btn" data-action="start-over">Start over</button>
    <p class="boyle-hint">Click a word in the article to play from there.</p>
  </div>
</div>
<div class="boyle-body" data-role="body">
  <div class="boyle-hero">
    <span class="boyle-percent" data-role="percent"></span>
    <span class="boyle-hero-side">
      <span class="boyle-time-left" data-role="time-left"></span>
      <span class="boyle-status" data-role="status"></span>
    </span>
  </div>
  <div class="boyle-unit-label" data-role="unit-label" hidden></div>
  <div class="boyle-preview" data-role="preview" hidden></div>
  <input type="range" class="boyle-slider" min="0" max="1000" step="1" value="0" data-role="slider" aria-label="Position in the text" />
  <div class="boyle-controls">
    <button type="button" class="boyle-key boyle-rate-btn" data-action="rate" title="Playback speed" aria-label="Playback speed">${formatRate(DEFAULT_RATE)}</button>
    <span class="boyle-transport">
      <button type="button" class="boyle-skip-btn" data-action="prev" title="Previous sentence" aria-label="Previous sentence">${ICONS.previous}</button>
      <button type="button" class="boyle-key boyle-play-btn" data-action="toggle" title="Play" aria-label="Play">${ICONS.play}</button>
      <button type="button" class="boyle-skip-btn" data-action="next" title="Next sentence" aria-label="Next sentence">${ICONS.next}</button>
    </span>
    <button type="button" class="boyle-key boyle-settings-btn" data-action="settings" title="Settings" aria-label="Settings" aria-expanded="false">${ICONS.sliders}</button>
  </div>
</div>
`;
}

/**
 * @param {{onControl?: (type:string, payload:object)=>void}} [callbacks]
 */
export function createWidget({ onControl } = {}) {
  let hostEl = null;
  let shadow = null;
  let refs = {};

  let lastState = defaultPlaybackState();
  let fallbackText = null; // last text passed to showTextFallback(); see updatePreview()
  let lastErrorCode = null;
  /** Settings as last given by setSettings(), plus the reader's own changes. */
  let settings = {};

  let position = null; // {x,y} in px, or null = default bottom-right
  let dragging = false;
  let dragStart = { x: 0, y: 0 };
  let dragOrigin = { x: 0, y: 0 };
  let settingsOpen = false;
  /** True while the reader holds the progress slider. */
  let scrubbing = false;

  const toastTimers = new Set();

  function clampToViewport(pos) {
    if (!hostEl) return pos;
    const rect = hostEl.getBoundingClientRect();
    const maxX = Math.max(0, window.innerWidth - rect.width);
    const maxY = Math.max(0, window.innerHeight - rect.height);
    return {
      x: Math.min(Math.max(0, pos.x), maxX),
      y: Math.min(Math.max(0, pos.y), maxY),
    };
  }

  /**
   * @param {{x:number,y:number}|null} pos
   * @param {{persist?: boolean}} [opts]
   */
  function applyPosition(pos, { persist = false } = {}) {
    if (!hostEl) {
      position = pos && typeof pos.x === 'number' && typeof pos.y === 'number' ? pos : null;
      return;
    }

    if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
      const clamped = clampToViewport(pos);
      position = clamped;
      hostEl.style.left = `${clamped.x}px`;
      hostEl.style.top = `${clamped.y}px`;
      hostEl.style.right = 'auto';
      hostEl.style.bottom = 'auto';
    } else {
      position = null;
      hostEl.style.left = 'auto';
      hostEl.style.top = 'auto';
      hostEl.style.right = `${DEFAULT_MARGIN_PX}px`;
      hostEl.style.bottom = `${DEFAULT_MARGIN_PX}px`;
    }

    if (persist) {
      onControl?.(MSG.CONTROL_SET_OPTION, {
        key: 'widgetPosition',
        value: position ? { x: position.x, y: position.y } : { x: null, y: null },
      });
    }
  }

  function handleResize() {
    if (position) applyPosition(position, { persist: false });
  }

  function updatePreview() {
    // The page shows the sentence itself (the highlight). The player shows
    // the text only when the page cannot: a tweet that X has unmounted.
    const text = lastState?.currentText || '';
    const isFallback = fallbackText != null && fallbackText !== '' && text === fallbackText;
    refs.preview.textContent = isFallback ? text : '';
    refs.preview.hidden = !isFallback;
  }

  function setSliderFill(value) {
    refs.slider.style.setProperty('--boyle-fill-n', (Number(value) / 1000).toFixed(3));
  }

  /**
   * The large number.
   * @param {number|null} percent
   * @param {string} [text] - shown when there is no percentage
   */
  function showPercent(percent, text = '') {
    const next = percent == null ? text : `${percent}%`;
    if (refs.percent.textContent === next) return;
    refs.percent.classList.toggle('is-text', percent == null);
    refs.percent.innerHTML = percent == null ? '' : `${percent}<small>%</small>`;
    if (percent == null) refs.percent.textContent = text;
    // Under the reader's finger the number must keep up, so it does not fade.
    if (!scrubbing) refs.percent.animate?.([{ opacity: 0.3 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
  }

  function updateProgress() {
    const state = lastState;
    const known = typeof state.progress === 'number';
    refs.slider.disabled = !known;
    if (known) {
      const value = Math.round(Math.min(Math.max(state.progress, 0), 1) * 1000);
      if (!scrubbing) {
        refs.slider.value = String(value);
        setSliderFill(value);
        showPercent(Math.round(value / 10));
      }
      refs.timeLeft.textContent = formatTimeLeft(state.secondsLeft);
    } else {
      // A feed with no known end (an X timeline): there is no percentage.
      refs.slider.value = '0';
      setSliderFill(0);
      showPercent(null, state.kind === 'twitter' ? 'Live feed' : '');
      refs.timeLeft.textContent = '';
    }
  }

  /**
   * Live position, about four times a second while audio plays.
   * @param {{progress?:number|null, secondsLeft?:number|null}} payload
   */
  function setProgress(payload) {
    if (!shadow || typeof payload?.progress !== 'number') return;
    lastState.progress = payload.progress;
    lastState.secondsLeft = payload.secondsLeft ?? null;
    updateProgress();
  }

  function updateControls() {
    const state = lastState;
    const hasSession = !!state.sessionId && state.index >= 0;
    const isPlaying = state.status === 'playing';
    const isBusy = state.status === 'buffering' || state.status === 'extracting';

    refs.playBtn.innerHTML = isPlaying || isBusy ? ICONS.pause : ICONS.play;
    refs.playBtn.title = isPlaying || isBusy ? 'Pause' : 'Play';
    refs.playBtn.setAttribute('aria-label', refs.playBtn.title);
    refs.playBtn.classList.toggle('is-loading', isBusy);
    refs.playBtn.disabled = state.status === 'idle' && !state.sessionId;

    refs.status.textContent = isPlaying ? 'Playing' : isBusy || state.status === 'idle' ? 'Loading' : 'Paused';

    refs.prevBtn.disabled = !hasSession || state.index <= 0;
    refs.nextBtn.disabled = !hasSession;
    refs.startOverBtn.disabled = !hasSession;

    refs.rateBtn.textContent = formatRate(state.rate ?? DEFAULT_RATE);
    refs.title.textContent = (state.title || '').trim() || 'Boyle';
    refs.title.title = refs.title.textContent;

    const label = state.unitLabel || '';
    refs.unitLabel.textContent = label;
    refs.unitLabel.hidden = !label;

    // Switches that only make sense on X.
    refs.container.querySelectorAll('[data-only-kind]').forEach((row) => {
      row.hidden = row.dataset.onlyKind !== state.kind;
    });
  }

  function updateSettingsUi() {
    if (!hostEl) return;
    for (const input of refs.container.querySelectorAll('[data-toggle]')) {
      const key = input.dataset.toggle;
      const value = typeof settings[key] === 'boolean' ? settings[key] : TOGGLE_DEFAULTS[key];
      input.checked = value;
    }
    // A centered line needs the page to follow the voice.
    const follow = settings.autoScroll !== false;
    const centerInput = refs.container.querySelector('[data-toggle="centerLine"]');
    centerInput.disabled = !follow;
    centerInput.closest('.boyle-setting-row').classList.toggle('is-disabled', !follow);

    const paletteId = HIGHLIGHT_PALETTES.some((p) => p.id === settings.highlightPalette)
      ? settings.highlightPalette
      : DEFAULT_HIGHLIGHT_PALETTE;
    const palette = HIGHLIGHT_PALETTES.find((p) => p.id === paletteId);
    for (const swatch of refs.container.querySelectorAll('[data-palette]')) {
      swatch.setAttribute('aria-checked', String(swatch.dataset.palette === paletteId));
    }
    refs.chipSentence.style.background = tint(palette.rgb, 0.3);
    refs.chipWord.style.background = tint(palette.rgb, 0.85);
    refs.resetColorsBtn.disabled = paletteId === DEFAULT_HIGHLIGHT_PALETTE;

    const speaker = settings.speaker || DEFAULT_SPEAKER;
    const known = READING_VOICES.some((v) => v.id === speaker);
    const voices = known ? READING_VOICES : [{ id: speaker, label: speaker }, ...READING_VOICES];
    if (refs.voice.dataset.filledFor !== voices.map((v) => v.id).join(',')) {
      refs.voice.innerHTML = '';
      for (const v of voices) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = v.label;
        refs.voice.appendChild(opt);
      }
      refs.voice.dataset.filledFor = voices.map((v) => v.id).join(',');
    }
    refs.voice.value = speaker;
  }

  /** The reader changed a setting in the player. Show it now and save it. */
  function changeSetting(key, value) {
    settings = { ...settings, [key]: value };
    updateSettingsUi();
    onControl?.(MSG.CONTROL_SET_OPTION, { key, value });
  }

  /**
   * @param {object} next - the stored settings
   */
  function setSettings(next) {
    settings = { ...(next || {}) };
    updateSettingsUi();
  }

  function maybeToastError(state) {
    const code = state?.error?.code ?? null;
    if (code && code !== lastErrorCode) {
      toast('error', state.error.message || 'Something went wrong.');
    }
    lastErrorCode = code;
  }

  /**
   * @param {import('../../shared/types.js').PlaybackState} state
   */
  function render(state) {
    if (!state) return;
    const next = { ...defaultPlaybackState(), ...state };
    // A session that was just rebuilt has no text yet. Keep what is on screen
    // for the moment it takes to arrive.
    if (next.sessionId && next.sessionId === lastState.sessionId && !next.totalSentences && lastState.totalSentences) {
      for (const key of ['title', 'kind', 'progress', 'secondsLeft', 'totalSentences', 'exhausted']) next[key] = lastState[key];
    }
    lastState = next;
    if (!hostEl) return; // not mounted yet; state is retained for the next mount()
    updatePreview();
    updateControls();
    updateProgress();
    maybeToastError(lastState);
  }

  /**
   * @param {string} text
   */
  function showTextFallback(text) {
    fallbackText = text ?? '';
    if (!hostEl) return;
    refs.preview.textContent = fallbackText;
    refs.preview.hidden = !fallbackText;
  }

  /**
   * @param {'info'|'warn'|'error'} level
   * @param {string} message
   */
  function toast(level, message) {
    if (!hostEl) return;
    const safeLevel = ['info', 'warn', 'error'].includes(level) ? level : 'info';
    const el = document.createElement('div');
    el.className = `boyle-toast boyle-toast--${safeLevel}`;
    const icon = safeLevel === 'info' ? ICONS.info : ICONS.warning;
    el.innerHTML = `<span class="boyle-toast-icon">${icon}</span><span class="boyle-toast-msg"></span>`;
    el.querySelector('.boyle-toast-msg').textContent = message ?? '';
    refs.toasts.appendChild(el);

    while (refs.toasts.children.length > MAX_TOASTS) {
      refs.toasts.removeChild(refs.toasts.firstChild);
    }

    const timer = setTimeout(() => {
      el.remove();
      toastTimers.delete(timer);
    }, TOAST_TTL_MS);
    toastTimers.add(timer);
  }

  /**
   * @param {{x:number|null,y:number|null}|null} pos
   */
  function setPosition(pos) {
    applyPosition(pos, { persist: false });
  }

  function setSettingsOpen(open) {
    settingsOpen = open;
    refs.settings.dataset.open = String(open);
    refs.settingsInner.inert = !open;
    refs.settingsBtn.setAttribute('aria-expanded', String(open));
    refs.settingsBtn.classList.toggle('is-active', open);
  }

  function wireEvents() {
    // Pressing a button normally collapses whatever text the user had
    // selected on the page (the mousedown clears the selection before our
    // click handler ever runs). Play-from-selection needs that selection to
    // survive the click, so suppress the default on the Play button's
    // mousedown -- the click still fires, but the selection stays put. This
    // is the same trick rich-text toolbars use to keep a selection while a
    // format button is pressed.
    refs.playBtn.addEventListener('mousedown', (e) => e.preventDefault());
    refs.playBtn.addEventListener('click', () => onControl?.(MSG.CONTROL_TOGGLE, {}));
    refs.prevBtn.addEventListener('click', () =>
      onControl?.(MSG.CONTROL_SKIP, { direction: 'prev', granularity: 'sentence' })
    );
    refs.nextBtn.addEventListener('click', () =>
      onControl?.(MSG.CONTROL_SKIP, { direction: 'next', granularity: 'sentence' })
    );
    refs.stopBtn.addEventListener('click', () => onControl?.(MSG.CONTROL_STOP, {}));

    refs.rateBtn.addEventListener('click', () => {
      const idx = nearestRateIndex(lastState?.rate ?? DEFAULT_RATE);
      const next = RATES[(idx + 1) % RATES.length];
      refs.rateBtn.textContent = formatRate(next);
      onControl?.(MSG.CONTROL_SET_RATE, { rate: next });
    });

    refs.settingsBtn.addEventListener('click', () => setSettingsOpen(!settingsOpen));
    // The card grows when the settings open. Keep a dragged card on screen.
    refs.settings.addEventListener('transitionend', () => {
      if (position) applyPosition(position, { persist: false });
    });

    refs.container.querySelectorAll('[data-toggle]').forEach((input) => {
      input.addEventListener('change', () => changeSetting(input.dataset.toggle, input.checked));
    });

    refs.voice.addEventListener('change', () => changeSetting('speaker', refs.voice.value));

    refs.container.querySelectorAll('[data-palette]').forEach((swatch) => {
      swatch.addEventListener('click', () => changeSetting('highlightPalette', swatch.dataset.palette));
    });
    refs.resetColorsBtn.addEventListener('click', () =>
      changeSetting('highlightPalette', DEFAULT_HIGHLIGHT_PALETTE)
    );

    refs.startOverBtn.addEventListener('click', () => {
      onControl?.(MSG.CONTROL_SEEK, { index: 0 });
      if (lastState.status !== 'playing' && lastState.status !== 'buffering') {
        onControl?.(MSG.CONTROL_PLAY, {});
      }
    });

    // Progress slider. While the reader drags, the label follows the thumb
    // and state updates leave the thumb alone. The seek goes out on release.
    refs.slider.addEventListener('pointerdown', () => {
      scrubbing = true;
    });
    refs.slider.addEventListener('input', () => {
      scrubbing = true;
      setSliderFill(refs.slider.value);
      showPercent(Math.round(Number(refs.slider.value) / 10));
    });
    refs.slider.addEventListener('change', () => {
      scrubbing = false;
      onControl?.(MSG.CONTROL_SEEK, { fraction: Number(refs.slider.value) / 1000 });
    });
    refs.slider.addEventListener('pointercancel', () => {
      scrubbing = false;
    });

    refs.header.addEventListener('pointerdown', (e) => {
      if (e.target.closest && e.target.closest('button')) return;
      dragging = true;
      const rect = hostEl.getBoundingClientRect();
      dragOrigin = { x: rect.left, y: rect.top };
      dragStart = { x: e.clientX, y: e.clientY };
      try {
        refs.header.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      try {
        refs.header.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      applyPosition(position, { persist: true });
    };

    refs.header.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      applyPosition({ x: dragOrigin.x + dx, y: dragOrigin.y + dy }, { persist: false });
    });
    refs.header.addEventListener('pointerup', endDrag);
    refs.header.addEventListener('pointercancel', endDrag);

    window.addEventListener('resize', handleResize);
  }

  function collectRefs(container) {
    const byRole = (role) => container.querySelector(`[data-role="${role}"]`);
    const byAction = (action) => container.querySelector(`[data-action="${action}"]`);
    return {
      container,
      toasts: byRole('toasts'),
      header: byRole('header'),
      title: byRole('title'),
      body: byRole('body'),
      unitLabel: byRole('unit-label'),
      preview: byRole('preview'),
      slider: byRole('slider'),
      percent: byRole('percent'),
      timeLeft: byRole('time-left'),
      status: byRole('status'),
      settings: byRole('settings'),
      settingsInner: byRole('settings-inner'),
      voice: byRole('voice'),
      chipSentence: byRole('chip-sentence'),
      chipWord: byRole('chip-word'),
      prevBtn: byAction('prev'),
      playBtn: byAction('toggle'),
      nextBtn: byAction('next'),
      stopBtn: byAction('stop'),
      rateBtn: byAction('rate'),
      settingsBtn: byAction('settings'),
      startOverBtn: byAction('start-over'),
      resetColorsBtn: byAction('reset-colors'),
    };
  }

  function mount() {
    if (hostEl) return;
    loadFonts();

    hostEl = document.createElement('div');
    hostEl.id = SHADOW_ROOT_ID;
    hostEl.style.position = 'fixed';
    hostEl.style.zIndex = String(WIDGET_Z_INDEX);

    shadow = hostEl.attachShadow({ mode: 'closed' });

    const styleEl = document.createElement('style');
    styleEl.textContent = getWidgetStyles();
    shadow.appendChild(styleEl);

    const container = document.createElement('div');
    container.className = 'boyle-card boyle-widget';
    container.innerHTML = buildMarkup();
    shadow.appendChild(container);

    refs = collectRefs(container);
    wireEvents();

    (document.documentElement || document.body).appendChild(hostEl);

    applyPosition(position, { persist: false });
    updateSettingsUi();
    render(lastState);
    if (fallbackText != null) showTextFallback(fallbackText);
  }

  function unmount() {
    if (!hostEl) return;
    window.removeEventListener('resize', handleResize);
    for (const timer of toastTimers) clearTimeout(timer);
    toastTimers.clear();
    hostEl.remove();
    hostEl = null;
    shadow = null;
    refs = {};
    settingsOpen = false;
    scrubbing = false;
    // The singleton below (see "Backward-compatible default export") keeps
    // this same createWidget() closure alive across unmount()/mount() pairs
    // -- one per ACTIVATE -- so without resetting these here, a freshly
    // mounted widget briefly renders the PREVIOUS session's title, progress
    // and preview/fallback text until the new session's first real
    // PLAYBACK_STATE arrives (which can lag a second or more behind mount()
    // due to TTS backend latency).
    lastState = defaultPlaybackState();
    fallbackText = null;
    lastErrorCode = null;
  }

  return {
    mount,
    unmount,
    render,
    setProgress,
    showTextFallback,
    toast,
    setPosition,
    setSettings,
    /** For tests: the closed shadow root is not reachable from the page. */
    _shadowRoot: () => shadow,
  };
}

// ---------------------------------------------------------------------------
// Resume banner — a separate, minimal, dismissible component with its own
// Shadow DOM root. Deliberately NOT `createWidget()`: mounting/showing this
// must never mount the full player (see module doc comment above).
// ---------------------------------------------------------------------------

function buildResumeBannerMarkup() {
  return `
<button type="button" class="boyle-resume-banner-close" data-action="close" aria-label="Dismiss">${ICONS.close}</button>
<div class="boyle-resume-banner-title">Resume reading?</div>
<div class="boyle-resume-banner-preview" data-role="preview"></div>
<div class="boyle-resume-banner-actions">
  <button type="button" class="boyle-key boyle-btn boyle-btn--secondary" data-action="start-over">Start over</button>
  <button type="button" class="boyle-key boyle-btn boyle-btn--primary" data-action="resume">Resume</button>
</div>
`;
}

/**
 * @param {{onDecision?: (decision:{accept:boolean,index:number})=>void}} [callbacks]
 */
function createResumeBanner({ onDecision } = {}) {
  let hostEl = null;
  let shadow = null;
  let refs = {};
  let payload = null;

  function unmount() {
    if (!hostEl) return;
    hostEl.remove();
    hostEl = null;
    shadow = null;
    refs = {};
  }

  function mount() {
    if (hostEl) return;
    loadFonts();

    hostEl = document.createElement('div');
    hostEl.id = RESUME_BANNER_ROOT_ID;
    hostEl.style.position = 'fixed';
    hostEl.style.zIndex = String(WIDGET_Z_INDEX);

    shadow = hostEl.attachShadow({ mode: 'closed' });

    const styleEl = document.createElement('style');
    styleEl.textContent = getResumeBannerStyles();
    shadow.appendChild(styleEl);

    const container = document.createElement('div');
    container.className = 'boyle-card boyle-resume-banner';
    container.innerHTML = buildResumeBannerMarkup();
    shadow.appendChild(container);

    refs = {
      container,
      preview: container.querySelector('[data-role="preview"]'),
      resumeBtn: container.querySelector('[data-action="resume"]'),
      startOverBtn: container.querySelector('[data-action="start-over"]'),
      closeBtn: container.querySelector('[data-action="close"]'),
    };

    refs.resumeBtn.addEventListener('click', () => {
      const idx = payload?.index ?? 0;
      unmount();
      onDecision?.({ accept: true, index: idx });
    });
    refs.startOverBtn.addEventListener('click', () => {
      const idx = payload?.index ?? 0;
      unmount();
      onDecision?.({ accept: false, index: idx });
    });
    // A plain dismiss (the "x") is not a decision — it doesn't tell the
    // background anything, it just hides the offer for now. Unlike
    // "Start over" it does not decline the pending resume.
    refs.closeBtn.addEventListener('click', () => unmount());

    (document.documentElement || document.body).appendChild(hostEl);
    if (payload) refs.preview.textContent = payload.previewText || '';
  }

  /**
   * @param {import('../../shared/types.js').ResumeAvailablePayload|null} nextPayload
   */
  function show(nextPayload) {
    payload = nextPayload || null;
    if (!payload) {
      unmount();
      return;
    }
    mount();
    refs.preview.textContent = payload.previewText || '';
  }

  return { show, unmount };
}

// ---------------------------------------------------------------------------
// Backward-compatible default export.
//
// src/content/main.js (foundation) currently dynamic-imports this module and
// does `mod.default ?? mod`, then calls the result directly — e.g.
// `widget.showTextFallback(text)` and `widget.onMessage(type, payload)` — as
// if it were an already-constructed widget, rather than calling
// `createWidget(...)` itself. To keep that call site working without
// modifying main.js (out of scope for this task / owned by foundation), the
// default export is a lazily-mounted singleton wired to send CONTROL_*
// messages straight to the background, plus a small `onMessage(type,
// payload)` dispatcher for the background -> content messages main.js
// forwards verbatim (SESSION_STARTED, PLAYBACK_STATE, RESUME_AVAILABLE,
// SESSION_ENDED, TOAST).
//
// Two lifecycles are deliberately kept independent here:
//  - The full widget singleton only ever mounts via an explicit `mount()`
//    call (from main.js's ACTIVATE handler) or the resume banner's "Resume"
//    button — never as a side effect of merely receiving a message.
//  - `dispatchMessage` never calls `ensureSingleton()` for RESUME_AVAILABLE,
//    so a page load with saved progress cannot summon the full player.
//  - On SESSION_ENDED the singleton (if one exists) is unmounted
//    IMMEDIATELY, synchronously, in this same call — never deferred. That
//    matters because `prepareNewSession()` (background/session.js) ends the
//    outgoing session — sending SESSION_ENDED — *before* sending the next
//    ACTIVATE when the same tab is re-activated. ACTIVATE always does a
//    fresh, independent mount regardless of the widget's current state, so
//    there is no ordering dependency between the two — but a delayed
//    unmount here would race past that fresh mount and tear down the
//    just-remounted widget instead of the one that actually ended.
//
// `createWidget` remains the primary, spec-compliant export for any caller
// that wants to construct and own its own instance.
// ---------------------------------------------------------------------------

let trackedSessionId = null;
let trackedResumeContentKey = null;
let singleton = null;
/** Settings given before the player exists; applied when it is created. */
let lastSettings = null;
let resumeBanner = null;

/** Last status seen from PLAYBACK_STATE — lets singletonControl() tell a
 * play-toggle apart from a pause-toggle without asking the background. */
let lastStatus = 'idle';

/** Optional async () => ({index}|null) set by content/main.js: resolves the
 * page's current text selection to the sentence to start from. See
 * singletonControl(). */
let startResolver = null;

function sendControl(type, payload) {
  safeSendRuntimeMessage(makeEnvelope(type, TARGET.BACKGROUND, trackedSessionId, payload));
}

/**
 * Control sink for the singleton widget. Behaves exactly like sendControl()
 * except it implements play-from-selection: when a toggle is about to START
 * playback (rather than pause it), it first asks startResolver whether the
 * user has selected text to begin from. If so, it seeks there and plays;
 * otherwise it toggles normally, so an empty selection just plays from the
 * cursor/top as before. A pause-toggle never consults the selection.
 * @param {string} type
 * @param {object} payload
 */
async function singletonControl(type, payload) {
  if (type === MSG.CONTROL_TOGGLE) {
    const willStartPlaying = lastStatus !== 'playing' && lastStatus !== 'buffering';
    if (willStartPlaying && typeof startResolver === 'function') {
      let target = null;
      try {
        target = await startResolver();
      } catch {
        target = null;
      }
      if (target && Number.isInteger(target.index)) {
        // endIndex (when the selection has a clear end) makes the session
        // read only the selected sentences and then pause.
        const seek = { index: target.index };
        if (Number.isInteger(target.endIndex)) seek.endIndex = target.endIndex;
        sendControl(MSG.CONTROL_SEEK, seek);
        sendControl(MSG.CONTROL_PLAY, {});
        return;
      }
    }
  }
  sendControl(type, payload);
}

function sendResumeDecision({ accept, index }) {
  safeSendRuntimeMessage(
    makeEnvelope(MSG.RESUME_DECISION, TARGET.BACKGROUND, trackedSessionId, {
      contentKey: trackedResumeContentKey,
      accept,
      index,
    })
  );
  // A fresh Resume/Start-over decision means whatever banner offer this was
  // answering no longer applies to this page load.
  resumeBanner?.show(null);
}

/** Creates (mounting) the full player singleton if it doesn't exist yet. */
function ensureSingleton() {
  if (!singleton) {
    singleton = createWidget({ onControl: singletonControl });
    if (lastSettings) singleton.setSettings(lastSettings);
    singleton.mount();
  }
  return singleton;
}

/** Read-only access: never creates/mounts. Used where "if it exists" matters. */
function peekSingleton() {
  return singleton;
}

function ensureResumeBanner() {
  if (!resumeBanner) {
    resumeBanner = createResumeBanner({ onDecision: sendResumeDecision });
  }
  return resumeBanner;
}

function dispatchMessage(type, payload) {
  switch (type) {
    case MSG.SESSION_STARTED:
      trackedSessionId = payload?.sessionId ?? trackedSessionId;
      break;
    case MSG.PLAYBACK_STATE:
      trackedSessionId = payload?.sessionId ?? trackedSessionId;
      if (payload && typeof payload.status === 'string') lastStatus = payload.status;
      ensureSingleton().render(payload);
      break;
    case MSG.RESUME_AVAILABLE:
      // Deliberately NOT ensureSingleton(): showing a resume offer must
      // never mount the full player widget (see module + section doc above).
      trackedResumeContentKey = payload?.contentKey ?? trackedResumeContentKey;
      ensureResumeBanner().show(payload);
      break;
    case MSG.SESSION_ENDED: {
      // Immediate, synchronous unmount — see the block comment above for why
      // this must not be deferred.
      const widget = peekSingleton();
      if (widget) {
        widget.toast(
          payload?.reason === 'error' ? 'error' : 'info',
          payload?.message || `Session ended: ${payload?.reason ?? 'unknown'}`
        );
        widget.unmount();
      }
      lastStatus = 'idle';
      break;
    }
    case MSG.TOAST:
      ensureSingleton().toast(payload?.level ?? 'info', payload?.message ?? '');
      break;
    default:
      break;
  }
}

const defaultExport = {
  mount: (...args) => ensureSingleton().mount(...args),
  // Never creates a widget just to immediately tear it down — if there's no
  // singleton, there's nothing mounted, so unmounting is already satisfied.
  //
  // This is content/main.js's teardown() entry point (pagehide, X/Twitter
  // pushState navigation, and the pre-mount teardown in handleActivate), and
  // teardown means "everything this content script put on the page goes
  // away". The resume banner lives in its own Shadow DOM root, outside the
  // full widget's singleton, so it has to be dismissed explicitly here —
  // otherwise a "Resume reading?" offer for the *previous* X view survives an
  // SPA navigation and answers with a now-stale contentKey. Dropping the
  // offer without sending a RESUME_DECISION is exactly what the banner's own
  // "x" button does, so the background is never left waiting on it.
  unmount: (...args) => {
    peekSingleton()?.unmount(...args);
    resumeBanner?.unmount();
    // trackedSessionId is what tags every outgoing CONTROL_* message (see
    // sendControl() above) -- it only advances forward on SESSION_STARTED/
    // PLAYBACK_STATE, so without clearing it here a click made during the
    // stale-render window right after the next mount() would still be
    // tagged with this DEAD session's id, which the background silently
    // ignores (sessionId mismatch), making the click appear to do nothing.
    trackedSessionId = null;
    lastStatus = 'idle';
  },
  render: (...args) => ensureSingleton().render(...args),
  setProgress: (payload) => peekSingleton()?.setProgress(payload),
  showTextFallback: (...args) => ensureSingleton().showTextFallback(...args),
  toast: (...args) => ensureSingleton().toast(...args),
  setPosition: (...args) => ensureSingleton().setPosition(...args),
  /**
   * Show the stored settings in the player's switches, voice list and
   * colour row. Never mounts the player by itself.
   * @param {object} settings
   */
  setSettings: (settings) => {
    lastSettings = settings ? { ...settings } : null;
    peekSingleton()?.setSettings(settings);
  },
  /**
   * Register the play-from-selection resolver (content/main.js supplies it on
   * ACTIVATE). Passing a non-function clears it. See singletonControl().
   * @param {null|(() => Promise<{index:number}|null>)} fn
   */
  setStartResolver: (fn) => {
    startResolver = typeof fn === 'function' ? fn : null;
  },
  /** Compatibility shim consumed by content/main.js's forwardToWidget(). */
  onMessage: (type, payload) => dispatchMessage(type, payload),
};

export default defaultExport;
