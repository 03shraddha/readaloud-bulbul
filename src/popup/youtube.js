/**
 * src/popup/youtube.js
 *
 * The "Clean up YouTube" row: one switch for all of it, and the few parts that
 * matter most. The settings page has the full list.
 */

import { SETTINGS, loadYouTube, saveYouTube, onYouTubeChange, isAvailable, makeRow } from '../focus/youtube/store.js';

const $ = (id) => document.getElementById(id);

export async function startYouTube() {
  const rows = SETTINGS.filter((s) => s.menu).map((s) => ({ setting: s, ...makeRow(s, s.menu, 'line') }));
  $('youtubeOptions').replaceChildren(...rows.map((row) => row.label));

  async function render() {
    const values = await loadYouTube();
    for (const { setting, input } of rows) {
      input.checked = values[setting.key];
      input.disabled = !isAvailable(values, setting);
    }
    $('youtubeOn').checked = values.yt_on;
    $('youtubeState').textContent = values.yt_on ? 'On' : 'Off';
  }

  $('youtubeOn').addEventListener('change', () => saveYouTube({ yt_on: $('youtubeOn').checked }));
  onYouTubeChange(render);
  await render();
}
