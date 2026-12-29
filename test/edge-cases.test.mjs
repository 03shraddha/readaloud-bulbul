import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = {};
const tick = () => new Promise((r) => setTimeout(r, 1));
const event = { addListener() {} };
globalThis.chrome = {
  storage: {
    local: {
      get: async (key) => (await tick(), structuredClone(key == null ? store : { [key]: store[key] })),
      set: async (patch) => (await tick(), void Object.assign(store, structuredClone(patch))),
      remove: async () => {},
    },
    onChanged: event,
  },
  runtime: { sendMessage: async () => undefined, getURL: (p) => p, onMessage: event, getContexts: async () => [] },
  offscreen: { createDocument: async () => {}, closeDocument: async () => {} },
};

const { getSettings, patchSettings } = await import('../src/shared/storage.js');
const { isReadable } = await import('../src/shared/sites.js');
const { PrefetchQueue } = await import('../src/background/prefetch-queue.js');

test('two settings saved at the same moment are both kept', async () => {
  await Promise.all([patchSettings({ hideAds: false }), patchSettings({ rate: 2 })]);
  const settings = await getSettings();
  assert.equal(settings.hideAds, false);
  assert.equal(settings.rate, 2);
});

test('a damaged site list reads as empty', async () => {
  store['ra.settings'].adsAllowedSites = 'junk';
  assert.deepEqual((await getSettings()).adsAllowedSites, []);
});

test('web pages and local files can be read, Chrome pages cannot', () => {
  assert.equal(isReadable('https://a.com'), true);
  assert.equal(isReadable('file:///a.html'), true);
  assert.equal(isReadable('chrome://extensions'), false);
  assert.equal(isReadable(undefined), false);
});

test('a server that refuses everything stops the reading at the first failed sentence', () => {
  const messages = [];
  const session = { sessionId: 's', cursor: 7, handleBackendUnreachable: (m) => messages.push(m) };
  const queue = new PrefetchQueue(session);
  queue.failStreak = [5, 6, 7, 8];
  queue.deadIndices = new Set([2, 5, 6, 7]);
  queue.expectedOffscreenCursor = 7;
  queue.stopAtFailure(new Error('No credits left.'));
  assert.equal(session.cursor, 5);
  assert.equal(queue.nextToFetch, 5);
  assert.equal(queue.backendDown, true);
  assert.deepEqual([...queue.deadIndices], [2]);
  assert.match(messages[0], /No credits left\. Press Play/);
});
