/**
 * src/shared/debug-trail.js
 *
 * A short diagnostic trail kept in chrome.storage.local.
 *
 * Why it exists: when a read fails on someone's own browser, the cause is
 * in the service worker or content script console, and those are gone by
 * the time anyone looks. This keeps the last lines of each context under
 * its own storage key, so the failure can be read back afterwards.
 *
 * Privacy: the trail stays on this computer. Each line is cut to a fixed
 * length and the buffer is small, so it never holds more than a few
 * sentences of page text.
 */

import { setLogSink } from './logger.js';

const MAX_LINES = 150;
const MAX_LINE_CHARS = 300;
const FLUSH_DELAY_MS = 400;

function render(value) {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Start keeping a trail for this context.
 * @param {'background'|'content'} context
 * @returns {(line: string) => void} a function that adds a line directly.
 */
export function startDebugTrail(context) {
  const key = `ra.debugTrail.${context}`;
  /** @type {string[]} */
  const lines = [];
  let timer = null;

  const flush = () => {
    timer = null;
    try {
      chrome.storage.local.set({ [key]: lines.slice() }).catch(() => {});
    } catch {
      /* extension context gone: nothing to do */
    }
  };

  const add = (line) => {
    const stamp = new Date().toISOString().slice(11, 23);
    lines.push(`${stamp} ${line}`.slice(0, MAX_LINE_CHARS));
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
    if (timer == null) timer = setTimeout(flush, FLUSH_DELAY_MS);
  };

  setLogSink((level, scope, args) => {
    add(`${level} [${scope}] ${args.map(render).join(' ')}`);
  });

  add(`trail started (${context})`);
  return add;
}
