import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEME_VARS } from '../src/shared/theme.js';

test('theme.css and theme.js hold the same values', () => {
  const css = readFileSync(new URL('../src/shared/theme.css', import.meta.url), 'utf8');
  assert.equal(css.match(/:root \{\n([\s\S]*?)\}/)[1], THEME_VARS.slice(1));
});
