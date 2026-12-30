/**
 * src/content/loader.js
 *
 * Starts the reader in a page. service-worker.js adds this file when you press
 * play, so a page you do not read carries none of it. Chrome cannot add a
 * module to a page, but a plain script can import() one.
 *
 * Its value is a promise: executeScript() waits until main.js listens.
 */

(() => {
  // A second press can come while the first one still loads: wait for the same load.
  if (globalThis.__boyleReaderAlive?.()) return globalThis.__boyleReader;
  globalThis.__boyleReaderAlive = () => Boolean(chrome.runtime?.id);
  globalThis.__boyleReader = import(chrome.runtime.getURL('src/content/main.js')).then(() => true);
  return globalThis.__boyleReader;
})();
