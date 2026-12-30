/**
 * src/focus/youtube/content.js
 *
 * Applies the "Clean up YouTube" settings to a YouTube page. It sets one
 * attribute per setting on <html> (content.css does the hiding), sends Shorts
 * and other hidden pages somewhere useful, and turns off autoplay.
 */

(() => {
  if (globalThis.__boyleYouTubeAlive?.()) return;
  globalThis.__boyleYouTubeAlive = () => Boolean(chrome.runtime?.id);

  // When Boyle is reloaded, a copy of this file that is cut off from Boyle stays in the tab.
  // The new copy tells it to stop. If no new copy comes, Boyle was turned off or removed, and
  // the old copy puts the page back.
  const TAKEOVER = "boyle-yt-takeover";
  document.dispatchEvent(new Event(TAKEOVER));
  const stop = new AbortController();
  document.addEventListener(TAKEOVER, () => stop.abort(), { once: true });
  const ORPHAN_WAIT_MS = 3000;
  let orphanSince = 0;

  /** True while this copy may change the page. */
  function isCurrent() {
    if (stop.signal.aborted) return false;
    if (chrome.runtime?.id) return true;
    orphanSince ||= Date.now();
    if (Date.now() - orphanSince > ORPHAN_WAIT_MS) {
      stop.abort();
      settings = { yt_on: false };
      applyAttributes();
    }
    return false;
  }

  const { DEFAULTS, KEYS } = globalThis.BoyleYouTube;

  const root = document.documentElement;
  let settings = Object.assign({}, DEFAULTS);
  let loaded = false; // until then the defaults must not send anyone away from a page

  // ---------- apply settings as attributes ----------
  function applyAttributes() {
    KEYS.forEach((key) => {
      if (settings.yt_on && settings[key]) root.setAttribute("boyle-yt-" + key, "");
      else root.removeAttribute("boyle-yt-" + key);
    });
    root.toggleAttribute("boyle-yt-on", !!settings.yt_on);
  }

  // ---------- routing ----------
  function targetFor(loc) {
    if (!loaded || !settings.yt_on) return null;
    const path = loc.pathname;
    const shortsMatch = path.match(/^\/shorts\/([\w-]{6,})/);
    // With Shorts hidden the Shorts player would render blank, so send the visitor somewhere useful.
    if (shortsMatch && settings.shorts) return settings.shorts_page ? "/watch?v=" + shortsMatch[1] : "/";
    if ((path === "/shorts" || path === "/shorts/") && settings.shorts) return "/";
    if (path === "/" && settings.feed && settings.redirect_home && !settings.subs) return "/feed/subscriptions";
    if (settings.subs && path.startsWith("/feed/subscriptions")) return "/";
    if (settings.trending && /^\/feed\/(trending|explore|hype)/.test(path)) return "/";
    return null;
  }

  function route() {
    if (!isCurrent()) return;
    const target = targetFor(location);
    if (target && target !== location.pathname + location.search) location.replace(target);
  }

  // ---------- Shorts filter chip (text only, so CSS cannot match it) ----------
  function tagShortsChips() {
    document.querySelectorAll("yt-chip-cloud-chip-renderer, chip-shape").forEach((chip) => {
      const isShorts = chip.textContent.trim() === "Shorts";
      if (isShorts && !chip.hasAttribute("boyle-yt-shorts-chip")) chip.setAttribute("boyle-yt-shorts-chip", "");
    });
  }

  // ---------- notification count in the tab title ----------
  const COUNT = /^\(\d+\)\s+/;
  function cleanTitle() {
    if (settings.yt_on && settings.notifs && COUNT.test(document.title)) {
      document.title = document.title.replace(COUNT, "");
    }
  }

  // ---------- autoplay ----------
  function switchOffAutoplay() {
    if (!settings.yt_on || !settings.autoplay) return;
    const btn = document.querySelector(".ytp-autonav-toggle-button[aria-checked='true']");
    if (btn) btn.click();
    const mobile = document.querySelector(".ytm-autonav-toggle-button-container[aria-pressed='true']");
    if (mobile) mobile.click();
  }

  // ---------- page events ----------
  function onNavigate() {
    if (!isCurrent()) return;
    route();
    tagShortsChips();
    cleanTitle();
    switchOffAutoplay();
  }
  window.addEventListener("yt-navigate-start", route, { capture: true, signal: stop.signal });
  window.addEventListener("yt-navigate-finish", onNavigate, { capture: true, signal: stop.signal });
  window.addEventListener("yt-page-data-updated", onNavigate, { capture: true, signal: stop.signal });
  window.addEventListener("popstate", route, { signal: stop.signal });
  // Safety net for navigations that fire no YouTube event, and for parts of the page that
  // YouTube adds late, such as the autoplay switch.
  let lastHref = location.href;
  const timer = setInterval(() => {
    if (stop.signal.aborted) return clearInterval(timer);
    if (!isCurrent()) return;
    if (location.href !== lastHref) { lastHref = location.href; route(); }
    tagShortsChips();
    cleanTitle();
    switchOffAutoplay();
  }, 700);

  // ---------- settings load and live updates ----------
  async function load() {
    if (!isCurrent()) return;
    const stored = await chrome.storage.sync.get(null).catch(() => null);
    if (!stored || !isCurrent()) return;
    const next = Object.assign({}, DEFAULTS, stored);
    const changed = KEYS.concat("yt_on").some((key) => next[key] !== settings[key]);
    settings = next;
    const first = !loaded;
    loaded = true;
    if (!changed && !first) return;
    applyAttributes();
    if (!first) window.dispatchEvent(new Event("resize")); // the player measures itself again
    route();
    switchOffAutoplay();
  }
  load();
  chrome.storage.onChanged.addListener((changes, area) => { if (area === "sync") load(); });
  // A tab can miss a change while it sleeps or sits behind the Back button. Look again on return.
  window.addEventListener("pageshow", (e) => { if (e.persisted) load(); }, { signal: stop.signal });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); }, { signal: stop.signal });

  // Defaults apply right away, before the stored values arrive, so nothing flashes.
  applyAttributes();
})();
