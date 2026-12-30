/**
 * src/background/page-tools.js
 *
 * Adds a tool to web pages only while it is in use, so a page carries nothing
 * for a tool that is off. "Hide ads" and "Clean up YouTube" stay in the
 * manifest, because they are on from the start. The reader is added by
 * service-worker.js when you press play.
 */

import { createLogger } from '../shared/logger.js';

const log = createLogger('background:page-tools');
const PAGES = ['http://*/*', 'https://*/*'];

/** Each tool is on while `on(stored value)` is true. */
const TOOLS = [
  {
    area: 'sync',
    key: 'blockedDomains',
    on: (list) => list?.length > 0,
    script: { id: 'guard', js: ['src/focus/rules.js', 'src/focus/guard.js'], runAt: 'document_start' },
  },
  {
    area: 'local',
    key: 'watchTimer',
    on: Boolean,
    script: { id: 'timer', js: ['src/focus/timer.js'], runAt: 'document_end' },
  },
  {
    area: 'local',
    key: 'videoSpeed',
    on: (speed) => !!speed?.on,
    // The video can be in a frame.
    script: { id: 'speed', js: ['src/focus/speed.js'], runAt: 'document_start', allFrames: true, matchOriginAsFallback: true },
  },
];

/** Chrome adds scripts only to pages that load later. This covers the open ones. */
async function addToOpenTabs({ js = [], css = [], matches = PAGES, allFrames = false }) {
  const tabs = await chrome.tabs.query({ url: matches, discarded: false });
  await Promise.all(tabs.map(async ({ id: tabId }) => {
    const target = { tabId, allFrames };
    // Some pages, such as the Chrome Web Store, refuse them. Ignore those.
    if (css.length) await chrome.scripting.insertCSS({ target, files: css }).catch(() => {});
    if (js.length) await chrome.scripting.executeScript({ target, files: js }).catch(() => {});
  }));
}

async function syncTools() {
  const known = new Set((await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id));
  for (const { area, key, on, script } of TOOLS) {
    const wanted = on((await chrome.storage[area].get(key))[key]);
    if (wanted === known.has(script.id)) continue;
    if (wanted) {
      await chrome.scripting.registerContentScripts([{ ...script, matches: PAGES }]);
      await addToOpenTabs(script);
    } else {
      // The copy in an open page sees the same change and stops by itself.
      await chrome.scripting.unregisterContentScripts({ ids: [script.id] });
    }
  }
}

// One at a time, so two quick changes cannot register a tool twice.
let queue = Promise.resolve();
const sync = () => {
  queue = queue.then(syncTools).catch((err) => log.error('could not change the page tools', err));
  return queue;
};

/** Must run in the first turn of the service worker. */
export function startPageTools() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (TOOLS.some((tool) => tool.area === area && tool.key in changes)) sync();
  });
  chrome.runtime.onStartup.addListener(sync);
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== 'install' && reason !== 'update') return;
    sync(); // Chrome forgets the registered tools when an extension is updated or reloaded
    for (const { js, css, matches, all_frames: allFrames } of chrome.runtime.getManifest().content_scripts) {
      addToOpenTabs({ js, css, matches, allFrames });
    }
  });
}
