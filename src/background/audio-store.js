/**
 * src/background/audio-store.js
 *
 * Sentence audio kept on disk (IndexedDB), behind the "Save audio for faster
 * resume" setting.
 *
 * Why it exists: the in-memory cache in audio-cache.js dies with the service
 * worker, and Chrome stops an idle worker after about 30 seconds. A reader
 * who pauses for a coffee, or opens the same article the next day, then
 * waits for every sentence again. With this store, audio that was made once
 * comes back from disk in a few milliseconds.
 *
 * Every function here is best effort. A failure (no IndexedDB, quota, a
 * blocked database) returns null or does nothing, and the caller makes the
 * audio through the network as before.
 */

const DB_NAME = 'boyle-audio';
const STORE = 'sentences';
const MAX_ENTRIES = 1500;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const PRUNE_EVERY_N_WRITES = 60;
/** A database that does not answer must not hold up the reading. */
const READ_TIMEOUT_MS = 1500;

let dbPromise = null;
let writesSincePrune = 0;

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openDb() {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('savedAt', 'savedAt');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/**
 * The cache key holds the whole sentence text. Store a hash of it, so the
 * database never keeps page text in the clear and keys stay short.
 * @param {string} key
 * @returns {Promise<string>}
 */
async function idFor(key) {
  const bytes = new TextEncoder().encode(key);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {string} key - audioCacheKey() value
 * @returns {Promise<object|null>} the saved synth result, or null
 */
export async function loadSavedAudio(key) {
  try {
    const row = await Promise.race([readRow(key), new Promise((r) => setTimeout(r, READ_TIMEOUT_MS, null))]);
    if (!row || !row.result || typeof row.result.audioBase64 !== 'string') return null;
    if (Date.now() - (row.savedAt || 0) > MAX_AGE_MS) return null;
    return row.result;
  } catch {
    return null;
  }
}

async function readRow(key) {
  const db = await openDb();
  if (!db) return null;
  const id = await idFor(key);
  return new Promise((resolve) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

/**
 * @param {string} key - audioCacheKey() value
 * @param {object} result - synth result with audioBase64
 * @returns {Promise<void>}
 */
export async function saveAudio(key, result) {
  try {
    if (!result || typeof result.audioBase64 !== 'string' || result.mock) return;
    const db = await openDb();
    if (!db) return;
    const id = await idFor(key);
    await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ id, savedAt: Date.now(), result });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
    writesSincePrune += 1;
    if (writesSincePrune >= PRUNE_EVERY_N_WRITES) {
      writesSincePrune = 0;
      prune();
    }
  } catch {
    /* best effort */
  }
}

/** Drop rows that are too old, then the oldest rows above the entry limit. */
export async function prune() {
  try {
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const countReq = store.count();
      countReq.onsuccess = () => {
        let over = Math.max(0, countReq.result - MAX_ENTRIES);
        const cutoff = Date.now() - MAX_AGE_MS;
        const cursorReq = store.index('savedAt').openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          if (cursor.value.savedAt < cutoff || over > 0) {
            if (cursor.value.savedAt >= cutoff) over -= 1;
            cursor.delete();
            cursor.continue();
          }
        };
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* best effort */
  }
}

/** Remove every saved sentence. Called when the setting is turned off. */
export async function clearSavedAudio() {
  try {
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* best effort */
  }
}
