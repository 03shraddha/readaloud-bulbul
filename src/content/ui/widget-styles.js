/**
 * src/content/ui/widget-styles.js
 *
 * CSS for the player and for the small "Resume reading?" banner. Each has its
 * own shadow root. Colours, shadows and fonts come from src/shared/theme.js.
 * No Sarvam name, logo, wordmark or monogram anywhere.
 */

import { WIDGET_Z_INDEX } from '../../shared/constants.js';
import { THEME_VARS } from '../../shared/theme.js';

/** The host element, the card and the round keys: same in both roots. */
const BASE_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: ${WIDGET_Z_INDEX};
  top: auto;
  left: auto;
  right: 20px;
  bottom: 20px;
  display: block;
  color-scheme: light;
${THEME_VARS}}

* {
  box-sizing: border-box;
}

[hidden] {
  display: none !important;
}

.boyle-card {
  position: relative;
  /* The margin on each side, and a scroll bar, which 100vw includes. */
  max-width: calc(100vw - 56px);
  border-radius: 28px;
  background: var(--boyle-panel);
  /* The page behind can have any colour, so only a dark shadow falls on it. */
  box-shadow:
    inset 1px 1px 1px #ffffff,
    0 18px 44px rgba(40, 50, 70, 0.28),
    0 2px 6px rgba(40, 50, 70, 0.16);
  color: var(--boyle-text);
  font: 13px/1.4 var(--boyle-sans);
  -webkit-font-smoothing: antialiased;
  user-select: none;
}

button {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

button:disabled {
  cursor: default;
  opacity: 0.4;
}

:focus-visible,
.boyle-setting-row input:focus-visible + .boyle-switch {
  outline: 2px solid var(--boyle-accent-ink);
  outline-offset: 2px;
}

.boyle-key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--boyle-key);
  box-shadow: var(--boyle-raised-sm);
  transition: box-shadow 140ms ease, color 140ms ease, transform 140ms var(--boyle-ease-out);
}

.boyle-key:active:not(:disabled),
.boyle-key.is-active {
  box-shadow: var(--boyle-pressed);
}

.boyle-key:active:not(:disabled) {
  transform: scale(0.96);
}
`;

const REDUCED_MOTION_CSS = `
@media (prefers-reduced-motion: reduce) {
  *,
  *::after {
    transition-duration: 0ms !important;
  }
  .boyle-toast {
    animation: none;
  }
  .boyle-play-btn.is-loading::after {
    animation-duration: 1400ms;
  }
}
`;

export function getWidgetStyles() {
  return `${BASE_CSS}
.boyle-widget {
  width: 320px;
}

/* ---- Header (also the drag handle) ---- */

.boyle-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 18px 18px 6px 22px;
  cursor: grab;
  touch-action: none;
}

.boyle-header:active {
  cursor: grabbing;
}

.boyle-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.boyle-close-btn {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  color: var(--boyle-muted);
}

.boyle-close-btn svg {
  width: 14px;
  height: 14px;
}

/* ---- Settings part: opens above the controls ---- */

.boyle-settings {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 220ms var(--boyle-ease-out);
}

.boyle-settings[data-open="true"] {
  grid-template-rows: 1fr;
}

.boyle-settings-inner {
  min-height: 0;
  overflow: hidden;
  padding: 0 22px;
  opacity: 0;
  transition: opacity 160ms ease;
}

.boyle-settings[data-open="true"] .boyle-settings-inner {
  max-height: max(120px, calc(100vh - 300px));
  overflow-y: auto;
  padding-top: 6px;
  padding-bottom: 14px;
  opacity: 1;
  scrollbar-width: thin;
}

.boyle-field-label,
.boyle-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 0 8px;
  color: var(--boyle-muted);
  font-size: 12px;
}

.boyle-section-head {
  margin-top: 12px;
}

.boyle-select-wrap {
  position: relative;
}

