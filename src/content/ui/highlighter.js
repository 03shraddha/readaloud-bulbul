/**
 * src/content/ui/highlighter.js
 *
 * {apply(anchor, {style, sentenceId}), clear(sentenceId), clearAll()}
 *
 * Per shared_contracts §10: prefers the CSS Custom Highlight API
 * (`CSS.highlights` + `new Highlight(range)`) so the host page's DOM is
 * never mutated for Range anchors. Falls back to wrapping the Range in
 * `<span class="boyle-hl ...">` elements (recorded so clear() can
 * unwrap/normalize them away) when the API is unavailable, and to a plain
 * class toggle for Element anchors.
 *
 * The one unavoidable page-level side effect is a single `<style>` tag
 * (id="boyle-hl-style") appended to <head> once, lazily, the first time a
 * highlight is applied — it defines the `::highlight(...)` rules and the
 * fallback `.boyle-hl*` classes. It is never removed (kept idempotent /
 * cheap to leave behind) but has zero effect unless one of our classes or
 * highlight ranges is active.
 */

import {
  HIGHLIGHT_PALETTES,
  DEFAULT_HIGHLIGHT_PALETTE,
  SENTENCE_TINT_ALPHA,
  WORD_TINT_ALPHA,
} from '../../shared/constants.js';

const STYLE_TAG_ID = 'boyle-hl-style';
const VALID_STYLES = new Set(['gradient', 'solid', 'underline']);
const HIGHLIGHT_NAMES = {
  gradient: 'boyle-gradient',
  solid: 'boyle-solid',
  underline: 'boyle-underline',
};
const WORD_HIGHLIGHT_NAME = 'boyle-word';

/** sentenceId -> internal record describing how to undo the highlight. */
const records = new Map();

/** Lazily-created { gradient, solid, underline } Highlight instances. */
let highlightRegistry = null;

/** The Highlight that marks the word being spoken (Highlight API only). */
let wordHighlight = null;

/** Palette id from the player's "Highlight colors" row. */
let paletteId = DEFAULT_HIGHLIGHT_PALETTE;

function normalizeStyle(style) {
  return VALID_STYLES.has(style) ? style : 'gradient';
}

function supportsHighlightApi() {
  return (
    typeof window !== 'undefined' &&
    typeof window.Highlight === 'function' &&
    typeof CSS !== 'undefined' &&
    !!CSS.highlights
  );
}

function currentPalette() {
  return HIGHLIGHT_PALETTES.find((p) => p.id === paletteId) || HIGHLIGHT_PALETTES[0];
}

function buildStyleText() {
  const [r, g, b] = currentPalette().rgb;
  const sentence = `rgba(${r}, ${g}, ${b}, ${SENTENCE_TINT_ALPHA})`;
  const word = `rgba(${r}, ${g}, ${b}, ${WORD_TINT_ALPHA})`;
  const line = `rgb(${r}, ${g}, ${b})`;
  // ::highlight() takes only a few properties (colours and text
  // decoration), so the sentence and the word are flat translucent tints.
  // A tint works on a light page and on a dark page without a text-colour
  // change.
  return `
::highlight(${HIGHLIGHT_NAMES.gradient}),
::highlight(${HIGHLIGHT_NAMES.solid}) {
  background-color: ${sentence};
}
::highlight(${HIGHLIGHT_NAMES.underline}) {
  text-decoration-line: underline;
  text-decoration-color: ${line};
  text-decoration-thickness: 2px;
}
::highlight(${WORD_HIGHLIGHT_NAME}) {
  background-color: ${word};
}
.boyle-hl--gradient, .boyle-hl-el--gradient,
.boyle-hl--solid, .boyle-hl-el--solid {
  background-color: ${sentence};
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
  border-radius: 2px;
}
.boyle-hl--underline, .boyle-hl-el--underline {
  background: none;
  text-decoration-line: underline;
  text-decoration-color: ${line};
  text-decoration-thickness: 2px;
  text-underline-offset: 2px;
}
`.trim();
}

/**
 * Ensure the single page-level <style> tag with our `::highlight()` rules
 * and fallback classes exists. Idempotent.
 */
