/**
 * src/background/service-worker.js
 *
 * The extension's MV3 background service worker. Owns:
 *  - the reader's chrome.runtime.onMessage listener (filters on
 *    env.target === 'background', routes by env.type, and returns `true`
 *    ONLY for the messages that get a reply),
 *  - starting to read from the toolbar menu (src/popup) or the keyboard
 *    shortcut (send ACTIVATE to the tab; add the reader to it first if the
 *    page does not have it),
 *  - chrome.tabs.onRemoved / onUpdated (end sessions on navigation),
 *  - chrome.runtime.onSuspend (flush progress before the worker is killed).
 *
 * All actual orchestration logic lives in session.js / persistence.js /
 * offscreen-manager.js — this file is intentionally thin routing glue.
 */

import { MSG, TARGET, isForTarget, makeEnvelope } from '../shared/messages.js';
import { createLogger } from '../shared/logger.js';
import { startDebugTrail } from '../shared/debug-trail.js';
import * as session from './session.js';
import * as persistence from './persistence.js';
import * as offscreenManager from './offscreen-manager.js';
import { clearSavedAudio } from './audio-store.js';
import { startAdsMenu } from './ads-menu.js';
import { startPageTools } from './page-tools.js';
import { startFocus } from '../focus/background.js';
import { isReadable } from '../shared/sites.js';

const log = createLogger('background:sw');

// Keep the last log lines in chrome.storage.local so a failed read can be
// traced afterwards. See src/shared/debug-trail.js.
startDebugTrail('background');

// Warm the settings cache immediately; session.js/prefetch-queue.js read it
// synchronously afterwards.
persistence.loadSettingsCache();

startAdsMenu();

// "Block sites" and the timer. They have their own messages and storage.
startFocus();
startPageTools();

// ---------------------------------------------------------------------------
// The reader's chrome.runtime.onMessage listener
// ---------------------------------------------------------------------------

/**
 * @param {object} env - message envelope, see shared_contracts §2
 * @param {chrome.runtime.MessageSender} sender
 * @param {Function} sendResponse
 * @returns {boolean|undefined} true ONLY for REQUEST_STATE and
 *   TOGGLE_READING, to keep the sendResponse channel open for the reply.
 */
function handleMessage(env, sender, sendResponse) {
  if (!isForTarget(env, TARGET.BACKGROUND)) return undefined;

  // The toolbar menu names the tab it is about. A page speaks for its own tab.
  const tabId = env.payload?.tabId ?? sender?.tab?.id ?? null;
  if (env.type !== MSG.PLAYBACK_TICK) log.debug('msg', env.type, 'tab', tabId);

  switch (env.type) {
    // --- content -> background ---
    case MSG.START_READING:
      session.handleStartReading(env.payload, tabId, env.sessionId);
      return undefined;

    case MSG.APPEND_UNITS:
      session.handleAppendUnits(env.payload, env.sessionId, tabId);
      return undefined;

    case MSG.CONTROL_PLAY:
      session.handleControlPlay(env.sessionId, tabId);
      return undefined;

    case MSG.CONTROL_PAUSE:
      session.handleControlPause(env.sessionId, tabId);
      return undefined;

    case MSG.CONTROL_TOGGLE:
      session.handleControlToggle(env.sessionId, tabId);
      return undefined;

    case MSG.CONTROL_STOP:
      session.handleControlStop(env.sessionId, 'user-stop', tabId);
      return undefined;

    case MSG.CONTROL_SKIP:
      session.handleControlSkip(env.payload, env.sessionId, tabId);
      return undefined;

    case MSG.CONTROL_SEEK:
      session.handleControlSeek(env.payload, env.sessionId, tabId);
      return undefined;

    case MSG.CONTROL_SET_RATE:
      session.handleControlSetRate(env.payload, env.sessionId, tabId);
      return undefined;

    case MSG.CONTROL_SET_OPTION:
      // Save first: the session reads the new value from the settings cache.
      // The storage listener at the end of this file tells the session.
      persistence.updateSetting(env.payload?.key, env.payload?.value);
      if (env.payload?.key === 'saveAudio' && env.payload?.value === false) clearSavedAudio();
      return undefined;

    case MSG.REQUEST_STATE:
      session.getPlaybackStateFor(tabId).then(sendResponse);
      return true;

    case MSG.HIGHLIGHT_RESULT:
      session.handleHighlightResult(env.payload, env.sessionId, tabId);
      return undefined;

    // --- popup -> background ---
    case MSG.TOGGLE_READING:
      toggleReading(tabId).then((ok) => sendResponse({ ok }));
      return true;

    // --- offscreen -> background ---
    case MSG.OFFSCREEN_READY:
      offscreenManager.notifyOffscreenReady();
      return undefined;

    case MSG.SENTENCE_STARTED:
      session.handleSentenceStarted(env.payload, env.sessionId);
      return undefined;

    case MSG.SENTENCE_ENDED:
      session.handleSentenceEnded(env.payload, env.sessionId);
      return undefined;

    case MSG.PLAYBACK_TICK:
      session.handlePlaybackTick(env.payload, env.sessionId);
      return undefined;

    case MSG.QUEUE_DRAINED:
      session.handleQueueDrained(env.payload, env.sessionId);
      return undefined;

    case MSG.BUFFER_LOW:
      session.handleBufferLow(env.payload);
      return undefined;

    case MSG.PLAYBACK_ERROR:
      session.handlePlaybackError(env.payload);
      return undefined;

    default:
      log.debug('unhandled message type', env.type);
      return undefined;
  }
}

