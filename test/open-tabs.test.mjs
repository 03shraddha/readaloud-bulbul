/**
 * A script that Boyle adds to web pages can meet an old copy of itself in a tab
 * that was open while Boyle was reloaded. If the new copy then refuses to
 * start, the switches in the menu do nothing in that tab.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const url = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(url(path), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const tools = [...read('src/background/page-tools.js').matchAll(/'(src\/[^']+\.js)'/g)].map((m) => m[1]);
const files = [...new Set([...manifest.content_scripts.flatMap((s) => [...(s.js || []), ...(s.css || [])]), ...tools])];

test('every script for web pages exists', () => {
  assert.ok(tools.length >= 4);
  for (const file of files) assert.ok(existsSync(url(file)), file);
});

test('no script refuses to start because an old copy ran', () => {
  const alone = files.filter((f) => /(guard|timer|speed|content|hide-ads)\.js$/.test(f));
  assert.equal(alone.length, 5);
  for (const file of [...alone, 'src/content/loader.js']) assert.match(read(file), /Alive\?\.\(\)\) return/, file);
});

test('a page carries only the tools that are on from the start', () => {
  assert.deepEqual(manifest.content_scripts.filter((s) => s.matches.includes('https://*/*')).flatMap((s) => s.js), [
    'src/content/ads/hide-ads.js',
  ]);
});

test('with Shorts allowed, no other YouTube switch hides Shorts by name', () => {
  const css = read('src/focus/youtube/content.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const selector of css.split(/,\n|\{[^}]*\}/).map((s) => s.trim())) {
    if (/reel-shelf|shorts-lockup|is-shorts|\/shorts\//.test(selector) && !/:not\(\[boyle-yt-shorts\]\)/.test(selector)) {
      assert.match(selector, /\[boyle-yt-shorts\]/, selector);
    }
  }
});