select {
  all: unset;
  box-sizing: border-box;
  display: block;
  width: 100%;
  height: 40px;
  padding: 0 36px 0 14px;
  overflow: hidden;
  border-radius: 14px;
  background: var(--boyle-surface);
  box-shadow: var(--boyle-pressed);
  color: var(--boyle-text);
  font-weight: 500;
  line-height: 40px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.boyle-select-chevron {
  position: absolute;
  top: 50%;
  right: 12px;
  display: inline-flex;
  color: var(--boyle-muted);
  transform: translateY(-50%);
  pointer-events: none;
}

.boyle-toggles {
  margin-top: 10px;
}

.boyle-setting-row {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 38px;
  cursor: pointer;
}

.boyle-setting-row.is-disabled {
  cursor: default;
  opacity: 0.45;
}

.boyle-setting-row input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}

.boyle-switch {
  position: relative;
  flex: none;
  width: 42px;
  height: 24px;
  border-radius: 12px;
  background: var(--boyle-surface);
  box-shadow: var(--boyle-pressed);
  transition: background-color 160ms ease;
}

.boyle-switch::after {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--boyle-key);
  box-shadow: 1px 2px 4px rgba(90, 100, 120, 0.45);
  content: "";
  transition: transform 180ms var(--boyle-ease-out);
}

.boyle-setting-row input:checked + .boyle-switch {
  background: var(--boyle-accent);
  box-shadow: inset 2px 2px 5px rgba(160, 50, 10, 0.4);
}

.boyle-setting-row input:checked + .boyle-switch::after {
  transform: translateX(18px);
}

.boyle-link-btn {
  padding: 2px 4px;
  border-radius: 6px;
  color: var(--boyle-accent-ink);
  font-weight: 500;
}

.boyle-swatches {
  display: flex;
  justify-content: space-between;
  padding: 7px;
  border-radius: 20px;
  background: var(--boyle-surface);
  box-shadow: var(--boyle-pressed);
}

.boyle-swatch {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 14px;
  transition: background-color 140ms ease, box-shadow 140ms ease;
}

.boyle-swatch::after {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--boyle-swatch-light) 50%, var(--boyle-swatch-strong) 50%);
  content: "";
}

.boyle-swatch[aria-checked="true"] {
  background: var(--boyle-key);
  box-shadow: var(--boyle-raised-sm);
}

.boyle-chips {
  display: flex;
  gap: 18px;
  margin: 12px 2px 0;
  color: var(--boyle-muted);
  font-size: 12px;
}

.boyle-chip {
  display: flex;
  align-items: center;
  gap: 7px;
}

.boyle-chip i {
  width: 12px;
  height: 12px;
  border-radius: 50%;
}

.boyle-wide-btn {
  display: flex;
  width: 100%;
  height: 40px;
  margin-top: 16px;
  border-radius: 14px;
  font-weight: 500;
}

.boyle-hint {
  margin: 12px 0 0;
  color: var(--boyle-muted);
  font-size: 12px;
}

/* ---- Body: how far, how long, transport ---- */

.boyle-body {
  padding: 0 22px 22px;
}

.boyle-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 68px;
}

.boyle-percent {
  flex: none;
  margin-left: -3px;
  font-size: 60px;
  font-weight: 250;
  letter-spacing: -0.055em;
  line-height: 1.1;
}

.boyle-percent small {
  margin-left: 0.12em;
  color: var(--boyle-muted);
  font-size: 0.4em;
  letter-spacing: 0;
}

.boyle-percent.is-text {
  margin-left: 0;
  font-size: 30px;
  letter-spacing: -0.03em;
}

.boyle-hero-side {
  display: flex;
  flex-direction: column;
  min-width: 0;
  text-align: right;
}

.boyle-time-left {
  font-size: 14px;
  font-weight: 500;
}

.boyle-status {
  color: var(--boyle-muted);
  font-size: 12px;
}

