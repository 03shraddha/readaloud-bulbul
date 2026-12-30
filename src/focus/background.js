/**
 * src/focus/background.js
 *
 * The background half of "Block sites". Makes every change to the list, the
 * rules, the set hours and the lock-in, counts time spent, keeps the history,
 * and closes off tabs that are already open. guard.js handles pages as they load.
 *
 * Its messages carry `target: "focus"`, so the reader's listener in
 * service-worker.js ignores them, and this one ignores the reader's.
 */

import "./rules.js";

const {
  MAX_UNLOCK_MINUTES,
  FOREVER,
  PAUSE_PASS_MINUTES,
  TICK_SECONDS,
  MIN_WORDS,
  KEEP_DAYS,
  normalize,
  countWords,
  coveringDomains,
  getState,
  isOpenFor,
  isLocked,
  cleanRule,
  ruleFor,
  isLooserRule,
  dayKey,
  nextStart,
  isLooserSchedule,
  decide,
  blockPageUrl,
  clockTime,
} = globalThis.BoyleFocus;

const REBLOCK = "reblock:";
const HOURS   = "hours";

const handlers = {
  blockDomain, unlockHost, passPause, removeDomain, setRule, setSchedule, startLock, tick, logStop, clearHistory, leaveSite,
};

// Changes run one at a time, so two quick messages can't overwrite each other.
let queue = Promise.resolve();
function inTurn(job) {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
}

// ── Guards ─────────────────────────────────────────────────────────────────
function refuseIfLocked(state) {
  if (isLocked(state)) throw new Error(`You are locked in until ${clockTime(state.lockUntil)}`);
}
function requireWords(text) {
  if (countWords(text) < MIN_WORDS) throw new Error(`Write at least ${MIN_WORDS} words`);
}

// ── The list ───────────────────────────────────────────────────────────────
// Add a domain. If it is on the list but unlocked, end the unlock now.
async function blockDomain({ domain, rule }) {
  if (!domain) throw new Error("Type a website, such as x.com");
  const { blockedDomains, rules, unlocks } = await getState();
  const covering = coveringDomains(blockedDomains, domain);

  if (covering.length === 0) {
    const d = normalize(domain);
    await chrome.storage.sync.set({
      blockedDomains: [...blockedDomains, d],
      rules: { ...rules, [d]: cleanRule(rule) },
    });
  }
  await endUnlocks(unlocks, covering);
  await blockOpenTabs();
}

async function removeDomain({ domain, text }) {
  if (!domain) throw new Error("Type a website, such as x.com");
  const state = await getState();
  refuseIfLocked(state);
  requireWords(text);
  await endUnlocks(state.unlocks, [domain]);
  delete state.rules[domain];
  await chrome.storage.sync.set({
    blockedDomains: state.blockedDomains.filter((d) => d !== domain),
    rules: state.rules,
  });
  await addLog(domain, "remove", text);
}

async function setRule({ domain, rule, text }) {
  const state = await getState();
  if (!state.blockedDomains.includes(domain)) throw new Error("That website is not on your list");
  refuseIfLocked(state);
  const next = cleanRule(rule);
  if (isLooserRule(ruleFor(state, domain), next)) {
    requireWords(text);
    await addLog(domain, "change", text);
  }
  await chrome.storage.sync.set({ rules: { ...state.rules, [domain]: next } });
  await blockOpenTabs();
}

// ── Opening a site ─────────────────────────────────────────────────────────
async function endUnlocks(unlocks, domains) {
  for (const d of domains) {
    delete unlocks[d];
    await chrome.alarms.clear(REBLOCK + d);
  }
  await chrome.storage.local.set({ unlocks });
}

// openFor is a number of minutes, or "forever" for "until i block it".
async function open(state, host, openFor) {
  const until = openFor === "forever" ? FOREVER : Date.now() + openFor * 60 * 1000;
  for (const d of coveringDomains(state.blockedDomains, host)) {
    state.unlocks[d] = until;
    if (until === FOREVER) await chrome.alarms.clear(REBLOCK + d);
    else await chrome.alarms.create(REBLOCK + d, { when: until });
  }
  await chrome.storage.local.set({ unlocks: state.unlocks });
}

