/**
 * src/popup/speed.js
 *
 * The "Speed up videos" row. It writes one value, `videoSpeed`, and
 * src/focus/speed.js sets that speed on every page.
 */

const $ = (id) => document.getElementById(id);
const PRESETS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3];
const FIRST_RATE = 1.5;

export async function startSpeed() {
  let speed = { on: false, rate: FIRST_RATE };

  const buttons = PRESETS.map((rate) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = String(rate);
    button.ariaLabel = `${rate} times`;
    button.addEventListener('click', () => pick(rate));
    return button;
  });
  $('speedPresets').replaceChildren(...buttons);

  function render() {
    const rate = speed.on ? speed.rate : 1;
    const slider = $('speedSlider');
    $('speedOn').checked = speed.on;
    $('speedState').textContent = speed.on ? `${rate}× on every site` : 'Normal speed';
    $('speedValue').textContent = `${rate}×`;
    slider.value = String(rate);
    slider.ariaValueText = `${rate} times`;
    slider.style.setProperty('--fill', String((rate - slider.min) / (slider.max - slider.min)));
    buttons.forEach((button, i) => { button.ariaPressed = String(PRESETS[i] === rate); });
  }

  function save(next) {
    speed = next;
    render();
    chrome.storage.local.set({ videoSpeed: next });
  }

  // Normal speed is the same as off, and the switch still knows the last speed.
  const pick = (rate) => save(rate === 1 ? { on: false, rate: speed.rate } : { on: true, rate });

  $('speedSlider').addEventListener('input', () => pick(Number($('speedSlider').value)));
  $('speedOn').addEventListener('change', () => save({ on: $('speedOn').checked, rate: speed.rate }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.videoSpeed?.newValue) return;
    if ($('speedSlider').matches(':active')) return; // the thumb is ahead of the stored value
    speed = changes.videoSpeed.newValue;
    render();
  });

  speed = (await chrome.storage.local.get('videoSpeed')).videoSpeed ?? speed;
  render();
}
