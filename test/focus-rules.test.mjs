import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../src/focus/rules.js';
import '../src/focus/youtube/settings.js';

const { domainCovers, hostFrom, decide, insideHours, nextStart, isLooserRule, isLooserSchedule, dayKey, FOREVER } =
  globalThis.BoyleFocus;

const state = (over = {}) => ({
  blockedDomains: ['x.com'],
  rules: {},
  schedule: { on: false, days: [1], from: '09:00', to: '17:00' },
  unlocks: {},
  lockUntil: 0,
  usage: {},
  ...over,
});

test('a domain covers its subdomains and nothing that only looks like it', () => {
  assert.ok(domainCovers('x.com', 'www.x.com'));
  assert.ok(domainCovers('x.com', 'pro.x.com'));
  assert.ok(!domainCovers('x.com', 'netflix.com'));
});

test('hostFrom takes an address or a name, and refuses the rest', () => {
  assert.equal(hostFrom(' https://www.X.com/home?a=1 '), 'x.com');
  assert.equal(hostFrom('news.ycombinator.com'), 'news.ycombinator.com');
  for (const bad of ['', 'com', 'two words', 'javascript:alert(1)', 'chrome://settings', '.com']) {
    assert.equal(hostFrom(bad), null, bad);
  }
});

test('the strictest reason wins, and a lock-in beats an open site', () => {
  assert.equal(decide(state(), 'x.com').reason, 'block');
  assert.equal(decide(state(), 'other.com'), null);
  assert.equal(decide(state({ unlocks: { 'x.com': FOREVER } }), 'x.com'), null);
  assert.equal(decide(state({ unlocks: { 'x.com': FOREVER }, lockUntil: Date.now() + 1000 }), 'x.com').reason, 'lock');
});

test('a daily limit blocks only when the minutes are used', () => {
  const rules = { 'x.com': { mode: 'limit', minutes: 10 } };
  assert.equal(decide(state({ rules, usage: { [dayKey()]: { 'x.com': 599 } } }), 'x.com'), null);
  assert.equal(decide(state({ rules, usage: { [dayKey()]: { 'x.com': 600 } } }), 'x.com').reason, 'limit');
});

test('set hours can run past midnight', () => {
  const night = { on: true, days: [1], from: '22:00', to: '06:00' };
  assert.ok(insideHours(night, new Date(2026, 11, 28, 23, 0))); // Monday
  assert.ok(insideHours(night, new Date(2026, 11, 29, 5, 59))); // Tuesday morning
  assert.ok(!insideHours(night, new Date(2026, 11, 29, 6, 0)));
  assert.equal(nextStart(night, new Date(2026, 11, 28, 23, 0)).getDate(), 4);
});

test('only a change that opens a site more counts as looser', () => {
  assert.ok(isLooserRule({ mode: 'block' }, { mode: 'limit', minutes: 5 }));
  assert.ok(!isLooserRule({ mode: 'pause' }, { mode: 'block' }));
  const day = { on: true, days: [1], from: '09:00', to: '17:00' };
  assert.ok(isLooserSchedule({ ...day, on: false }, day));
  assert.ok(!isLooserSchedule(day, { ...day, to: '18:00' }));
});

test('every YouTube setting inside another one names a real setting', () => {
  const { SETTINGS, KEYS } = globalThis.BoyleYouTube;
  assert.equal(new Set(KEYS).size, KEYS.length);
  for (const s of SETTINGS) if (s.parent) assert.ok(KEYS.includes(s.parent), s.key);
});