// Open a site for the time picked on the block screen. It stays on the list.
async function unlockHost({ host, text, openFor }) {
  if (!host) throw new Error("Type a website, such as x.com");
  const state = await getState();
  refuseIfLocked(state);
  requireWords(text);
  if (!isOpenFor(openFor)) throw new Error(`Pick a time from 1 to ${MAX_UNLOCK_MINUTES} minutes`);
  const domain = decide(state, host)?.domain;
  await open(state, host, openFor);
  await chrome.storage.local.set({ openFor });
  if (domain) await addLog(domain, "open", text);
}

// Open a "pause" site after the wait.
async function passPause({ host }) {
  const state = await getState();
  refuseIfLocked(state);
  const verdict = decide(state, host);
  if (!verdict) return;
  if (verdict.reason !== "pause") throw new Error("This website is blocked, not paused");
  await open(state, host, PAUSE_PASS_MINUTES);
  await addLog(verdict.domain, "open");
}

// ── Lock-in and hours ──────────────────────────────────────────────────────
async function startLock({ minutes }) {
  const state = await getState();
  refuseIfLocked(state);
  if (!(minutes >= 1 && minutes <= 240)) throw new Error("Pick a length up to 4 hours");
  if (state.blockedDomains.length === 0) throw new Error("Add a website to your list first");
  await endUnlocks(state.unlocks, Object.keys(state.unlocks));
  await chrome.storage.local.set({ lockUntil: Date.now() + minutes * 60 * 1000 });
  await blockOpenTabs();
}

async function setSchedule({ schedule, text }) {
  const state = await getState();
  refuseIfLocked(state);
  const next = { on: Boolean(schedule.on), days: schedule.days, from: schedule.from, to: schedule.to };
  if (next.on && next.days.length === 0) throw new Error("Pick at least one day");
  if (![next.from, next.to].every((t) => /^\d\d:\d\d$/.test(t))) throw new Error("Fill in both times");
  if (isLooserSchedule(state.schedule, next)) {
    requireWords(text);
    await addLog("set hours", "change", text);
  }
  await chrome.storage.sync.set({ schedule: next });
  await armHours();
  await blockOpenTabs();
}

// Wake up when the set hours begin, to block tabs that are open then.
async function armHours() {
  const { schedule } = await getState();
  const start = nextStart(schedule);
  if (start) await chrome.alarms.create(HOURS, { when: start.getTime() });
  else await chrome.alarms.clear(HOURS);
}

// ── Time spent and history ─────────────────────────────────────────────────
const lastTick = {};

// guard.js sends one of these every TICK_SECONDS while a listed site is on screen.
async function tick({ host }) {
  const state = await getState();
  const today = (state.usage[dayKey()] ||= {});
  for (const d of coveringDomains(state.blockedDomains, host)) {
    // Two windows on the same site count once.
    if (Date.now() - (lastTick[d] || 0) < (TICK_SECONDS - 1) * 1000) continue;
    lastTick[d] = Date.now();
    today[d] = (today[d] || 0) + TICK_SECONDS;
  }
  await chrome.storage.local.set({ usage: dropOldDays(state.usage) });
  if (["limit", "block", "lock"].includes(decide(state, host)?.reason)) await blockOpenTabs();
}

function dropOldDays(usage) {
  const oldest = dayKey(new Date(Date.now() - KEEP_DAYS * 86400000));
  return Object.fromEntries(Object.entries(usage).filter(([day]) => day >= oldest));
}

async function addLog(domain, kind, text = "") {
  const { log = [] } = await chrome.storage.local.get("log");
  const oldest = Date.now() - KEEP_DAYS * 86400000;
  const kept = log.filter((e) => e.t > oldest);
  kept.push({ t: Date.now(), domain, kind, text: text.trim().slice(0, 300) });
  await chrome.storage.local.set({ log: kept });
}

