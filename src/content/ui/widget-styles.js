/**
 * src/content/ui/widget-styles.js
 *
 * CSS injected into the widget's own Shadow DOM root (#boyle-root, see
 * SHADOW_ROOT_ID). Fully self-contained visual identity: one purple
 * accent for the play button and active controls, no external fonts/assets, respects prefers-color-scheme and
 * prefers-reduced-motion. No Sarvam name/logo/wordmark/monogram anywhere.
 *
 * Also exports `getResumeBannerStyles()` for the small standalone
 * "Resume reading?" banner (its own Shadow DOM root, separate from the full
 * player widget — see widget.js `createResumeBanner`). It shares the same
 * color palette / `:host` variables so the two feel like one visual system
 * even though they never mount at the same time in the same tree.
 */

import { WIDGET_Z_INDEX } from '../../shared/constants.js';

const HOST_VARIABLES_CSS = `
  color-scheme: light dark;
  --boyle-accent: #4b2fa8;
  --boyle-accent-hover: #3f2792;
  --boyle-on-accent: #ffffff;
  --boyle-accent-soft: #efeafb;
  --boyle-accent-soft-hover: #e5def8;
  --boyle-track: #e3ddf3;
  --boyle-grad-from: #4b2fa8;
  --boyle-grad-to: #6a48d8;
  --boyle-bg: #ffffff;
  --boyle-bg-elevated: #f6f4fb;
  --boyle-text: #1f1b2e;
  --boyle-text-muted: #6b6880;
  --boyle-border: rgba(31, 27, 46, 0.1);
  --boyle-shadow: 0 12px 36px rgba(31, 27, 46, 0.16), 0 1px 2px rgba(31, 27, 46, 0.08);
  --boyle-danger: #d1483f;
  --boyle-warn: #b5730a;
  --boyle-info: #4b2fa8;
  --boyle-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
`;

const HOST_VARIABLES_DARK_CSS = `
  --boyle-accent: #b9a6ff;
  --boyle-accent-hover: #c8b9ff;
  --boyle-on-accent: #1d1733;
  --boyle-accent-soft: rgba(185, 166, 255, 0.14);
  --boyle-accent-soft-hover: rgba(185, 166, 255, 0.22);
  --boyle-track: rgba(185, 166, 255, 0.2);
  --boyle-grad-from: #6a48d8;
  --boyle-grad-to: #8c6cf0;
  --boyle-bg: #1d1b26;
  --boyle-bg-elevated: #282533;
  --boyle-text: #f1eff8;
  --boyle-text-muted: #a8a4ba;
  --boyle-border: rgba(255, 255, 255, 0.12);
  --boyle-shadow: 0 12px 36px rgba(0, 0, 0, 0.5), 0 1px 2px rgba(0, 0, 0, 0.4);
  --boyle-info: #b9a6ff;
`;

