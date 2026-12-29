/**
 * src/popup/popup.js
 *
 * The menu under the toolbar icon. One row per tool. Each row has one quick
 * control, and a click on the row opens its other options. Only one row is
 * open at a time. To add a tool, add a <section class="tool"> and a render
 * function.
 *
 * The popup writes nothing itself: it sends messages, and the service worker
 * saves (shared_contracts §7).
 */

import { MSG, TARGET, makeEnvelope, safeSendRuntimeMessage } from '../shared/messages.js';
import { getSettings } from '../shared/storage.js';
import { SETTINGS_KEY } from '../shared/keys.js';
import { RATES, READING_VOICES } from '../shared/constants.js';
import { siteOf, isReadable, isSiteListed, setSiteHidden } from '../shared/sites.js';
import { formatTimeLeft } from '../shared/time-left.js';
import { ICONS } from '../content/ui/icons.js';

const REFRESH_MS = 1000;
const $ = (id) => document.getElementById(id);

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const site = siteOf(tab?.url);
const readable = isReadable(tab?.url);

const send = (type, payload = {}) =>
  safeSendRuntimeMessage(makeEnvelope(type, TARGET.BACKGROUND, null, { tabId: tab?.id, ...payload }));
const saveSetting = (key, value) => send(MSG.CONTROL_SET_OPTION, { key, value });

/** @type {import('../shared/types.js').Settings} */
let settings = await getSettings();
/** @type {import('../shared/types.js').PlaybackState|undefined} */
let playback;
/** True after Chrome refused to let Boyle run on this page. */
let refused = false;

const hasSession = () => !!playback && !['idle', 'stopped', 'error'].includes(playback.status);

// --- Rows -------------------------------------------------------------------

const rows = [...document.querySelectorAll('.row-main')];
for (const row of rows) {
  row.addEventListener('click', () => {
    const open = row.getAttribute('aria-expanded') !== 'true';
    for (const other of rows) {
      const show = other === row && open;
      other.setAttribute('aria-expanded', String(show));
      $(other.getAttribute('aria-controls')).hidden = !show;
    }
  });
}

// --- Read aloud -------------------------------------------------------------

function fillVoices(speaker) {
  const known = READING_VOICES.some((v) => v.id === speaker);
  const voices = known ? READING_VOICES : [{ id: speaker, label: speaker }, ...READING_VOICES];
  $('speaker').replaceChildren(...voices.map((v) => new Option(v.label, v.id)));
  $('speaker').value = speaker;
}

for (const rate of RATES) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'rate';
  input.value = String(rate);
  input.ariaLabel = `${rate} times`;
  input.addEventListener('change', () => {
    showRate(rate);
    if (hasSession()) send(MSG.CONTROL_SET_RATE, { rate });
    else saveSetting('rate', rate);
  });
  label.append(input, String(rate));
  $('rates').append(label);
}

/** Move the raised thumb to the speed in use. */
function showRate(rate) {
  const index = RATES.indexOf(rate);
  $('rates').style.setProperty('--index', index);
  $('rates').classList.toggle('no-match', index < 0);
  for (const input of $('rates').querySelectorAll('input')) input.checked = Number(input.value) === rate;
}

function readStateText() {
  if (!readable) return 'Open a web page first';
  if (refused) return 'Boyle cannot read this page';
  if (!hasSession()) return 'Ready';
  const left = formatTimeLeft(playback.secondsLeft);
  const word = { playing: 'Playing', paused: 'Paused' }[playback.status] || 'Loading';
  return left ? `${word}, ${left.charAt(0).toLowerCase()}${left.slice(1)}` : word;
}

function renderRead() {
  const busy = hasSession() && playback.status !== 'paused';
  const label = busy ? 'Pause' : hasSession() ? 'Continue reading' : 'Read this page';
  $('readState').textContent = readStateText();
  if ($('readBtn').ariaLabel !== label || !$('readBtn').firstChild) {
    $('readBtn').ariaLabel = label;
    $('readBtn').title = label;
    $('readBtn').innerHTML = busy ? ICONS.pause : ICONS.play;
  }
  $('readBtn').disabled = !readable;
  $('readState').classList.toggle('is-live', playback?.status === 'playing');
}

async function refreshPlayback() {
  playback = await send(MSG.REQUEST_STATE);
  renderRead();
}

$('readBtn').addEventListener('click', async () => {
  const starting = !hasSession();
  const reply = await send(MSG.TOGGLE_READING);
  refused = reply?.ok === false;
  // The player opens on the page, so get out of its way.
  if (starting && !refused) window.close();
  else refreshPlayback();
});

$('speaker').addEventListener('change', () => saveSetting('speaker', $('speaker').value));

async function showShortcut() {
  const command = (await chrome.commands.getAll()).find((c) => c.name === 'toggle-reading');
  $('shortcut').textContent = command?.shortcut || '';
  $('shortcutLine').hidden = !command?.shortcut;
}

// --- Hide ads ---------------------------------------------------------------

function renderAds() {
  const { hideAds, adsAllowedSites } = settings;
  const on = hideAds && !!site && !isSiteListed(site, adsAllowedSites);
  $('adsSite').checked = on;
  $('adsSite').disabled = !hideAds || !site;
  $('adsAll').checked = hideAds;
  if (!hideAds) $('adsState').textContent = 'Off on all sites';
  else if (!site) $('adsState').textContent = 'On';
  else $('adsState').textContent = `${on ? 'On' : 'Off'} for ${site}`;
}

$('adsSite').addEventListener('change', () => {
  saveSetting('adsAllowedSites', setSiteHidden(site, settings.adsAllowedSites, $('adsSite').checked));
});

$('adsAll').addEventListener('change', () => saveSetting('hideAds', $('adsAll').checked));

// --- Start ------------------------------------------------------------------

function renderSettings() {
  showRate(settings.rate);
  fillVoices(settings.speaker);
  renderAds();
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes[SETTINGS_KEY]) return;
  settings = await getSettings();
  renderSettings();
});

$('settingsBtn').innerHTML = ICONS.sliders;
$('settingsBtn').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

renderSettings();
renderRead();
showShortcut();
refreshPlayback();
setInterval(refreshPlayback, REFRESH_MS);
