/**
 * src/focus/week.js
 *
 * "Your week": the history that background.js keeps for "Block sites".
 */

const { getState, dayKey, clockTime } = globalThis.BoyleFocus;

const $ = (id) => document.getElementById(id);
const DID = { open: 'Opened', remove: 'Removed', change: 'Changed' };
const times = (n) => (n === 1 ? '1 time' : `${n} times`);

function spent(seconds) {
  if (seconds > 0 && seconds < 60) return 'Under 1 min';
  const m = Math.floor(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function el(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

async function render() {
  const { log = [], usage = {} } = await chrome.storage.local.get(['log', 'usage']);
  const { blockedDomains } = await getState();
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  const week = log.filter((e) => e.t >= start.getTime());

  const sites = {};
  const site = (d) => (sites[d] ||= { stop: 0, open: 0, seconds: 0 });
  blockedDomains.forEach(site);
  for (const e of week) if (e.kind === 'stop' || e.kind === 'open') site(e.domain)[e.kind] += 1;
  for (const [day, byDomain] of Object.entries(usage)) {
    if (day < dayKey(start)) continue;
    for (const [d, s] of Object.entries(byDomain)) site(d).seconds += s;
  }

  const rows = Object.entries(sites).sort(([, a], [, b]) => b.seconds - a.seconds || b.stop - a.stop);
  $('sites').hidden = rows.length === 0;
  $('noSites').hidden = rows.length > 0;
  $('sites').tBodies[0].replaceChildren(
    ...rows.map(([d, s]) => {
      const tr = document.createElement('tr');
      tr.append(...[d, times(s.stop), times(s.open), spent(s.seconds)].map((text) => el('td', text)));
      return tr;
    })
  );

  const words = week.filter((e) => e.text).reverse();
  $('noWords').hidden = words.length > 0;
  $('words').replaceChildren(
    ...words.map((e) => {
      const li = document.createElement('li');
      const body = document.createElement('div');
      body.append(el('p', e.text), el('span', `${DID[e.kind]} ${e.domain}`));
      li.append(el('time', `${new Date(e.t).toLocaleDateString([], { weekday: 'short' })}, ${clockTime(e.t)}`), body);
      return li;
    })
  );
}

let sure = false;
$('clear').addEventListener('click', async () => {
  if (!sure) {
    sure = true;
    $('clear').textContent = 'Click again to clear it';
    return;
  }
  sure = false;
  await chrome.runtime.sendMessage({ target: 'focus', type: 'clearHistory' });
  $('clear').textContent = 'Cleared';
  await render();
});

await render();
