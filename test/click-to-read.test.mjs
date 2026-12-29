/**
 * Regression tests for "I click a line and it does not read from there":
 * article text inside a wrapper named "paywall" was never picked up, and the
 * voice server kept working on requests that the reader had moved on from.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
globalThis.window = globalThis;

const p = (length) => ({ nodeType: 1, tagName: 'P', textContent: 'x'.repeat(length), isConnected: true, getClientRects: () => [{}], getBoundingClientRect: () => ({ width: 500, height: 40 }), getAttribute: () => null, hasAttribute: () => false, closest: () => null, parentElement: null });
const box = (className, paragraphs) => ({ nodeType: 1, tagName: 'DIV', id: '', className, textContent: 'x', getAttribute: () => null, querySelectorAll: () => paragraphs });

test('a "paywall" wrapper with the article on screen is read; a pay box is not', async () => {
  const { shouldStripElement } = await import('../src/content/extract/lib/readability-lite.js');
  assert.equal(shouldStripElement(box('ie-premium-content-block paywall', [p(200), p(300)])), false);
  assert.equal(shouldStripElement(box('paywall', [p(90)])), true);
  assert.equal(shouldStripElement(box('paywall', [])), true);
  assert.equal(shouldStripElement(box('paywall subscribe', [p(200), p(300)])), true, 'another chrome name still counts');
});

test('a dropped request stops its voice work', { timeout: 8000 }, async (t) => {
  let started;
  const begun = new Promise((r) => (started = r));
  let dropped;
  const stopped = new Promise((r) => (dropped = r));
  const upstream = http.createServer((req, res) => {
    started();
    res.on('close', () => dropped(true));
  });
  t.after(() => (upstream.closeAllConnections(), upstream.close()));
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { SARVAM_API_KEY: 'test', MOCK_TTS: '0', SARVAM_TTS_BASE_URL: `http://127.0.0.1:${upstream.address().port}` });
  const { createServer } = await import('../backend/server.js');
  const server = createServer().listen(0, '127.0.0.1');
  t.after(() => (server.closeAllConnections(), server.close()));
  await new Promise((r) => server.once('listening', r));

  const reader = new AbortController();
  const request = fetch(`http://127.0.0.1:${server.address().port}/v1/synthesize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Hello there.', language_code: 'en-IN' }),
    signal: reader.signal,
  }).catch(() => {});
  await Promise.race([begun, new Promise((_, no) => setTimeout(() => no(new Error('the voice service was never called')), 3000))]);
  reader.abort();
  await request;
  const result = await Promise.race([stopped, new Promise((r) => setTimeout(() => r(false), 2000))]);
  assert.equal(result, true);
});
