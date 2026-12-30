/**
 * Every script that the manifest adds to web pages must also be added to the
 * tabs that are open when Boyle is installed or reloaded. Without that, an old
 * copy stays in the tab and ignores the switches in the menu.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const background = read('src/focus/background.js');
// The reader is added when it is used, by service-worker.js.
const files = [...new Set(manifest.content_scripts.flatMap((s) => [...(s.js || []), ...(s.css || [])]))]
  .filter((file) => file !== 'src/content/loader.js');

test('open tabs get every content script again after a reload', () => {
  assert.ok(files.length >= 7);
  for (const file of files) assert.ok(background.includes(`"${file}"`), `${file} is not added to open tabs`);
});

test('no content script refuses to start because an old copy ran', () => {
  for (const file of files.filter((f) => /(guard|timer|content|hide-ads)\.js$/.test(f))) {
    assert.match(read(file), /Alive\?\.\(\)\) return;/, file);
  }
});

test('with Shorts allowed, no other YouTube switch hides Shorts by name', () => {
  const css = read('src/focus/youtube/content.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const selector of css.split(/,\n|\{[^}]*\}/).map((s) => s.trim())) {
    if (/reel-shelf|shorts-lockup|is-shorts|\/shorts\//.test(selector) && !/:not\(\[boyle-yt-shorts\]\)/.test(selector)) {
      assert.match(selector, /\[boyle-yt-shorts\]/, selector);
    }
  }
});
