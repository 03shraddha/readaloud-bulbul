/**
 * src/shared/strip.js
 *
 * A choice of one, drawn as a pressed-in strip with a raised thumb that slides
 * to the choice. Real radio buttons underneath, so the arrow keys work. The
 * look is `.strip` in theme.css.
 */

/**
 * @template {string|number} T
 * @param {HTMLElement} el - an empty element
 * @param {{name: string, options: {value: T, label: string, aria?: string}[], onPick: (value: T) => void}} config
 * @returns {{value: T|undefined}} set `value` to move the thumb without onPick
 */
export function makeStrip(el, { name, options, onPick }) {
  let current;
  const thumb = document.createElement('span');
  thumb.className = 'thumb';
  thumb.ariaHidden = 'true';

  const inputs = options.map(({ value, aria }) => {
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = String(value);
    if (aria) input.ariaLabel = aria;
    input.addEventListener('change', () => {
      show(value);
      onPick(value);
    });
    return input;
  });

  function show(value) {
    current = value;
    const index = options.findIndex((o) => o.value === value);
    el.style.setProperty('--index', String(index));
    el.classList.toggle('no-match', index < 0);
    inputs.forEach((input, i) => {
      input.checked = i === index;
    });
  }

  el.classList.add('strip');
  el.style.setProperty('--count', String(options.length));
  el.replaceChildren(
    thumb,
    ...options.map(({ label }, i) => {
      const node = document.createElement('label');
      node.append(inputs[i], label);
      return node;
    })
  );
  show(undefined);

  return {
    get value() {
      return current;
    },
    set value(value) {
      show(value);
    },
  };
}
