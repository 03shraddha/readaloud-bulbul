/**
 * src/shared/logger.js
 *
 * createLogger(scope) -> {debug, info, warn, error}, prefixed
 * '[boyle:scope]'. Silenced unless localStorage 'boyle:debug' is set (in
 * contexts where localStorage exists, e.g. content scripts / options page)
 * or the DEBUG constant below is flipped to true (useful in the background
 * service worker / offscreen document, which have no localStorage tied to a
 * page origin).
 *
 * Gives every task uniform, greppable logging and satisfies the PRD's
 * "fail gracefully, skip/log, not crash" requirement.
 */

/** Flip to true for a build-time-forced debug mode (e.g. during dev). */
const DEBUG = false;

/**
 * @returns {boolean}
 */
function isDebugEnabled() {
  if (DEBUG) return true;
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('boyle:debug') === '1';
  } catch {
    return false;
  }
}

/** @type {((level:string, scope:string, args:any[]) => void)|null} */
let sink = null;

/**
 * Send a copy of every log line (all levels, debug mode on or off) to
 * `fn`. The background worker and the content script use this to keep a
 * short diagnostic trail in chrome.storage.local, so a failed read can be
 * traced afterwards without DevTools open. See src/shared/debug-trail.js.
 * @param {((level:string, scope:string, args:any[]) => void)|null} fn
 */
export function setLogSink(fn) {
  sink = typeof fn === 'function' ? fn : null;
}

function toSink(level, scope, args) {
  if (!sink) return;
  try {
    sink(level, scope, args);
  } catch {
    /* a broken sink must never break logging */
  }
}

/**
 * @param {string} scope
 * @returns {{debug:Function, info:Function, warn:Function, error:Function}}
 */
export function createLogger(scope) {
  const prefix = `[boyle:${scope}]`;

  const wrap = (level, consoleMethod) => (...args) => {
    toSink(level, scope, args);
    if (!isDebugEnabled()) return;
    consoleMethod(prefix, ...args);
  };

  return {
    debug: wrap('debug', console.debug ? console.debug.bind(console) : console.log.bind(console)),
    info: wrap('info', console.info.bind(console)),
    // warnings/errors always surface
    warn: (...args) => {
      toSink('warn', scope, args);
      console.warn(prefix, ...args);
    },
    error: (...args) => {
      toSink('error', scope, args);
      console.error(prefix, ...args);
    },
  };
}