function ensureGlobalStyleInjected() {
  if (document.getElementById(STYLE_TAG_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_TAG_ID;
  style.textContent = buildStyleText();
  (document.head || document.documentElement).appendChild(style);
}

/**
 * Change the highlight colours. Takes effect at once, also for a sentence
 * that is highlighted now.
 * @param {string} id - one of HIGHLIGHT_PALETTES ids
 */
export function setPalette(id) {
  const next = HIGHLIGHT_PALETTES.some((p) => p.id === id) ? id : DEFAULT_HIGHLIGHT_PALETTE;
  if (next === paletteId) return;
  paletteId = next;
  const style = document.getElementById(STYLE_TAG_ID);
  if (style) style.textContent = buildStyleText();
}

/**
 * Mark the word that is being spoken, or clear the mark with null. Needs
 * the CSS Custom Highlight API: wrapping one word in a span four times a
 * second would rewrite the page's DOM all the time, so without the API the
 * word is simply not marked.
 * @param {Range|null} range
 */
export function setWord(range) {
  if (!supportsHighlightApi()) return;
  try {
    if (!wordHighlight) {
      wordHighlight = new window.Highlight();
      // Above the sentence tint, which uses the default priority 0.
      wordHighlight.priority = 1;
      CSS.highlights.set(WORD_HIGHLIGHT_NAME, wordHighlight);
    }
    wordHighlight.clear();
    if (range) {
      ensureGlobalStyleInjected();
      wordHighlight.add(range);
    }
  } catch {
    /* a detached range is not worth an error */
  }
}

function ensureHighlightRegistry() {
  if (highlightRegistry) return highlightRegistry;
  highlightRegistry = {
    gradient: new window.Highlight(),
    solid: new window.Highlight(),
    underline: new window.Highlight(),
  };
  CSS.highlights.set(HIGHLIGHT_NAMES.gradient, highlightRegistry.gradient);
  CSS.highlights.set(HIGHLIGHT_NAMES.solid, highlightRegistry.solid);
  CSS.highlights.set(HIGHLIGHT_NAMES.underline, highlightRegistry.underline);
  return highlightRegistry;
}

/**
 * Wrap the portion(s) of `range` in `<span class="${className}">` elements.
 * Handles the common single-text-node case directly, and falls back to a
 * per-text-node walk for ranges spanning multiple elements (surroundContents
 * throws if the range boundaries aren't cleanly nested).
 * @param {Range} range
 * @param {string} className
 * @returns {HTMLSpanElement[]}
 */
function wrapRangeFallback(range, className) {
  const spans = [];

  if (range.collapsed) return spans;

  if (range.startContainer === range.endContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
    const span = document.createElement('span');
    span.className = className;
    try {
      range.surroundContents(span);
      spans.push(span);
      return spans;
    } catch {
      // fall through to the multi-node walk below
    }
  }

  const root = range.commonAncestorContainer;
  const walkerRoot = root.nodeType === Node.TEXT_NODE ? root.parentNode : root;
  if (!walkerRoot) return spans;

  const walker = document.createTreeWalker(walkerRoot, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let node = walker.nextNode();
  while (node) {
    if (range.intersectsNode(node)) textNodes.push(node);
    node = walker.nextNode();
  }

  for (const textNode of textNodes) {
    const startOffset = textNode === range.startContainer ? range.startOffset : 0;
    const endOffset = textNode === range.endContainer ? range.endOffset : textNode.length;
    if (startOffset >= endOffset) continue;

    const subRange = document.createRange();
    try {
      subRange.setStart(textNode, startOffset);
      subRange.setEnd(textNode, endOffset);
      const span = document.createElement('span');
      span.className = className;
      subRange.surroundContents(span);
      spans.push(span);
    } catch {
      // Skip fragments we can't safely wrap rather than corrupting the DOM.
    }
  }

  return spans;
}

function unwrapSpan(span) {
  const parent = span.parentNode;
  if (!parent) return;
  try {
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    parent.normalize();
  } catch {
    // Page may have already removed/replaced this node (SPA re-render) —
    // nothing left to undo.
  }
}

function clearRecord(record) {
  if (!record) return;
  switch (record.kind) {
    case 'highlight': {
      const reg = highlightRegistry?.[record.styleKey];
      try {
        reg?.delete(record.range);
      } catch {
        /* range may already be detached; ignore */
      }
      break;
    }
    case 'span': {
      for (const span of record.spans) unwrapSpan(span);
      break;
    }
    case 'element': {
      try {
        record.element.classList.remove(...record.classNames);
      } catch {
        /* element may be gone */
      }
      break;
    }
    default:
      break;
  }
}

/**
 * Apply a highlight for `sentenceId` at `anchor`.
 * @param {{kind:'range', range:Range}|{kind:'element', element:Element}} anchor
 * @param {{style?: 'gradient'|'solid'|'underline', sentenceId: string}} options
 */
export function apply(anchor, { style, sentenceId } = {}) {
  if (!anchor || !sentenceId) return;

  // Re-applying to the same sentenceId (e.g. a duplicate HIGHLIGHT_SENTENCE)
  // clears the previous instance first so we never leak wrapper spans.
  clear(sentenceId);

  ensureGlobalStyleInjected();
  const styleKey = normalizeStyle(style);

  if (anchor.kind === 'range' && anchor.range) {
    if (supportsHighlightApi()) {
      try {
        const registry = ensureHighlightRegistry();
        registry[styleKey].add(anchor.range);
        records.set(sentenceId, { kind: 'highlight', styleKey, range: anchor.range });
        return;
      } catch {
        // Fall through to the span-wrap fallback if the Highlight API
        // rejects this particular range for some reason.
      }
    }

    const spans = wrapRangeFallback(anchor.range, `boyle-hl boyle-hl--${styleKey}`);
    if (spans.length) {
      records.set(sentenceId, { kind: 'span', spans });
    }
    return;
  }

  if (anchor.kind === 'element' && anchor.element) {
    const classNames = ['boyle-hl-el', `boyle-hl-el--${styleKey}`];
    anchor.element.classList.add(...classNames);
    records.set(sentenceId, { kind: 'element', element: anchor.element, classNames });
  }
}

/**
 * Undo the highlight for one sentence (no-op if unknown/already cleared).
 * @param {string} [sentenceId]
 */
export function clear(sentenceId) {
  if (sentenceId == null) {
    clearAll();
    return;
  }
  const record = records.get(sentenceId);
  if (!record) return;
  clearRecord(record);
  records.delete(sentenceId);
}

/** Undo every active highlight. */
export function clearAll() {
  for (const record of records.values()) clearRecord(record);
  records.clear();
  setWord(null);
}

export default { apply, clear, clearAll, setPalette, setWord };
