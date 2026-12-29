/**
 * src/focus/youtube/store.js
 *
 * Reads and saves the "Clean up YouTube" settings for the toolbar menu and the
 * settings page. Load settings.js with a script tag first.
 */

const { SETTINGS, DEFAULTS } = globalThis.BoyleYouTube;
export { SETTINGS, DEFAULTS };

/** @returns {Promise<Record<string, boolean>>} */
export async function loadYouTube() {
  return { ...DEFAULTS, ...(await chrome.storage.sync.get(Object.keys(DEFAULTS))) };
}

export const saveYouTube = (patch) => chrome.storage.sync.set(patch);

/** Call `fn` when a YouTube setting changes, here or on another page. */
export function onYouTubeChange(fn) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && Object.keys(changes).some((key) => key in DEFAULTS)) fn();
  });
}

/** True if the setting can be changed: a setting inside another needs it on. */
export const isAvailable = (values, setting) => values.yt_on && (!setting.parent || values[setting.parent]);

/** A row with a name and a switch. */
export function makeRow(setting, name, className) {
  const label = document.createElement('label');
  label.className = className;
  const text = document.createElement('span');
  text.textContent = name;
  const input = document.createElement('input');
  Object.assign(input, { type: 'checkbox', role: 'switch', className: 'switch' });
  input.addEventListener('change', () => saveYouTube({ [setting.key]: input.checked }));
  label.append(text, input);
  return { label, text, input };
}