chrome.runtime.onMessage.addListener(handleMessage);

// ---------------------------------------------------------------------------
// Start reading -> ACTIVATE (with injection-and-retry fallback)
// ---------------------------------------------------------------------------

/**
 * Sends ACTIVATE to `tabId`, with a new sessionId. The reader is not in the
 * page until the first time, so a page that does not answer gets it first.
 * @param {number} tabId
 * @param {{autoPlay?: boolean}} [options] - autoPlay: start the audio as soon
 *   as the text is ready, instead of waiting for Play in the player
 * @returns {Promise<boolean>} false if Boyle cannot run on this page
 */
async function activateTab(tabId, { autoPlay = false } = {}) {
  const sessionId = session.prepareNewSession(tabId, { autoPlay });
  const envelope = makeEnvelope(MSG.ACTIVATE, TARGET.CONTENT, sessionId, { reason: 'toolbar' });

  log.info('activating tab', tabId, sessionId);
  try {
    await chrome.tabs.sendMessage(tabId, envelope).catch(async () => {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/loader.js'] });
      await chrome.tabs.sendMessage(tabId, envelope);
    });
    return true;
  } catch (err) {
    log.error('could not start the reader in the page', err);
    session.abortPendingSession(sessionId);
    return false;
  }
}

const EXTRACT_PATIENCE_MS = 8000;
let lastStartAt = 0;

/**
 * Play or pause the reading in a tab. Starts it if the tab has none.
 * @param {number|null} tabId
 * @returns {Promise<boolean>} false if Boyle cannot read this page
 */
async function toggleReading(tabId) {
  try {
    // Check first: starting here ends a reading in any other tab, and a
    // Chrome page can never start one.
    const tab = await chrome.tabs.get(tabId);
    if (!isReadable(tab.url)) return false;
    const { status, exhausted, totalSentences } = await session.getPlaybackStateFor(tabId);
    // While Boyle looks for the text, a second press changes nothing: the
    // audio starts by itself. After a while, the page must be stuck: retry.
    const stuck = status === 'extracting' && Date.now() - lastStartAt > EXTRACT_PATIENCE_MS;
    // No text the last time: the page can have loaded some since.
    const empty = status !== 'extracting' && exhausted && totalSentences === 0;
    if (stuck || empty || ['idle', 'stopped', 'error'].includes(status)) {
      lastStartAt = Date.now();
      return await activateTab(tabId, { autoPlay: true });
    }
    if (status !== 'extracting') await session.handleControlToggle(null, tabId);
    return true;
  } catch (err) {
    log.error('toggleReading failed', err);
    return false;
  }
}

chrome.commands?.onCommand.addListener((command, tab) => {
  if (command === 'toggle-reading') toggleReading(tab?.id ?? null);
});

// ---------------------------------------------------------------------------
// Tab lifecycle: end sessions on navigation/close
// ---------------------------------------------------------------------------

chrome.tabs.onRemoved.addListener((tabId) => {
  session.endSessionForTab(tabId, 'navigation');
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // A new document invalidates the session that was reading the old one. But
  // Chrome sends this same event when a page only rewrites its own address
  // (archive.is adds #selection-... on each click). Ask the page: if it still
  // holds the session, the text is still there and the reading goes on. A
  // move to another view in the same document is handled in main.js.
  // A reload has no new address, so look once more when the page is complete.
  if (changeInfo.status === 'loading' && changeInfo.url) session.endSessionIfPageGone(tabId);
  else if (changeInfo.status === 'complete') session.endSessionIfPageGone(tabId, { keepStarting: true });
});

// ---------------------------------------------------------------------------
// Service worker suspend: flush progress immediately
// ---------------------------------------------------------------------------

chrome.runtime.onSuspend.addListener(() => {
  session.flushActiveSessionProgress();
});

// A setting can change from the player or from the options page. Both write
// storage, so one listener here covers both. A new voice makes the session
// build its audio again; "Prepare audio on open" set to on starts the fetch.
try {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    const change = changes['ra.settings'];
    if (!change || !change.newValue) return;
    const before = change.oldValue || {};
    for (const key of ['speaker', 'prepareAudio']) {
      if (before[key] !== change.newValue[key]) {
        // Let persistence refresh its cache first.
        setTimeout(() => session.handleSettingChanged(key), 0);
      }
    }
  });
} catch {
  /* storage events are not available: the setting applies on the next read */
}
