/**
 * src/popup/timer.js
 *
 * The "Timer" row. It writes one value, `watchTimer`, and src/focus/timer.js
 * draws the countdown on every page (that file describes the value).
 */

import { makeStrip } from '../shared/strip.js';

const $ = (id) => document.getElementById(id);
const MINUTE = 60_000;
const OWN = 'own';
const PRESETS = [10, 15, 30];

function clock(ms) {
  const s = Math.ceil(ms / 1000);
  const two = (n) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return `${h ? `${h}:${two(m)}` : m}:${two(s % 60)}`;
}

export async function startTimer() {
  /** @type {{minutes: number, endsAt?: number, left?: number}|undefined} */
  let timer;

  const lengths = makeStrip($('timerLengths'), {
    name: 'timer',
    options: [
      ...PRESETS.map((m) => ({ value: m, label: String(m), aria: `${m} minutes` })),
      { value: OWN, label: 'Other' },
    ],
    onPick: (value) => {
      $('timerOwn').hidden = value !== OWN;
      $('timerMinutes').disabled = value !== OWN;
      if (value === OWN) $('timerMinutes').select();
    },
  });

  const left = () => (!timer ? 0 : timer.left ?? timer.endsAt - Date.now());
  const save = (next) => chrome.storage.local.set(next);

  function render() {
    const ms = left();
    const running = ms > 0;
    const paused = running && timer.left !== undefined;
    $('timerForm').hidden = running;
    $('timerRunning').hidden = !running;
    $('timerPause').textContent = paused ? 'Resume' : 'Pause';
    $('timerState').textContent = running ? `${clock(ms)} left${paused ? ', paused' : ''}` : 'Stays on top of every site';
    $('timerState').classList.toggle('is-live', running && !paused);
  }

  $('timerForm').addEventListener('submit', async (e) => {
    e.preventDefault(); // the browser has already checked the number
    const minutes = lengths.value === OWN ? Number($('timerMinutes').value) : lengths.value;
    await save({ watchMinutes: minutes, watchTimer: { minutes, endsAt: Date.now() + minutes * MINUTE } });
    window.close();
  });

  $('timerPause').addEventListener('click', () => {
    if (left() <= 0) return;
    const { minutes } = timer;
    save({ watchTimer: timer.left !== undefined ? { minutes, endsAt: Date.now() + timer.left } : { minutes, left: left() } });
  });

  $('timerStop').addEventListener('click', () => chrome.storage.local.remove('watchTimer'));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.watchTimer) return;
    timer = changes.watchTimer.newValue;
    render();
  });

  const stored = await chrome.storage.local.get(['watchTimer', 'watchMinutes']);
  const last = stored.watchMinutes ?? 15;
  timer = stored.watchTimer;
  lengths.value = PRESETS.includes(last) ? last : OWN;
  $('timerMinutes').value = last;
  $('timerOwn').hidden = lengths.value !== OWN;
  $('timerMinutes').disabled = lengths.value !== OWN;
  render();
  setInterval(render, 500);
}