export function getWidgetStyles() {
  return `
:host {
  all: initial;
  position: fixed;
  z-index: ${WIDGET_Z_INDEX};
  top: auto;
  left: auto;
  right: 20px;
  bottom: 20px;
  display: block;
${HOST_VARIABLES_CSS}}

@media (prefers-color-scheme: dark) {
  :host {
${HOST_VARIABLES_DARK_CSS}  }
}

* {
  box-sizing: border-box;
}

[hidden] {
  display: none !important;
}

.boyle-widget {
  position: relative;
  width: 320px;
  max-width: calc(100vw - 24px);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  line-height: 1.4;
  color: var(--boyle-text);
  background: var(--boyle-bg);
  border: 1px solid var(--boyle-border);
  border-radius: 18px;
  box-shadow: var(--boyle-shadow);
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

button:focus-visible,
select:focus-visible,
.boyle-slider:focus-visible,
.boyle-setting-row input:focus-visible + .boyle-switch {
  outline: 2px solid var(--boyle-accent);
  outline-offset: 2px;
}

/* ---- Header (also the drag handle) ---- */

.boyle-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 10px 10px 16px;
  cursor: grab;
  touch-action: none;
}

.boyle-header:active {
  cursor: grabbing;
}

.boyle-mark {
  display: inline-flex;
  color: var(--boyle-accent);
}

.boyle-mark svg {
  width: 18px;
  height: 18px;
}

.boyle-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.005em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.boyle-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  color: var(--boyle-text-muted);
  transition: background-color 120ms ease, color 120ms ease, transform 140ms var(--boyle-ease-out);
}

.boyle-icon-btn:active:not(:disabled) {
  transform: scale(0.94);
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
  padding: 0 16px;
  opacity: 0;
  transition: opacity 160ms ease;
}

.boyle-settings[data-open="true"] .boyle-settings-inner {
  opacity: 1;
  overflow-y: auto;
  max-height: calc(100vh - 230px);
  padding-bottom: 14px;
  border-bottom: 1px solid var(--boyle-border);
}

.boyle-field-label {
  display: block;
  margin: 2px 0 6px;
  font-size: 13px;
  font-weight: 500;
}

.boyle-select-wrap {
  position: relative;
}

select {
  all: unset;
  box-sizing: border-box;
  display: block;
  width: 100%;
  height: 36px;
  padding: 0 34px 0 12px;
  border-radius: 10px;
  background: var(--boyle-bg-elevated);
  border: 1px solid var(--boyle-border);
  color: var(--boyle-text);
  font: inherit;
  font-weight: 500;
  line-height: 34px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.boyle-select-chevron {
  position: absolute;
  right: 10px;
  top: 50%;
  display: inline-flex;
  transform: translateY(-50%);
  color: var(--boyle-text-muted);
  pointer-events: none;
}

.boyle-toggles {
  margin-top: 8px;
}

.boyle-setting-row {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 32px;
  cursor: pointer;
}

.boyle-setting-row.is-disabled {
  cursor: default;
  opacity: 0.45;
}

.boyle-setting-row input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
  margin: 0;
  pointer-events: none;
}

.boyle-switch {
  position: relative;
  flex: 0 0 auto;
  width: 34px;
  height: 20px;
  border-radius: 999px;
  background: var(--boyle-track);
  transition: background-color 160ms ease;
}

.boyle-switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  transition: transform 160ms var(--boyle-ease-out);
}

.boyle-setting-row input:checked + .boyle-switch {
  background: var(--boyle-accent);
}

.boyle-setting-row input:checked + .boyle-switch::after {
  transform: translateX(14px);
}

.boyle-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 10px 0 8px;
  font-weight: 600;
}

.boyle-link-btn {
  padding: 2px 4px;
  border-radius: 6px;
  color: var(--boyle-accent);
  font-size: 12.5px;
  font-weight: 600;
}

.boyle-swatches {
  display: flex;
  justify-content: space-between;
  padding: 2px;
}

.boyle-swatch {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--boyle-swatch-light) 50%, var(--boyle-swatch-strong) 50%);
  box-shadow: 0 0 0 2px var(--boyle-bg), 0 0 0 3px transparent;
  transition: box-shadow 140ms ease, transform 140ms var(--boyle-ease-out);
}

.boyle-swatch[aria-checked="true"] {
  box-shadow: 0 0 0 2px var(--boyle-bg), 0 0 0 4px var(--boyle-accent);
}

.boyle-swatch:active {
  transform: scale(0.92);
}

.boyle-chips {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 10px;
}

.boyle-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 10px;
  border-radius: 10px;
  background: var(--boyle-bg-elevated);
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
}

.boyle-chip i {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px var(--boyle-border);
}

.boyle-wide-btn {
  display: block;
  width: 100%;
  height: 36px;
  margin-top: 12px;
  border-radius: 10px;
  background: var(--boyle-accent-soft);
  color: var(--boyle-accent);
  font-weight: 600;
  line-height: 36px;
  text-align: center;
  transition: background-color 120ms ease, transform 140ms var(--boyle-ease-out);
}

.boyle-wide-btn:active:not(:disabled) {
  transform: scale(0.98);
}

.boyle-hint {
  margin: 8px 0 0;
  color: var(--boyle-text-muted);
  font-size: 12px;
}

/* ---- Body: progress and transport ---- */

.boyle-body {
  padding: 4px 16px 14px;
}

.boyle-settings[data-open="true"] + .boyle-body {
  padding-top: 12px;
}

.boyle-unit-label {
  margin-bottom: 6px;
  color: var(--boyle-text-muted);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.boyle-preview {
  max-height: 4.2em;
  margin-bottom: 8px;
  overflow: hidden;
  color: var(--boyle-text);
  font-size: 12.5px;
}

.boyle-slider {
  -webkit-appearance: none;
  appearance: none;
  display: block;
  width: 100%;
  height: 16px;
  margin: 0;
  background: transparent;
  cursor: pointer;
  --boyle-fill: 0%;
}

.boyle-slider:disabled {
  cursor: default;
  opacity: 0.5;
}

.boyle-slider::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--boyle-accent) var(--boyle-fill),
    var(--boyle-track) var(--boyle-fill)
  );
}

.boyle-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 14px;
  height: 14px;
  margin-top: -5px;
  border-radius: 50%;
  background: var(--boyle-accent);
  box-shadow: 0 0 0 2px var(--boyle-bg);
  transition: transform 140ms var(--boyle-ease-out);
}

.boyle-slider:active::-webkit-slider-thumb {
  transform: scale(1.15);
}

.boyle-slider::-moz-range-track {
  height: 4px;
  border-radius: 999px;
  background: var(--boyle-track);
}

.boyle-slider::-moz-range-progress {
  height: 4px;
  border-radius: 999px;
  background: var(--boyle-accent);
}

.boyle-slider::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border: 0;
  border-radius: 50%;
  background: var(--boyle-accent);
}

.boyle-progress-labels {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 4px;
  min-height: 17px;
  color: var(--boyle-text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.boyle-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 10px;
}

.boyle-transport {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.boyle-rate-btn,
.boyle-settings-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 36px;
  border-radius: 12px;
  background: var(--boyle-accent-soft);
  color: var(--boyle-accent);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  transition: background-color 120ms ease, color 120ms ease, transform 140ms var(--boyle-ease-out);
}

.boyle-rate-btn:active,
.boyle-settings-btn:active {
  transform: scale(0.96);
}

.boyle-settings-btn.is-active {
  background: var(--boyle-accent);
  color: var(--boyle-on-accent);
}

.boyle-settings-btn svg {
  width: 18px;
  height: 18px;
}

.boyle-skip-btn {
  width: 36px;
  height: 36px;
  color: var(--boyle-text);
}

.boyle-skip-btn svg {
  width: 18px;
  height: 18px;
}

.boyle-play-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  border-radius: 50%;
  background: var(--boyle-accent);
  color: var(--boyle-on-accent);
  transition: background-color 120ms ease, transform 140ms var(--boyle-ease-out);
}

.boyle-play-btn svg {
  width: 20px;
  height: 20px;
}

.boyle-play-btn:active:not(:disabled) {
  transform: scale(0.95);
}

/* Audio is on its way: a ring turns around the button. */
.boyle-play-btn.is-loading::after {
  content: "";
  position: absolute;
  inset: -4px;
  border-radius: 50%;
  border: 2px solid transparent;
  border-top-color: var(--boyle-accent);
  animation: boyle-spin 700ms linear infinite;
}

@keyframes boyle-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (hover: hover) and (pointer: fine) {
  .boyle-icon-btn:hover:not(:disabled) {
    background: var(--boyle-accent-soft);
    color: var(--boyle-text);
  }
  .boyle-rate-btn:hover,
  .boyle-settings-btn:hover:not(.is-active),
  .boyle-wide-btn:hover:not(:disabled) {
    background: var(--boyle-accent-soft-hover);
  }
  .boyle-play-btn:hover:not(:disabled) {
    background: var(--boyle-accent-hover);
  }
  .boyle-swatch:hover {
    transform: scale(1.06);
  }
}

/* ---- Toasts: stacked above the card ---- */

.boyle-toasts {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 8px);
  display: flex;
  flex-direction: column;
  gap: 6px;
  pointer-events: none;
}

.boyle-toast {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 12px;
  background: var(--boyle-bg);
  border: 1px solid var(--boyle-border);
  box-shadow: var(--boyle-shadow);
  font-size: 12.5px;
  animation: boyle-toast-in 200ms var(--boyle-ease-out);
}

.boyle-toast-icon {
  display: inline-flex;
  flex: 0 0 auto;
  margin-top: 1px;
}

.boyle-toast--info .boyle-toast-icon {
  color: var(--boyle-info);
}

.boyle-toast--warn .boyle-toast-icon {
  color: var(--boyle-warn);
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

@media (prefers-reduced-motion: reduce) {
  .boyle-widget *,
  .boyle-widget *::after {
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
}

/**
 * Styles for the small standalone "Resume reading?" banner (its own Shadow
 * DOM root — see widget.js `createResumeBanner`). Deliberately NOT the
 * `.boyle-widget` card: smaller, no header/drag-handle/controls, so it
 * reads as a lightweight prompt rather than the full player.
 */
export function getResumeBannerStyles() {
  return `
:host {
  all: initial;
  position: fixed;
  z-index: ${WIDGET_Z_INDEX};
  top: auto;
  left: auto;
  right: 20px;
  bottom: 20px;
  display: block;
${HOST_VARIABLES_CSS}}

@media (prefers-color-scheme: dark) {
  :host {
${HOST_VARIABLES_DARK_CSS}  }
}

* {
  box-sizing: border-box;
}

.boyle-resume-banner {
  position: relative;
  width: 260px;
  max-width: calc(100vw - 24px);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  line-height: 1.4;
  color: var(--boyle-text);
  background: var(--boyle-bg);
  border: 1px solid var(--boyle-border);
  border-radius: 12px;
  box-shadow: var(--boyle-shadow);
  padding: 12px 14px;
  pointer-events: auto;
  user-select: none;
}

.boyle-resume-banner-close {
  all: unset;
  position: absolute;
  top: 8px;
  right: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  color: var(--boyle-text-muted);
  cursor: pointer;
}

.boyle-resume-banner-close:hover {
  background: var(--boyle-border);
  color: var(--boyle-text);
}

.boyle-resume-banner-close:focus-visible {
  outline: 2px solid var(--boyle-grad-from);
  outline-offset: 1px;
}

.boyle-resume-banner-title {
  font-weight: 600;
  font-size: 12.5px;
  padding-right: 20px;
  margin-bottom: 4px;
}

.boyle-resume-banner-preview {
  color: var(--boyle-text-muted);
  font-size: 12px;
  margin-bottom: 10px;
  max-height: 3.6em;
  overflow: hidden;
  text-overflow: ellipsis;
}

.boyle-resume-banner-actions {
  display: flex;
  gap: 8px;
}

.boyle-btn {
  all: unset;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 8px;
  text-align: center;
  flex: 1 1 auto;
}

.boyle-btn--primary {
  color: #fff;
  background: linear-gradient(135deg, var(--boyle-grad-from), var(--boyle-grad-to));
}

.boyle-btn--secondary {
  color: var(--boyle-text);
  background: transparent;
  border: 1px solid var(--boyle-border);
}

.boyle-btn:focus-visible {
  outline: 2px solid var(--boyle-grad-from);
  outline-offset: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .boyle-resume-banner * {
    transition: none !important;
    animation: none !important;
  }
}
`;
}

export default getWidgetStyles;