// The block page opened. Several tabs or a reload within a minute count once.
async function logStop({ host }) {
  const domain = decide(await getState(), host)?.domain;
  if (!domain) return;
  const { log = [] } = await chrome.storage.local.get("log");
  const recent = log.some((e) => e.kind === "stop" && e.domain === domain && Date.now() - e.t < 60000);
  if (!recent) await addLog(domain, "stop");
}

// Keeps today's minutes, because the daily limits need them.
async function clearHistory() {
  const { usage } = await getState();
  const today = dayKey();
  await chrome.storage.local.set({ log: [], usage: usage[today] ? { [today]: usage[today] } : {} });
}

// ── Tabs that are already open ─────────────────────────────────────────────
// Sends them to the block page. "Pause" sites are left alone once open.
async function blockOpenTabs() {
  const state = await getState();
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.all(
    tabs
      .filter((tab) => {
        const verdict = decide(state, new URL(tab.url).hostname);
        return verdict && verdict.reason !== "pause";
      })
      // The tab may close before the update runs. Ignore that error.
      .map((tab) => chrome.tabs.update(tab.id, { url: blockPageUrl(tab.url) }).catch(() => {}))
  );
}

// The timer ended. Go to the tab used last on another site, or open a new one.
async function leaveSite(message, { tab }) {
  const site = (t) => { try { return normalize(new URL(t.url || t.pendingUrl).hostname); } catch { return ""; } };
  const tabs = await chrome.tabs.query({ windowId: tab.windowId });
  const [last] = tabs
    .filter((t) => t.id !== tab.id && site(t) !== site(tab))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  if (last) await chrome.tabs.update(last.id, { active: true });
  else await chrome.tabs.create({ windowId: tab.windowId });
}

// Chrome adds content scripts only to pages that load later, so add them to the
// tabs that are already open. A script does nothing if a live copy is in the page.
async function addToOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"], discarded: false });
  const everywhere = {
    css: ["src/content/ads/ads.css"],
    js: ["src/focus/rules.js", "src/focus/guard.js", "src/focus/timer.js", "src/content/ads/hide-ads.js"],
  };
  const youtube = {
    css: ["src/focus/youtube/content.css"],
    js: ["src/focus/youtube/settings.js", "src/focus/youtube/content.js"],
  };
  // Some pages, such as the Chrome Web Store, refuse them. Ignore those.
  await Promise.all(tabs.map(async (tab) => {
    const target = { tabId: tab.id };
    const sets = /^https:\/\/(www|m)\.youtube\.com\//.test(tab.url) ? [everywhere, youtube] : [everywhere];
    for (const { css, js } of sets) {
      await chrome.scripting.insertCSS({ target, files: css }).catch(() => {});
      await chrome.scripting.executeScript({ target, files: js }).catch(() => {});
    }
  }));
}

// Chrome can drop alarms on restart, so set them again from storage.
async function restore() {
  const { unlocks } = await getState();
  for (const [d, until] of Object.entries(unlocks)) {
    if (until > Date.now() && until !== FOREVER) await chrome.alarms.create(REBLOCK + d, { when: until });
  }
  await armHours();
  await blockOpenTabs();
}

/** Must run in the first turn of the service worker. */
export function startFocus() {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.target !== "focus" || !Object.hasOwn(handlers, message.type)) return;
    inTurn(() => handlers[message.type](message, sender))
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true; // keep channel open for async response
  });

  chrome.alarms.onAlarm.addListener(async (alarm) => {
    await blockOpenTabs();
    if (alarm.name === HOURS) await armHours();
  });
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    restore();
    if (reason === "install" || reason === "update") addToOpenTabs();
  });
  chrome.runtime.onStartup.addListener(restore);

  // Covers changes that arrive from another computer through Chrome sync.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    if (changes.schedule) armHours();
    if (changes.blockedDomains || changes.rules || changes.schedule) blockOpenTabs();
  });
}
