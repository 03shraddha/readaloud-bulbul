/**
 * src/background/ads-menu.js
 *
 * The two "hide ads" switches in the right-click menu of the toolbar icon:
 * one for all sites, one for the site in the front tab. The hiding itself is
 * in src/content/ads/hide-ads.js, which reacts to the stored setting.
 */

import { getSettings } from '../shared/storage.js';
import { siteOf, isSiteListed, setSiteHidden } from '../shared/sites.js';
import { createLogger } from '../shared/logger.js';
import { updateSetting } from './persistence.js';

const log = createLogger('background:ads-menu');

const ALL = 'boyle-ads-all';
const SITE = 'boyle-ads-site';

/** Make the ticks and the site name match the settings and the front tab. */
async function syncMenu() {
  const [settings, [tab]] = await Promise.all([
    getSettings(),
    chrome.tabs.query({ active: true, lastFocusedWindow: true }),
  ]);
  const site = siteOf(tab?.url);
  await chrome.contextMenus.update(ALL, { checked: settings.hideAds });
  await chrome.contextMenus.update(SITE, {
    title: site ? `Hide ads on ${site}` : 'Hide ads on this site',
    checked: settings.hideAds && !!site && !isSiteListed(site, settings.adsAllowedSites),
    enabled: settings.hideAds && !!site,
  });
}

function sync() {
  syncMenu().catch((err) => log.debug('menu not updated', err?.message));
}

async function createMenu() {
  await chrome.contextMenus.removeAll();
  const base = { type: 'checkbox', contexts: ['action'] };
  chrome.contextMenus.create({ ...base, id: ALL, title: 'Hide ads on all sites', checked: true });
  chrome.contextMenus.create({ ...base, id: SITE, title: 'Hide ads on this site', checked: true }, sync);
}

async function handleClick(info, tab) {
  if (info.menuItemId === ALL) {
    await updateSetting('hideAds', info.checked);
  } else if (info.menuItemId === SITE) {
    const site = siteOf(tab?.url);
    if (!site) return;
    const { adsAllowedSites } = await getSettings();
    await updateSetting('adsAllowedSites', setSiteHidden(site, adsAllowedSites, info.checked));
  }
}

/** Must run in the first turn of the service worker. */
export function startAdsMenu() {
  if (!chrome.contextMenus) return;
  chrome.runtime.onInstalled.addListener(createMenu);
  chrome.runtime.onStartup.addListener(createMenu);
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    handleClick(info, tab).catch((err) => log.error('menu click failed', err));
  });
  chrome.tabs.onActivated.addListener(sync);
  chrome.windows.onFocusChanged.addListener(sync);
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (change.url && tab.active) sync();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes['ra.settings']) sync();
  });
}
