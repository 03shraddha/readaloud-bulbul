/**
 * src/options/youtube.js
 *
 * The full "Clean up YouTube" list on the settings page. The rows come from
 * src/focus/youtube/settings.js.
 */

import {
  SETTINGS, DEFAULTS, loadYouTube, saveYouTube, onYouTubeChange, isAvailable, makeRow,
} from '../focus/youtube/store.js';

const $ = (id) => document.getElementById(id);

const rows = SETTINGS.map((setting) => {
  const row = makeRow(setting, setting.label, `toggle-row${setting.parent ? ' is-child' : ''}`);
  if (setting.hint) {
    const hint = document.createElement('span');
    hint.className = 'toggle-desc';
    hint.textContent = setting.hint;
    row.text.append(hint);
  }
  return { setting, ...row };
});

for (const [group, inGroup] of Object.entries(Object.groupBy(rows, (row) => row.setting.group))) {
  const heading = document.createElement('h3');
  heading.textContent = group;
  $('youtubeRows').append(heading, ...inGroup.map((row) => row.label));
}

async function render() {
  const values = await loadYouTube();
  $('youtubeOn').checked = values.yt_on;
  for (const { setting, label, input } of rows) {
    input.checked = values[setting.key];
    input.disabled = !isAvailable(values, setting);
    label.classList.toggle('is-off', input.disabled);
  }
}

$('youtubeOn').addEventListener('change', () => saveYouTube({ yt_on: $('youtubeOn').checked }));
$('youtubeReset').addEventListener('click', () => saveYouTube(DEFAULTS));
onYouTubeChange(render);
await render();
// The rows were not there when the browser looked for #youtube.
if (location.hash === '#youtube') $('youtube').scrollIntoView();