.boyle-unit-label {
  margin-bottom: 6px;
  overflow: hidden;
  color: var(--boyle-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.boyle-preview {
  max-height: 4.2em;
  margin-bottom: 8px;
  overflow: hidden;
  font-size: 12.5px;
}

.boyle-slider {
  --boyle-fill: 0%;
  display: block;
  width: 100%;
  height: 24px;
  margin: 4px 0 0;
  border-radius: 12px;
  background: transparent;
  appearance: none;
  cursor: pointer;
}

.boyle-slider:disabled {
  cursor: default;
  opacity: 0.5;
}

.boyle-slider::-webkit-slider-runnable-track {
  height: 12px;
  border-radius: 6px;
  background:
    linear-gradient(var(--boyle-accent), var(--boyle-accent)) 4px center / calc((100% - 8px) * var(--boyle-fill-n, 0)) 4px no-repeat,
    var(--boyle-surface);
  box-shadow: var(--boyle-pressed);
}

.boyle-slider::-webkit-slider-thumb {
  width: 22px;
  height: 22px;
  margin-top: -5px;
  border: 7px solid #f3f5f8;
  border-radius: 50%;
  background: var(--boyle-accent);
  box-shadow: 1px 3px 7px rgba(90, 100, 120, 0.5);
  appearance: none;
}

.boyle-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 16px;
}

.boyle-transport {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.boyle-rate-btn,
.boyle-settings-btn {
  width: 50px;
  height: 38px;
  border-radius: 19px;
}

.boyle-rate-btn {
  font-family: var(--boyle-mono);
  font-size: 12px;
  font-weight: 500;
}

.boyle-settings-btn,
.boyle-skip-btn {
  color: var(--boyle-muted);
}

.boyle-settings-btn.is-active {
  color: var(--boyle-accent-ink);
}

.boyle-skip-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  transition: color 120ms ease, transform 140ms var(--boyle-ease-out);
}

.boyle-skip-btn:active:not(:disabled) {
  transform: scale(0.92);
}

.boyle-settings-btn svg,
.boyle-skip-btn svg {
  width: 18px;
  height: 18px;
}

.boyle-play-btn {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  box-shadow: var(--boyle-raised);
  color: var(--boyle-accent);
}

.boyle-play-btn svg {
  width: 24px;
  height: 24px;
}

/* Audio is on its way: a ring turns around the button. */
.boyle-play-btn.is-loading::after {
  position: absolute;
  inset: 3px;
  border: 2px solid transparent;
  border-top-color: var(--boyle-accent);
  border-radius: 50%;
  content: "";
  animation: boyle-spin 700ms linear infinite;
}

@keyframes boyle-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (hover: hover) and (pointer: fine) {
  .boyle-close-btn:hover,
  .boyle-skip-btn:hover:not(:disabled),
  .boyle-settings-btn:hover:not(.is-active) {
    color: var(--boyle-text);
  }
}

/* ---- Toasts: stacked above the card ---- */

.boyle-toasts {
  position: absolute;
  right: 0;
  bottom: calc(100% + 10px);
  left: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}

.boyle-toast {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 12px 16px;
  border-radius: 18px;
  background: var(--boyle-panel);
  box-shadow: inset 1px 1px 1px #ffffff, 0 8px 22px rgba(40, 50, 70, 0.24);
  font-size: 12.5px;
  animation: boyle-toast-in 200ms var(--boyle-ease-out);
}

.boyle-toast-icon {
  display: inline-flex;
  flex: none;
  margin-top: 1px;
  color: var(--boyle-muted);
}

.boyle-toast--warn .boyle-toast-icon {
  color: var(--boyle-accent-ink);
}

.boyle-toast--error .boyle-toast-icon {
  color: var(--boyle-danger);
}

@keyframes boyle-toast-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
}
${REDUCED_MOTION_CSS}`;
}

/**
 * The "Resume reading?" banner: smaller than the player, with no drag handle
 * and no transport, so it reads as a light prompt.
 */
export function getResumeBannerStyles() {
  return `${BASE_CSS}
.boyle-resume-banner {
  width: 280px;
  padding: 18px 20px 20px;
}

.boyle-resume-banner-close {
  position: absolute;
  top: 12px;
  right: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  color: var(--boyle-muted);
}

.boyle-resume-banner-close:hover {
  color: var(--boyle-text);
}

.boyle-resume-banner-title {
  padding-right: 28px;
  font-size: 15px;
  font-weight: 500;
}

.boyle-resume-banner-preview {
  max-height: 4.2em;
  margin: 4px 0 16px;
  overflow: hidden;
  color: var(--boyle-muted);
  font-size: 12px;
}

.boyle-resume-banner-actions {
  display: flex;
  gap: 12px;
}

.boyle-btn {
  flex: 1;
  height: 38px;
  border-radius: 19px;
  font-weight: 500;
}

.boyle-btn--primary {
  color: var(--boyle-accent-ink);
}
${REDUCED_MOTION_CSS}`;
}

export default getWidgetStyles;
