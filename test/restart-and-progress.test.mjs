#!/usr/bin/env node
/**
 * test/restart-and-progress.test.mjs
 *
 * Regression tests for "it does not show how much is left, it just gets
 * stuck": a worker restart while audio plays, a closed audio page, late
 * audio, and a progress bar that only moved between sentences.
 *
 * Run with: node test/restart-and-progress.test.mjs
 */
import assert from 'node:assert/strict';

const store = {};
const toTab = [];
const toOffscreen = [];
let hasDoc = true;
let onTabMessage = () => {};

globalThis.chrome = {
  runtime: {
    getURL: (p) => p,
    sendMessage: async (env) => { toOffscreen.push(env); },
  },
  storage: {
    local: {
      get: async (k) => (k == null ? { ...store } : Object.fromEntries([].concat(k).filter((x) => x in store).map((x) => [x, store[x]]))),
      set: async (o) => { Object.assign(store, structuredClone(o)); },
      remove: async (k) => { for (const x of [].concat(k)) delete store[x]; },
    },
    onChanged: { addListener() {} },
  },
  tabs: {
    get: async (id) => ({ id }),
    sendMessage: async (_id, env) => { toTab.push(env); return onTabMessage(env); },
  },
  offscreen: {
    hasDocument: async () => hasDoc,
    createDocument: async () => { hasDoc = true; setTimeout(() => offscreen.notifyOffscreenReady(), 0); },
    closeDocument: async () => { hasDoc = false; },
  },
};
let holdFetch = false;
globalThis.fetch = async () => {
  while (holdFetch) await sleep(5);
  return { ok: true, status: 200, json: async () => ({ audio_base64: 'QUJD', mime_type: 'audio/mpeg', sample_rate: 24000 }) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const offscreen = await import('../src/background/offscreen-manager.js');
const { SESSION_KEY } = await import('../src/shared/keys.js');

const TAB = 7;
const units = [{ id: 'u0', kind: 'p', label: null, meta: {}, sentences: Array.from({ length: 10 }, (_, i) => ({ id: `u0::${i}`, index: i, text: 'x'.repeat(100) })) }];
const source = { kind: 'article', title: 'T', url: 'https://e.x/a', contentHash: 'h' };
const lastState = () => toTab.filter((e) => e.type === 'PLAYBACK_STATE').at(-1).payload;
const sent = (type) => toOffscreen.filter((e) => e.type === type).length;

/** A fresh copy of session.js: what a restarted worker starts with. */
let n = 0;
const freshWorker = () => import(`../src/background/session.js?w=${n++}`);

const snapshot = (over = {}) => ({ sessionId: 's1', tabId: TAB, contentKey: 'article:1:h', index: 3, offsetMs: 1500, status: 'playing', rate: 1, updatedAt: Date.now(), ...over });
const reset = () => { toTab.length = 0; toOffscreen.length = 0; hasDoc = true; onTabMessage = () => {}; };
const replyToResync = (session) => (env) => {
  if (env.type === 'RESYNC_UNITS') setTimeout(() => session.handleAppendUnits({ units, exhausted: true, source }, 's1', TAB), 0);
};

let passed = 0;
async function test(name, fn) {
  reset();
  await fn();
  passed += 1;
  console.log(`  ok    ${name}`);
}

await test('worker dies while audio plays: the next ticks continue the session', async () => {
  const session = await freshWorker();
  store[SESSION_KEY] = snapshot();
  onTabMessage = replyToResync(session);
  for (let i = 0; i < 4; i++) session.handlePlaybackTick({ index: 4, currentTimeMs: 2000 + i, durationMs: 4000 }, 's1');
  await sleep(60);
  assert.equal(toTab.filter((e) => e.type === 'RESYNC_UNITS').length, 1, 'one recovery only');
  assert.ok(sent('AUDIO_PLAY') >= 1, 'playback continues');
  const state = lastState();
  assert.equal(state.index, 4, 'continues from the tick, not the older snapshot');
  assert.equal(state.title, 'T');
  assert.equal(state.kind, 'article');
  assert.ok(state.progress > 0.4 && state.secondsLeft > 0);
  session.endSessionForTab(TAB, 'user-stop');
  await sleep(10);
});

await test('a paused session stays paused after a restart', async () => {
  const session = await freshWorker();
  store[SESSION_KEY] = snapshot({ status: 'paused' });
  onTabMessage = replyToResync(session);
  session.handlePlaybackTick({ index: 3, currentTimeMs: 1500, durationMs: 4000 }, 's1');
  await sleep(60);
  assert.equal(sent('AUDIO_PLAY'), 0);
  assert.equal(lastState().status, 'paused');
  assert.equal(lastState().title, 'T');
  session.endSessionForTab(TAB, 'user-stop');
  await sleep(10);
});

await test('player events of another session recover nothing', async () => {
  const session = await freshWorker();
  store[SESSION_KEY] = snapshot();
  session.handlePlaybackTick({ index: 3, currentTimeMs: 1, durationMs: 2 }, 'other');
  await sleep(30);
  assert.equal(toTab.length, 0);
});

/** A running article session at sentence 0. */
async function playing() {
  const session = await freshWorker();
  const id = session.prepareNewSession(TAB);
  await session.handleStartReading({ contentKey: `article:${n}:h`, units, startIndex: 0, exhausted: true, ...source }, TAB, id);
  await session.handleControlPlay(id, TAB);
  await sleep(30);
  session.handleSentenceStarted({ index: 0, sentenceId: 'u0::0' }, id);
  return { session, id };
}

await test('the bar and the time left move inside a sentence', async () => {
  const { session, id } = await playing();
  const at = (ms) => {
    session.handlePlaybackTick({ index: 0, currentTimeMs: ms, durationMs: 6000 }, id);
    return toTab.filter((e) => e.type === 'PLAYBACK_PROGRESS').at(-1).payload;
  };
  const a = at(1000);
  const b = at(5000);
  assert.ok(b.progress > a.progress && b.progress < 0.1);
  assert.ok(b.secondsLeft < a.secondsLeft);
  session.endSessionForTab(TAB, 'user-stop');
  await sleep(10);
});

await test('one short slow line does not throw off the time left', async () => {
  const { session, id } = await playing();
  const before = lastState().secondsLeft;
  session.handleSentenceEnded({ index: 0, durationMs: 9000 }, id);
  session.handleSentenceStarted({ index: 1, sentenceId: 'u0::1' }, id);
  assert.ok(lastState().secondsLeft < before * 1.15, `${before} -> ${lastState().secondsLeft}`);
  session.endSessionForTab(TAB, 'user-stop');
  await sleep(10);
});

await test('late audio shows loading, then plays the right sentence', async () => {
  const { session, id } = await playing();
  // Play everything that is ready while new audio is held back.
  holdFetch = true;
  const ready = Math.max(...toOffscreen.filter((e) => e.type === 'SENTENCE_AUDIO_READY').map((e) => e.payload.index));
  for (let i = 0; i <= ready; i++) {
    session.handleSentenceStarted({ index: i, sentenceId: `u0::${i}` }, id);
    session.handleSentenceEnded({ index: i, durationMs: 6000 }, id);
  }
  session.handleQueueDrained({ lastIndex: ready }, id);
  const state = lastState();
  holdFetch = false;
  assert.equal(state.status, 'buffering');
  await sleep(40);
  session.handleSentenceStarted({ index: ready + 1, sentenceId: `u0::${ready + 1}` }, id);
  assert.equal(lastState().status, 'playing');
  assert.equal(lastState().index, ready + 1);
  session.endSessionForTab(TAB, 'user-stop');
  await sleep(10);
});

await test('Chrome closes the audio page: the watchdog rebuilds it', async () => {
  const { session } = await playing();
  hasDoc = false;
  toOffscreen.length = 0;
  await sleep(4200);
  assert.equal(hasDoc, true);
  assert.ok(sent('AUDIO_PLAY') >= 1);
  assert.ok(toOffscreen.some((e) => e.type === 'SENTENCE_AUDIO_READY' && e.payload.index === 0), 'same sentence again');
  session.endSessionForTab(TAB, 'user-stop');
});

await test('the page rewrites its own address: the reading goes on', async () => {
  const session = await freshWorker();
  session.prepareNewSession(TAB);
  const ended = () => toTab.filter((e) => e.type === 'SESSION_ENDED').length;
  onTabMessage = (env) => (env.type === 'CHECK_ALIVE' ? { alive: true } : undefined);
  await session.endSessionIfPageGone(TAB);
  assert.equal(ended(), 0, 'same page, new #hash');
  onTabMessage = () => undefined;
  await session.endSessionIfPageGone(TAB + 1);
  assert.equal(ended(), 0, 'another tab');
  await session.endSessionIfPageGone(TAB);
  assert.equal(ended(), 1, 'a new page does not know the session');
});

console.log(`\nrestart-and-progress: ${passed} passed, 0 failed`);
process.exit(0);
