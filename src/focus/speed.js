/**
 * src/focus/speed.js
 *
 * "Speed up videos": plays every video and sound on the page at the speed
 * picked in the toolbar menu. It runs in frames too, for embedded players.
 *   local.videoSpeed  { on, rate }   one speed for all tabs, 0.1 to 5
 *
 * While it is off it changes nothing, so a site's own speed menu works.
 */

(() => {
  if (globalThis.__boyleSpeedAlive?.()) return;
  globalThis.__boyleSpeedAlive = () => Boolean(chrome.runtime?.id);

  const PLAYERS = "video, audio";
  const EVENTS = ["loadstart", "loadedmetadata", "durationchange", "play", "playing", "ratechange"];
  const SWEEP_MS = 1500;
  const MAX_FIXES = 8; // per second and player, so Boyle and a site cannot fight in a loop
  const GONE_CHECKS = 2;

  let rate = 1; // 1 means: leave the page alone
  let sweeper = null;
  let goneChecks = 0;
  const changed = new WeakSet(); // players that Boyle has set
  const fixes = new WeakMap();
  const watched = new WeakSet();
  const stop = new AbortController();

  // After Boyle is reloaded, the copy that was in the page stops here.
  const TAKEOVER = "boyle-speed-takeover";
  document.dispatchEvent(new Event(TAKEOVER));
  document.addEventListener(TAKEOVER, () => { stop.abort(); clearInterval(sweeper); }, { once: true });

  /** A call cannot be sped up, and a live stream that runs fast only stalls. */
  function canChange(player) {
    if (player.srcObject instanceof MediaStream) return false;
    return !(rate > 1 && player.duration >= 2 ** 30); // Infinity, or the number Twitch uses for live
  }

  function setRate(player, value) {
    if (player.playbackRate === value) return;
    try { player.playbackRate = value; } catch { /* the player refuses this speed */ }
  }

  function apply(player) {
    if (rate !== 1 && canChange(player)) {
      changed.add(player);
      setRate(player, rate);
    } else if (changed.has(player)) {
      changed.delete(player);
      setRate(player, 1);
    }
  }

  function onEvent({ type, target }) {
    if (!(target instanceof HTMLMediaElement)) return;
    if (type === "ratechange") {
      if (rate === 1 || target.playbackRate === rate) return;
      const now = Date.now();
      const seen = fixes.get(target);
      const recent = seen && now - seen.since < 1000 ? seen : { since: now, count: 0 };
      recent.count++;
      fixes.set(target, recent);
      if (recent.count > MAX_FIXES) return; // the next sweep tries again
    }
    apply(target);
  }

  function watch(root) {
    if (watched.has(root)) return;
    watched.add(root);
    // Media events do not bubble, but they can be caught on the way down.
    for (const type of EVENTS) root.addEventListener(type, onEvent, { capture: true, signal: stop.signal });
  }

  // Some sites, such as Reddit, keep the player inside a web component.
  function sweep(root = document) {
    watch(root);
    root.querySelectorAll(PLAYERS).forEach(apply);
    for (const el of root.querySelectorAll("*")) {
      if (!el.localName.includes("-")) continue;
      const inner = chrome.dom.openOrClosedShadowRoot(el);
      if (inner) sweep(inner);
    }
  }

  function tick() {
    if (chrome.runtime?.id) return sweep();
    if (++goneChecks < GONE_CHECKS) return;
    // Boyle was turned off or removed, and no new copy came: back to normal.
    clearInterval(sweeper);
    stop.abort();
    rate = 1;
    document.querySelectorAll(PLAYERS).forEach(apply);
  }

  function use(setting) {
    if (stop.signal.aborted) return;
    const next = setting?.on ? Number(setting.rate) : 1;
    const before = rate;
    rate = next >= 0.1 && next <= 5 ? next : 1;
    clearInterval(sweeper);
    if (rate !== 1 || before !== 1) sweep();
    if (rate !== 1) sweeper = setInterval(tick, SWEEP_MS);
  }

  const load = () => chrome.storage.local.get("videoSpeed").then((s) => use(s.videoSpeed)).catch(() => {});
  load();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.videoSpeed) use(changes.videoSpeed.newValue);
  });
  // A page that comes back from the back/forward cache can have missed a change.
  addEventListener("pageshow", (e) => { if (e.persisted) load(); }, { signal: stop.signal });
})();
