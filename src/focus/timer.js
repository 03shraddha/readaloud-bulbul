/**
 * src/focus/timer.js
 *
 * The timer that stays on top of every website. The toolbar menu starts it.
 * It is one value in local storage, so every tab shows the same countdown, and
 * it survives a reload or the next page:
 *   local.watchTimer    { minutes, endsAt }   running
 *                       { minutes, left }     paused, with <ms> left
 *   local.watchTimerAt  { x, y }              where you dragged it, 0 to 1
 *   local.watchMinutes  <minutes>             the last choice in the menu
 *
 * At zero it offers to change tabs. On YouTube it also pauses the video. Other
 * sites keep playing, because a video there can be a call.
 */

(() => {
  if (globalThis.__boyleTimerAlive?.()) return;
  globalThis.__boyleTimerAlive = () => Boolean(chrome.runtime?.id);

  if (!(document.documentElement instanceof HTMLHtmlElement)) return; // a raw XML or SVG file

  const onYouTube = /(^|\.)youtube\.com$/.test(location.hostname);
  const MINUTE = 60 * 1000;
  const FORGET_AFTER = 60 * MINUTE; // a timer that ended this long ago shows nothing
  const EDGE = 16;                  // smallest gap to the edge of the window
  const FIRST_SPOT = { x: 1, y: 0.09 };

  const CSS = `
    :host, * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .timer, .done {
      background: var(--boyle-panel); color: var(--boyle-text);
      /* The page behind can have any color, so only a dark shadow falls on it. */
      box-shadow: inset 1px 1px 1px #fff, 0 14px 34px rgba(40, 50, 70, 0.28), 0 2px 6px rgba(40, 50, 70, 0.18);
      font-family: var(--boyle-sans); -webkit-font-smoothing: antialiased;
    }
    .timer {
      position: relative; display: flex; align-items: center; gap: 8px; overflow: hidden;
      padding: 10px 12px 10px 26px; border-radius: 999px;
      font-size: 40px; font-weight: 300; letter-spacing: -0.045em; line-height: 1.1;
      cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none;
    }
    .timer.dragging { cursor: grabbing; }
    .fill { position: absolute; inset: 0; background: rgba(255, 116, 64, 0.2); transform-origin: left; transition: background 0.2s ease; }
    .timer.last .fill { background: rgba(255, 116, 64, 0.5); }
    .timer.paused .fill { background: rgba(150, 162, 184, 0.3); }
    .time { position: relative; margin-right: 8px; font-variant-numeric: tabular-nums; }
    button {
      border: 0; background: var(--boyle-key); box-shadow: 1px 2px 5px rgba(110, 122, 145, 0.5);
      color: var(--boyle-text); font: 500 14px/1.3 var(--boyle-sans); cursor: pointer;
      transition: transform 140ms var(--boyle-ease-out), color 140ms ease;
    }
    button:active { transform: scale(0.97); }
    button:focus-visible { outline: 2px solid var(--boyle-accent-ink); outline-offset: 2px; }
    .icon { position: relative; display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border-radius: 50%; color: var(--boyle-muted); }
    svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
    .done {
      width: 292px; padding: 22px; border-radius: 28px; font-size: 14px; line-height: 1.45;
      transition: opacity 0.2s ease, transform 0.25s var(--boyle-ease-out);
    }
    @starting-style { .done { opacity: 0; transform: scale(0.96); } }
    .done p { margin: 0 0 18px; color: var(--boyle-muted); }
    .done strong { display: block; margin-bottom: 4px; color: var(--boyle-text); font-size: 30px; font-weight: 300; letter-spacing: -0.045em; line-height: 1.1; }
    .done button { height: 42px; padding: 0 16px; border-radius: 21px; }
    .main { width: 100%; }
    .done .main { color: var(--boyle-accent-ink); }
    .row { display: flex; justify-content: space-between; margin-top: 8px; }
    .done .row button { padding: 0 6px; background: none; box-shadow: none; color: var(--boyle-muted); }
    @media (hover: hover) and (pointer: fine) {
      .icon:hover, .done .row button:hover { color: var(--boyle-text); }
    }
    @media (prefers-reduced-motion: reduce) { .done, button { transition-property: opacity, color; } }
  `;

  const ICONS = {
    pause: ["M9 5v14", "M15 5v14"],
    play:  ["M8 5l11 7-11 7z"],
    close: ["M6 6l12 12", "M18 6L6 18"],
  };

  // YouTube refuses HTML strings, so every node is built by hand.
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function setIcon(button, name, label) {
    if (button.dataset.icon === name) return;
    button.dataset.icon = name;
    button.title = label;
    button.setAttribute("aria-label", label);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    for (const d of ICONS[name]) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    button.replaceChildren(svg);
  }

  // ── The overlay ───────────────────────────────────────────────────────────
  // A manual popover sits in the browser's top layer, above a full screen video too.
  const host = el("div");
  host.id = "boyle-timer";
  host.popover = "manual";
  host.style.cssText = "position:fixed;inset:auto;margin:0;padding:0;border:0;background:none;overflow:visible;width:auto;height:auto;";
  const root = host.attachShadow({ mode: "open" });

  const pill   = el("div", "timer");
  const fill   = el("span", "fill");
  const time   = el("span", "time");
  const toggle = el("button", "icon");
  const close  = el("button", "icon");
  time.setAttribute("role", "timer");
  setIcon(close, "close", "Stop the timer");
  pill.append(fill, time, toggle, close);

  const done    = el("div", "done");
  const message = el("p");
  const title   = el("strong", "", "Time's up");
  const detail  = el("span");
  const leave   = el("button", "main", "Change tab");
  const row     = el("div", "row");
  const more    = el("button", "", "5 more minutes");
  const stay    = el("button", "", "Close");
  done.setAttribute("role", "alert");
  message.append(title, detail);
  row.append(more, stay);
  done.append(message, leave, row);

  const style = el("style");
  root.append(style, pill, done);

  // The look and the fonts load with the first timer on the page, not before.
  let look = null;
  let ready = false;
  function loadLook() {
    look ||= Promise.all([
      import(chrome.runtime.getURL("src/shared/theme.js")),
      import(chrome.runtime.getURL("src/content/ui/fonts.js")),
    ]).then(([{ THEME_VARS }, { loadFonts }]) => {
      style.textContent = `:host { all: initial; color-scheme: light; ${THEME_VARS} }` + CSS;
      return loadFonts();
    }).catch(() => {}).then(() => { ready = true; render(); if (host.isConnected) place(); });
  }

  // ── State ─────────────────────────────────────────────────────────────────
  let timer = null;
  let ticker = null; // runs only while there is a timer
  let spot = FIRST_SPOT;
  let sawItRun = 0; // endsAt of the countdown this page has shown

  const save = (next) => chrome.storage.local.set({ watchTimer: next });
  const stop = () => chrome.storage.local.remove("watchTimer");
  const start = (minutes) => save({ minutes, endsAt: Date.now() + minutes * MINUTE });

  function clock(ms) {
    const s = Math.ceil(ms / 1000);
    const two = (n) => String(n).padStart(2, "0");
    const h = Math.floor(s / 3600);
    const m = Math.floor(s / 60) % 60;
    return (h ? h + ":" + two(m) : m) + ":" + two(s % 60);
  }

  function place() {
    const roomX = Math.max(0, innerWidth - host.offsetWidth - 2 * EDGE);
    const roomY = Math.max(0, innerHeight - host.offsetHeight - 2 * EDGE);
    host.style.left = EDGE + spot.x * roomX + "px";
    host.style.top = EDGE + spot.y * roomY + "px";
  }

  // Chrome ignores clicks outside the full screen element, so the timer moves into it.
  function show() {
    const full = document.fullscreenElement;
    const home = full && !full.matches("video, iframe") ? full : document.documentElement;
    if (host.parentNode !== home) home.append(host);
    if (!host.matches(":popover-open")) host.showPopover();
  }

  function setTimer(next) {
    timer = next || null;
    clearInterval(ticker);
    if (timer) ticker = setInterval(render, 250);
    render();
  }

  function render() {
    if (!chrome.runtime?.id) { // the extension was reloaded
      clearInterval(ticker);
      host.remove();
      return;
    }
    if (document.hidden && !onYouTube) return; // drawn when you come back to the tab
    const paused = timer?.left !== undefined;
    const left = !timer ? 0 : paused ? timer.left : timer.endsAt - Date.now();
    if (!timer || left < -FORGET_AFTER) {
      if (host.isConnected) host.remove();
      return;
    }

    if (!ready) return loadLook();

    const over = left <= 0;
    const changed = !host.isConnected || done.hidden === over;
    pill.hidden = over;
    done.hidden = !over;
    if (over) {
      detail.textContent = `Your ${timer.minutes} ${timer.minutes === 1 ? "minute is" : "minutes are"} over.`;
      if (sawItRun === timer.endsAt) {
        sawItRun = 0;
        if (onYouTube) document.querySelectorAll("video").forEach((v) => v.pause());
      }
    } else {
      if (!paused) sawItRun = timer.endsAt;
      time.textContent = clock(left);
      fill.style.transform = `scaleX(${Math.min(1, left / (timer.minutes * MINUTE))})`;
      pill.classList.toggle("paused", paused);
      pill.classList.toggle("last", left <= MINUTE);
      setIcon(toggle, paused ? "play" : "pause", paused ? "Resume the timer" : "Pause the timer");
    }
    show();
    if (changed) place();
  }

  // ── Buttons ───────────────────────────────────────────────────────────────
  toggle.addEventListener("click", () => {
    if (!timer) return;
    if (timer.left !== undefined) save({ minutes: timer.minutes, endsAt: Date.now() + timer.left });
    else save({ minutes: timer.minutes, left: Math.max(1, timer.endsAt - Date.now()) });
  });
  close.addEventListener("click", stop);
  stay.addEventListener("click", stop);
  more.addEventListener("click", () => start(5));
  leave.addEventListener("click", async () => {
    await stop();
    chrome.runtime.sendMessage({ target: "focus", type: "leaveSite" });
  });

  // Keep clicks and keys here, so YouTube's shortcuts don't also act on them,
  // and leave the focus on the video after a mouse click.
  for (const type of ["keydown", "keyup", "keypress", "click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup"]) {
    host.addEventListener(type, (e) => e.stopPropagation());
  }
  root.addEventListener("mousedown", (e) => e.preventDefault());

  // ── Drag ──────────────────────────────────────────────────────────────────
  let grab = null;
  pill.addEventListener("pointerdown", (e) => {
    if (grab || e.button !== 0 || e.target.closest("button")) return;
    const box = host.getBoundingClientRect();
    grab = { id: e.pointerId, x: e.clientX - box.left, y: e.clientY - box.top };
    pill.setPointerCapture(e.pointerId);
    pill.classList.add("dragging");
  });
  pill.addEventListener("pointermove", (e) => {
    if (e.pointerId !== grab?.id) return;
    const part = (at, size, room) => Math.min(1, Math.max(0, (at - EDGE) / Math.max(1, room - size - 2 * EDGE)));
    spot = {
      x: part(e.clientX - grab.x, host.offsetWidth, innerWidth),
      y: part(e.clientY - grab.y, host.offsetHeight, innerHeight),
    };
    place();
  });
  const drop = (e) => {
    if (e.pointerId !== grab?.id) return;
    grab = null;
    pill.classList.remove("dragging");
    chrome.storage.local.set({ watchTimerAt: spot });
  };
  pill.addEventListener("pointerup", drop);
  pill.addEventListener("pointercancel", drop);

  // ── Page events ───────────────────────────────────────────────────────────
  addEventListener("resize", () => { if (host.isConnected) place(); });
  document.addEventListener("fullscreenchange", () => {
    if (!host.isConnected) return;
    // Open it again, so it goes above the element that just went full screen.
    if (host.matches(":popover-open")) host.hidePopover();
    show();
    place();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.watchTimerAt && !grab) { spot = changes.watchTimerAt.newValue || FIRST_SPOT; place(); }
    if (changes.watchTimer) setTimer(changes.watchTimer.newValue);
  });
  document.addEventListener("visibilitychange", render);
  chrome.storage.local.get(["watchTimer", "watchTimerAt"]).then((stored) => {
    spot = stored.watchTimerAt || FIRST_SPOT;
    setTimer(stored.watchTimer);
  });
})();
