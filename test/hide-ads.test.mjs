import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { siteOf, isSiteListed, setSiteHidden } from '../src/shared/sites.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('ads.css and hide-ads.js hold the same list', () => {
  const css = read('src/content/ads/ads.css').match(/data-boyle-ads\] :is\(\n([\s\S]*?)\n\):not/)[1];
  const js = read('src/content/ads/hide-ads.js').match(/SURE_ADS = \[\n([\s\S]*?)\n {2}\]/)[1];
  const cssList = css.split(/,\n/).map((s) => s.trim());
  const jsList = js.split('\n').map((s) => s.trim().replace(/^'|',$/g, ''));
  assert.deepEqual(cssList, jsList);
});

test('siteOf drops www and rejects pages that are not on the web', () => {
  assert.equal(siteOf('https://www.indianexpress.com/a?b'), 'indianexpress.com');
  assert.equal(siteOf('chrome://extensions'), null);
  assert.equal(siteOf(undefined), null);
});

test('an exception covers subdomains, but not a similar name', () => {
  assert.equal(isSiteListed('m.ndtv.com', ['ndtv.com']), true);
  assert.equal(isSiteListed('notndtv.com', ['ndtv.com']), false);
});

test('a site can be turned off and on again', () => {
  const off = setSiteHidden('ndtv.com', ['a.com'], false);
  assert.deepEqual(off, ['a.com', 'ndtv.com']);
  assert.deepEqual(setSiteHidden('ndtv.com', off, false), off);
  assert.deepEqual(setSiteHidden('ndtv.com', off, true), ['a.com']);
  // On a subdomain, turning hiding on must also remove the parent entry.
  assert.deepEqual(setSiteHidden('m.ndtv.com', off, true), ['a.com']);
});
