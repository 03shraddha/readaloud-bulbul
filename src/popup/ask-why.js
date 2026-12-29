/**
 * src/popup/ask-why.js
 *
 * A small form that asks for the words before a change that makes a site
 * easier to open.
 */

import '../focus/rules.js';

const { countWords, MIN_WORDS } = globalThis.BoyleFocus;

/**
 * @param {HTMLElement} container - the form goes at its end
 * @returns {Promise<string|null>} the words, or null to change nothing
 */
export function askWhy(container) {
  document.querySelector('.why')?.dispatchEvent(new Event('cancel'));

  return new Promise((resolve) => {
    const form = document.createElement('form');
    form.className = 'why';
    form.innerHTML = `
      <label for="whyText">What should you be doing right now?</label>
      <textarea id="whyText" rows="2"></textarea>
      <div class="ends">
        <button type="button" class="plain">Cancel</button>
        <button class="key wide" disabled></button>
      </div>`;
    const text = form.querySelector('textarea');
    const save = form.querySelector('.wide');
    const done = (value) => {
      form.remove();
      resolve(value);
    };
    const check = () => {
      const count = countWords(text.value);
      save.disabled = count < MIN_WORDS;
      save.textContent = count < MIN_WORDS ? `${count} of ${MIN_WORDS} words` : 'Change it';
    };

    text.addEventListener('input', check);
    form.querySelector('.plain').addEventListener('click', () => done(null));
    form.addEventListener('cancel', () => done(null));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      done(text.value);
    });
    check();
    container.append(form);
    text.focus();
  });
}
