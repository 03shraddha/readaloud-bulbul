/**
 * src/popup/block.js
 *
 * The "Block sites" row: the list, lock in, and set hours. The service worker
 * makes every change (src/focus/background.js), and it refuses a change that
 * makes a site easier to open without the words.
 */

import '../focus/rules.js';
import { siteOf } from '../shared/sites.js';
import { ICONS } from '../content/ui/icons.js';
import { askWhy } from './ask-why.js';

const {
  getState, coveringDomains, decide, hostFrom, cleanRule, ruleFor, isLooserRule, isLooserSchedule,
  isLocked, isUnlocked, isForever, insideHours, secondsToday, clockTime, blockPageUrl,
} = globalThis.BoyleFocus;

const $ = (id) => document.getElementById(id);
const DAYS = [['Monday', 1], ['Tuesday', 2], ['Wednesday', 3], ['Thursday', 4], ['Friday', 5], ['Saturday', 6], ['Sunday', 0]];

async function send(message) {
  const reply = await chrome.runtime.sendMessage({ target: 'focus', ...message });
  if (!reply?.success) throw new Error(reply?.error || 'Boyle did not answer. Try again');
}

function note(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle('is-error', isError);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** The site a tab is about. On the block page, that is the blocked site. */
function siteOfTab(url = '') {
  const blockPage = blockPageUrl('');
  return siteOf(url.startsWith(blockPage) ? new URL(url).searchParams.get('url') : url);
}

/** @param {string|undefined} tabUrl */
export async function startBlock(tabUrl) {
  const here = siteOfTab(tabUrl);

  // --- The list -------------------------------------------------------------

  function describe(state, domain) {
    const { mode, minutes } = ruleFor(state, domain);
    if (isLocked(state)) return 'Locked';
    if (!insideHours(state.schedule)) return 'Open outside your hours';
    if (mode !== 'pause' && isForever(state.unlocks, domain)) return 'Open until you block it';
    if (mode !== 'pause' && isUnlocked(state.unlocks, domain)) {
      return `Open for ${Math.ceil((state.unlocks[domain] - Date.now()) / 60_000)} more min`;
    }
    if (mode === 'limit') return `${Math.min(minutes, Math.floor(secondsToday(state, domain) / 60))} of ${minutes} min used`;
    return mode === 'pause' ? 'Waits 10 seconds' : 'Blocked';
  }

  function makeSite(state, domain) {
    const rule = ruleFor(state, domain);
    const row = el('li', 'site');
    const name = el('span', 'site-name', domain);
    name.title = domain;

    const mode = $('addMode').cloneNode(true);
    mode.removeAttribute('id');
    mode.ariaLabel = `What to do with ${domain}`;
    mode.value = rule.mode;

    const remove = el('button', 'remove');
    remove.type = 'button';
    remove.title = remove.ariaLabel = `Remove ${domain}`;
    remove.innerHTML = ICONS.close;

    row.append(name, mode, remove, el('span', 'site-state', describe(state, domain)));
    mode.disabled = remove.disabled = isLocked(state);

    /** Ask for the words if needed, then send. */
    async function change(message, looser) {
      try {
        const text = looser ? await askWhy(row) : '';
        if (text !== null) await send({ ...message, domain, text });
        note('blockNote', '');
      } catch (e) {
        note('blockNote', e.message, true);
      }
      await render();
    }

    let minutes;
    if (rule.mode === 'limit') {
      const label = el('label', 'minutes');
      minutes = el('input');
      Object.assign(minutes, { type: 'number', min: 1, max: 600, value: rule.minutes, disabled: isLocked(state) });
      label.append(minutes, ' minutes a day');
      row.append(label);
    }
    const changeRule = () => {
      const next = cleanRule({ mode: mode.value, minutes: minutes?.value ?? rule.minutes });
      change({ type: 'setRule', rule: next }, isLooserRule(rule, next));
    };
    mode.addEventListener('change', changeRule);
    minutes?.addEventListener('change', changeRule);
    remove.addEventListener('click', () => change({ type: 'removeDomain' }, true));

    if (rule.mode !== 'pause' && isUnlocked(state.unlocks, domain) && !isLocked(state)) {
      const again = el('button', 'plain', 'Block it again now');
      again.type = 'button';
      again.addEventListener('click', () => change({ type: 'blockDomain' }, false));
      row.append(again);
    }
    return row;
  }

  $('addForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const domain = hostFrom($('addSite').value);
    if (!domain) return note('blockNote', 'Type a website, such as x.com', true);
    try {
      const before = await getState();
      const [covering] = coveringDomains(before.blockedDomains, domain);
      if (covering) return note('blockNote', `${covering} is already on your list`);
      await send({ type: 'blockDomain', domain, rule: { mode: $('addMode').value } });
      $('addSite').value = '';
      const waits = !isLocked(before) && !insideHours(before.schedule);
      note('blockNote', waits ? `Added ${domain}. It stays open until your set hours start` : `Added ${domain}`);
    } catch (err) {
      note('blockNote', err.message, true);
    }
    await render();
  });

  // --- Lock in --------------------------------------------------------------

  let sure = false;
  function askSure(next) {
    sure = next;
    $('lockBtn').textContent = sure ? 'Yes, lock in' : 'Lock in';
    note('lockNote', sure ? 'You cannot open or remove a site until it ends' : '');
  }
  $('lockLength').addEventListener('change', () => askSure(false));
  $('lockBtn').addEventListener('click', async () => {
    if (!sure) return askSure(true);
    askSure(false);
    try {
      await send({ type: 'startLock', minutes: Number($('lockLength').value) });
    } catch (e) {
      note('lockNote', e.message, true);
    }
    await render();
  });

  // --- Set hours ------------------------------------------------------------

  const dayBoxes = DAYS.map(([name, number]) => {
    const input = el('input');
    Object.assign(input, { type: 'checkbox', value: number, ariaLabel: name });
    const label = el('label');
    label.append(input, name[0]);
    $('days').append(label);
    return input;
  });

  async function saveHours(schedule) {
    try {
      const before = (await getState()).schedule;
      const text = isLooserSchedule(before, schedule) ? await askWhy($('hours')) : '';
      if (text !== null) {
        await send({ type: 'setSchedule', schedule, text });
        note('hoursNote', schedule.on ? 'Saved. Your list is open outside these hours' : 'Your list now applies all day');
      }
    } catch (e) {
      note('hoursNote', e.message, true);
    }
    await render();
  }

  $('hoursOn').addEventListener('change', async () => {
    const { schedule } = await getState();
    $('hoursForm').hidden = !$('hoursOn').checked;
    if (!$('hoursOn').checked && schedule.on) await saveHours({ ...schedule, on: false });
  });

  $('hoursForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const days = dayBoxes.filter((box) => box.checked).map((box) => Number(box.value));
    if (!days.length) return note('hoursNote', 'Pick at least one day', true);
    saveHours({ on: true, days, from: $('from').value, to: $('to').value });
  });

  // --- Render ---------------------------------------------------------------

  function stateText(state) {
    const count = state.blockedDomains.length;
    if (isLocked(state)) return `Locked in until ${clockTime(state.lockUntil)}`;
    if (here && decide(state, here)) return `Blocks ${here}`;
    if (!count) return 'No sites yet';
    return `${count} ${count === 1 ? 'site' : 'sites'} on your list`;
  }

  async function render() {
    const state = await getState();
    const locked = isLocked(state);
    $('blockState').textContent = stateText(state);
    $('blockState').classList.toggle('is-live', locked);
    $('sites').replaceChildren(...state.blockedDomains.map((domain) => makeSite(state, domain)));

    // The row itself says when a lock-in ends.
    $('lockField').hidden = !state.blockedDomains.length || locked;

    const { on, days, from, to } = state.schedule;
    $('hoursOn').checked = on;
    $('hoursForm').hidden = !on;
    for (const box of dayBoxes) box.checked = days.includes(Number(box.value));
    $('from').value = from;
    $('to').value = to;
    for (const input of [$('hoursOn'), $('hoursSave'), $('from'), $('to'), ...dayBoxes]) input.disabled = locked;
    return state;
  }

  const state = await render();
  if (here && !coveringDomains(state.blockedDomains, here).length) $('addSite').value = here;
}
