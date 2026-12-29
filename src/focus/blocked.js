/**
 * src/focus/blocked.js
 *
 * The page in place of a blocked site. ?url=<encoded> is the page you wanted,
 * set by guard.js or background.js. What it shows depends on why the site is
 * closed: block, limit, pause or lock.
 */

import { makeStrip } from '../shared/strip.js';

const {
  getState, decide, normalize, isLocked, isOpenFor, countWords, clockTime, MIN_WORDS, PAUSE_SECONDS,
} = globalThis.BoyleFocus;

const $ = (id) => document.getElementById(id);
const OTHER = 'other';
const PRESETS = [5, 30, 'forever'];
const button = $('submit');

$('close').addEventListener('click', async () => {
  const tab = await chrome.tabs.getCurrent();
  chrome.tabs.remove(tab.id);
});

/** The page you wanted, or null if the address is not usable. */
function readTarget() {
  try {
    const url = new URL(new URLSearchParams(location.search).get('url'));
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** Send the request, then go to the page. */
async function submit(message, target) {
  button.disabled = true;
  $('error').textContent = '';
  try {
    const reply = await chrome.runtime.sendMessage({ target: 'focus', ...message });
    if (!reply?.success) throw new Error(reply?.error || 'Boyle did not answer. Try again');
    location.replace(target.href);
  } catch (err) {
    $('error').textContent = err.message;
    button.disabled = false;
  }
}

/** Wait, then open. */
function showPause(host, target) {
  $('breath').hidden = false;
  button.textContent = `Open ${host}`;
  // Counts only while you look at the page, so a background tab can't sit it out.
  let left = PAUSE_SECONDS;
  const show = () => {
    $('breathText').textContent = left > 0 ? `Wait ${left} ${left === 1 ? 'second' : 'seconds'}` : 'Do you still want to open it?';
    button.disabled = left > 0;
  };
  show();
  const timer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    left -= 1;
    show();
    if (left <= 0) clearInterval(timer);
  }, 1000);
  button.addEventListener('click', () => submit({ type: 'passPause', host }, target));
}

/** Type the words, pick a time, then open. */
function showWords(host, target, reason, last) {
  $('words').hidden = false;
  $('openFor').hidden = false;

  const lengths = makeStrip($('lengths'), {
    name: 'openFor',
    options: [
      { value: 5, label: '5 min' },
      { value: 30, label: '30 min' },
      { value: OTHER, label: 'Other' },
      { value: 'forever', label: 'Until I block it' },
    ],
    onPick: render,
  });
  lengths.value = PRESETS.includes(last) ? last : OTHER;
  if (lengths.value === OTHER) $('otherMinutes').value = last;

  const openFor = () => (lengths.value === OTHER ? Number($('otherMinutes').value) : lengths.value);

  function render() {
    const time = openFor();
    const count = countWords($('intention').value);
    $('other').hidden = lengths.value !== OTHER;
    $('counter').textContent = count < MIN_WORDS ? `${count} of ${MIN_WORDS} words` : `${count} words`;
    button.disabled = count < MIN_WORDS || !isOpenFor(time);

    if (time === 'forever') {
      button.textContent = 'Open until I block it';
      $('footer').textContent = 'To block it again, use the Boyle menu';
      return;
    }
    const minutes = isOpenFor(time) ? `${time} ${time === 1 ? 'minute' : 'minutes'}` : 'a number of minutes';
    button.textContent = `Open for ${minutes}`;
    $('footer').textContent = reason === 'limit' ? 'Your limit starts again tomorrow' : `Blocked again after ${minutes}`;
  }

  $('intention').addEventListener('input', render);
  $('otherMinutes').addEventListener('input', render);
  button.addEventListener('click', () =>
    submit({ type: 'unlockHost', host, text: $('intention').value, openFor: openFor() }, target)
  );
  render();
}

async function start() {
  const target = readTarget();
  if (!target) {
    $('heading').textContent = 'Boyle does not know which site this is.';
    button.hidden = true;
    return;
  }

  const host = normalize(target.hostname);
  const state = await getState();
  const verdict = decide(state, host);

  // The site opened again since this page loaded, for example after a lock-in.
  if (!verdict) {
    location.replace(target.href);
    return;
  }

  document.title = `${host} is blocked`;
  chrome.runtime.sendMessage({ target: 'focus', type: 'logStop', host }).catch(() => {});

  const headings = {
    block: `${host} is blocked.`,
    limit: `Your ${verdict.minutes} minutes on ${host} are over today.`,
    pause: `Take a breath before ${host}.`,
    lock: `You are locked in. ${host} can open after ${clockTime(state.lockUntil)}.`,
  };
  $('heading').textContent = headings[verdict.reason];

  if (verdict.reason === 'lock' || isLocked(state)) button.hidden = true;
  else if (verdict.reason === 'pause') showPause(host, target);
  else showWords(host, target, verdict.reason, state.openFor);
}

await start();
document.querySelector('main').hidden = false;
