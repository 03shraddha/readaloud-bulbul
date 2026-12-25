/**
 * src/content/extract/lib/x-article-parser.js
 *
 * X's long-form "Articles" feature (opened from a status page, e.g.
 * `/<user>/status/<id>`) renders its body in a COMPLETELY SEPARATE
 * `article[data-testid="twitterArticleReadView"]` element -- distinct from
 * `article[data-testid="tweet"]` (SELECTORS.article), which is what the rest
 * of this extractor is built around. None of this is publicly documented;
 * the structure below was confirmed by direct DOM inspection of a real
 * Article post:
 *
 *   article[data-testid="twitterArticleReadView"]
 *     [data-testid="twitter-article-title"]        <- plain heading text
 *     [data-testid="twitterArticleRichTextView"]
 *       ... n wrapper divs, each with exactly one child ...
 *         [data-testid="longformRichTextComponent"]
 *           (one div) > N sibling "blocks", each either:
 *             - a <section> containing an <img> (never read aloud -- see
 *               article.js's classifyElement doc comment for why), or
 *             - a <div> whose text lives on a <span> leaf several levels
 *               down -- NOT a <p> tag, so article.js's tag-based
 *               `classifyElement()`/`buildUnits()` never recognizes these
 *               as paragraphs and silently skips them. That's why reusing
 *               those wholesale doesn't work here; this module instead
 *               treats each sibling block as one unit directly and reuses
 *               only the lower-level, tag-agnostic pieces: range-mapper.js's
 *               `extractSentencesWithLocators`/`resolveLocatorToRange` (the
 *               same DOM-range sentence anchoring the generic article
 *               extractor uses).
 *
 * Sentences produced here carry `locator.articleView = true` so twitter.js's
 * resolveAnchor()/ensureVisible() can tell them apart from ordinary
 * tweet-locator sentences (which have no such field) and route them here.
 */

import { isPunctuationOnly } from '../../../shared/text/normalize.js';
import { isElementVisible } from './visibility.js';
import { extractSentencesWithLocators, resolveLocatorToRange } from './range-mapper.js';
import { SELECTORS, querySelector, queryAll } from './x-selectors.js';
import { scrollIntoViewSmart } from './scroll.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

const STABLE_POLL_INTERVAL_MS = 150;
const STABLE_REQUIRED_QUIET_MS = 400;
const STABLE_MAX_WAIT_MS = 3000;

/**
 * A cheap signature that changes if EITHER the article's rich-text content
 * mutates (X still hydrating the body in) OR the page's overall height
 * shifts (an image finishing loading, pushing later content down/up).
 * @param {Element} readView
 * @returns {string}
 */
function articleSignature(readView) {
  const richTextEl = querySelector(readView, SELECTORS.articleRichText) || readView;
  return `${Math.round(document.documentElement.scrollHeight)}:${richTextEl.textContent.length}`;
}

/**
 * On a fresh page load, X streams the Article's body in via GraphQL and the
 * DOM is still hydrating (and images are still loading, shifting page
 * height) for a moment after `articleReadView` first appears. Extracting
 * right then captures locators against nodes/layout that are about to
 * change -- the read position resolves against stale content until it
 * "catches up" a step or two later, which looks like a highlight/scroll
 * that's briefly wrong and then self-corrects. Waiting here, once, before
 * the real extraction, for the article to stop changing avoids ever
 * capturing that half-settled state. Bounded so a page that never fully
 * quiets down (e.g. a live-updating widget elsewhere) can't hang startup.
 * @returns {Promise<void>}
 */
export async function waitForArticleStable() {
  const readView = querySelector(document, SELECTORS.articleReadView);
  if (!readView) return;

  const deadline = Date.now() + STABLE_MAX_WAIT_MS;
  let lastSignature = articleSignature(readView);
  let quietSince = Date.now();

  while (Date.now() < deadline) {
    await sleep(STABLE_POLL_INTERVAL_MS);
    const stillThere = querySelector(document, SELECTORS.articleReadView);
    if (!stillThere) return; // navigated away mid-wait

    const signature = articleSignature(stillThere);
    if (signature !== lastSignature) {
      lastSignature = signature;
      quietSince = Date.now();
      continue;
    }
    if (Date.now() - quietSince >= STABLE_REQUIRED_QUIET_MS) return;
  }
}

/**
 * @param {Location} location
 * @returns {string|null}
 */
function statusIdFromLocation(location) {
  const pathname = location?.pathname || '';
  const match = pathname.match(/^\/(?:i|[^/]+)\/status\/(\d+)/);
  return match ? match[1] : null;
}

/**
 * Walk down single-child chains from `el` until hitting the first element
 * with zero or more-than-one children -- i.e. the first real branching
 * point. X wraps `longformRichTextComponent`'s real sibling-block list in a
 * chain of single-purpose wrapper divs; the exact chain length isn't a
 * stable contract, so descending until branching (rather than hardcoding a
 * depth) survives X adding/removing a wrapper layer.
 * @param {Element} el
 * @returns {Element}
 */
function descendToBranchPoint(el) {
  let current = el;
  while (current.children.length === 1) {
    current = current.children[0];
  }
  return current;
}

/**
 * @param {Element} block
 * @param {string} unitId
 * @param {string} languageCode
 * @returns {import('../../../shared/types.js').ReadUnit|null}
 */
function buildTextBlockUnit(block, unitId, languageCode) {
  let mapped = [];
  try {
    mapped = extractSentencesWithLocators(block);
  } catch {
    mapped = [];
  }

  const sentences = [];
  let localIndex = 0;
  for (const item of mapped) {
    if (!item?.text || isPunctuationOnly(item.text)) continue;
    sentences.push({
      id: `${unitId}::${localIndex}`,
      unitId,
      index: -1,
      text: item.text,
      languageCode,
      anchorKind: item.locator ? 'dom-range' : 'virtual',
      locator: item.locator ? { ...item.locator, articleView: true } : null,
    });
    localIndex++;
  }

  if (!sentences.length) return null;
  return { id: unitId, kind: 'paragraph', label: null, sentences, meta: { isArticleView: true } };
}

/**
 * @param {Element} richTextEl
 * @param {string} statusId
 * @param {string} languageCode
 * @returns {import('../../../shared/types.js').ReadUnit[]}
 */
const GROUP_CHILD_TAGS = new Set([
  'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'FIGURE', 'HR', 'PRE', 'DIV', 'SECTION',
]);

/**
 * @param {Element} el
 * @returns {boolean} true if `el` only groups paragraph-level children.
 */
function isBlockGroup(el) {
  if (el.classList && el.classList.contains('contents')) return el.children.length > 0;
  const kids = Array.from(el.children);
  return kids.length > 1 && kids.every((k) => GROUP_CHILD_TAGS.has(k.tagName));
}

/**
 * The paragraph-level blocks of an Article body, in reading order.
 *
 * Old layout: the body is one chain of single-child wrappers that ends in a
 * flat list of blocks. descendToBranchPoint() finds that list.
 *
 * New layout (`.x-article-body`): the body has MANY direct children. Text
 * runs sit in `div.contents` groups (each holding <p>, <h2>, <ul>, ...),
 * and between the groups sit embedded tweets and figures. Taking only the
 * first group, as this used to, read the opening paragraphs and then
 * stopped: on an article with 30 groups, everything after the first
 * embedded tweet was lost.
 *
 * An embedded tweet contributes its text only. Its author line, handle and
 * like counts are card chrome, and reading them breaks up the essay.
 * @param {Element} richTextEl
 * @returns {Element[]}
 */
function collectBodyBlocks(richTextEl) {
  const topLevel = Array.from(richTextEl.children);

  if (topLevel.length <= 1) {
    const component = querySelector(richTextEl, SELECTORS.articleRichTextComponent) || richTextEl;
    const blockContainer = descendToBranchPoint(component);
    return blockContainer.children.length ? Array.from(blockContainer.children) : [blockContainer];
  }

  const blocks = [];
  for (const child of topLevel) {
    let holdsTweet = false;
    try {
      holdsTweet = child.tagName === 'ARTICLE' || !!child.querySelector('article');
    } catch {
      holdsTweet = false;
    }

    if (holdsTweet) {
      blocks.push(...queryAll(child, SELECTORS.tweetText));
    } else if (isBlockGroup(child)) {
      blocks.push(...Array.from(child.children));
    } else {
      blocks.push(child);
    }
  }
  return blocks;
}

function buildBodyUnits(richTextEl, statusId, languageCode) {
  const blocks = collectBodyBlocks(richTextEl);

  const units = [];
  let ordinal = 1;
  for (const block of blocks) {
    let visible = true;
    try {
      visible = isElementVisible(block);
    } catch {
      visible = true;
    }
    if (!visible) continue;

    const unitId = `article:${statusId}:b${ordinal}`;
    // Images are deliberately never read (see article.js's classifyElement
    // doc comment for why) -- an image-only block simply produces no
    // sentences here (extractSentencesWithLocators finds no text nodes)
    // and is silently skipped, while any real text sharing a block with an
    // image is still picked up normally.
    const unit = buildTextBlockUnit(block, unitId, languageCode);

    if (unit) {
      units.push(unit);
      ordinal++;
    }
  }

  if (units.length) return units;

  // Belt-and-suspenders: the block-by-block walk above depends entirely on
  // X's undocumented, testid-based internal DOM shape for an Article body
  // (see the file header -- "confirmed by direct DOM inspection", not a
  // published contract). If that shape has drifted since and the walk above
  // comes back with nothing -- e.g. descendToBranchPoint() landed on the
  // wrong level, or a redesign changed how blocks are wrapped -- the session
  // is left with only the title unit, gets marked exhausted (twitter.js's
  // extract() sets `exhausted: !!article` unconditionally once ANY article
  // units come back), and playback stops dead after one sentence with no
  // error surfaced anywhere.
  //
  // Degrade to walking richTextEl's own top-level children as blocks,
  // bypassing the specific articleRichTextComponent/longformRichTextComponent
  // selector this time (that's exactly what just failed to match). This
  // still keeps each paragraph/heading as its own unit -- critical because a
  // heading like "Be outcome-oriented" has no terminating punctuation, and
  // buildRawTextAndMap() only inserts a plain space (never a sentence break)
  // between text nodes. Collapsing the whole body into ONE unit would glue
  // every heading straight onto the paragraph that follows it, producing
  // "sentences" that span multiple paragraphs -- long enough to blow past
  // the backend's per-request character limit, which gets them silently
  // skipped as unvoiceable. That reproduces the exact same "stops after the
  // title" symptom this fallback exists to fix, just one layer removed.
  const fallbackRoot = descendToBranchPoint(richTextEl);
  const fallbackBlocks = fallbackRoot.children.length ? Array.from(fallbackRoot.children) : [fallbackRoot];
  const fallbackUnits = [];
  let fallbackOrdinal = 1;
  for (const block of fallbackBlocks) {
    const unit = buildTextBlockUnit(block, `article:${statusId}:fb${fallbackOrdinal}`, languageCode);
    if (unit) {
      fallbackUnits.push(unit);
      fallbackOrdinal++;
    }
  }
  if (fallbackUnits.length) return fallbackUnits;

  // Last resort: even a top-level-children walk found nothing to split on
  // (richTextEl is effectively one flat run of text). One oversized unit
  // that might get skipped is still better than a session with zero body
  // content at all.
  const wholeBodyUnit = buildTextBlockUnit(richTextEl, `article:${statusId}:body`, languageCode);
  return wholeBodyUnit ? [wholeBodyUnit] : [];
}

/**
 * @param {Element} readView
 * @param {string} statusId
 * @param {string} languageCode
 * @returns {import('../../../shared/types.js').ReadUnit|null}
 */
function buildTitleUnit(readView, statusId, languageCode) {
  const titleEl = querySelector(readView, SELECTORS.articleTitle);
  const text = (titleEl?.textContent || '').trim();
  if (!titleEl || !text) return null;

  const unitId = `article:${statusId}:title`;
  return {
    id: unitId,
    kind: 'heading',
    label: null,
    sentences: [
      {
        id: `${unitId}::0`,
        unitId,
        index: -1,
        text,
        languageCode,
        anchorKind: 'element',
        // The title sits right at the top of the page (directly after the
        // cover image), so centering it like a body sentence would
        // actively scroll DOWN to push it to mid-viewport -- a jarring,
        // unnecessary move right as reading starts. Anchor it to the top
        // of the viewport instead, and do it as an instant jump rather
        // than a smooth-scroll animation: a multi-hundred-ms animated
        // scroll gives the page's own late-loading content (a hero image,
        // an ad below it) a window to shift layout mid-flight, which reads
        // as the scroll overshooting and correcting itself. A single
        // instant jump has no such window.
        locator: {
          kind: 'element',
          element: titleEl,
          articleView: true,
          scrollBlock: 'start',
          scrollBehavior: 'auto',
        },
      },
    ],
    meta: { isArticleView: true },
  };
}

/**
 * The tweet cards embedded inside the Article body. They are part of the
 * Article (collectBodyBlocks() reads their text in place), so the timeline
 * feeder must not read them a second time as stand-alone tweets.
 * @returns {Element[]}
 */
export function embeddedTweetArticles() {
  const readView = querySelector(document, SELECTORS.articleReadView);
  if (!readView) return [];
  try {
    return Array.from(readView.querySelectorAll('article'));
  } catch {
    return [];
  }
}

/**
 * @param {{ languageCode?: string }} [opts]
 * @returns {{ units: import('../../../shared/types.js').ReadUnit[], statusId: string, title: string|null }|null}
 *   null if no Article read-view is present on the page right now.
 */
export function extractArticleUnits({ languageCode = 'en-IN' } = {}) {
  const readView = querySelector(document, SELECTORS.articleReadView);
  if (!readView) return null;

  const statusId = statusIdFromLocation(location) || 'unknown';
  const richTextEl = querySelector(readView, SELECTORS.articleRichText) || readView;

  const titleUnit = buildTitleUnit(readView, statusId, languageCode);
  const bodyUnits = buildBodyUnits(richTextEl, statusId, languageCode);

  const units = [titleUnit, ...bodyUnits].filter(Boolean);
  if (!units.length) return null;

  const titleEl = querySelector(readView, SELECTORS.articleTitle);
  const title = (titleEl?.textContent || '').trim() || null;

  return { units, statusId, title };
}

/**
 * @param {object} locator - a sentence.locator with `articleView: true`
 * @param {string} [expectedText] - the sentence's own text, so a
 *   drifted index-path re-resolution can be caught (see range-mapper.js).
 * @returns {{kind:'range', range: Range}|{kind:'element', element: Element}|null}
 */
export function resolveArticleAnchor(locator, expectedText) {
  if (!locator) return null;

  if (locator.kind === 'element') {
    return locator.element && locator.element.isConnected ? { kind: 'element', element: locator.element } : null;
  }

  const range = resolveLocatorToRange(locator, expectedText);
  return range ? { kind: 'range', range } : null;
}

/**
 * @param {object} locator - a sentence.locator with `articleView: true`
 * @param {string} [expectedText] - the sentence's own text, threaded through
 *   to resolveArticleAnchor() to catch a drifted index-path re-resolution.
 *   Optional so the current caller (twitter.js's ensureVisible(), which this
 *   file does not own) keeps working unchanged if it never passes it.
 * @returns {boolean}
 */
export function ensureArticleVisible(locator, expectedText) {
  if (!locator) return false;
  if (!querySelector(document, SELECTORS.articleReadView)) return false; // navigated away

  // Scroll to the actual sentence range, not the whole paragraph block --
  // X Article paragraphs are routinely taller than the viewport, and
  // handing scrollIntoViewSmart the whole block as the "small" case used to
  // force it to fully contain something it never could (see scroll.js's
  // file header). resolveArticleAnchor() is the same range resolution
  // resolveAnchor() uses elsewhere in this module; fall back to the parent
  // element only when the range itself doesn't resolve.
  const anchor = locator.kind === 'element' ? null : resolveArticleAnchor(locator, expectedText);
  const target =
    anchor?.kind === 'range'
      ? anchor.range
      : locator.kind === 'element'
        ? locator.element
        : locator.startNode?.parentElement || locator.containerRef;
  if (!target) return false;

  // No-ops when already comfortably on screen -- an Article body reads
  // through many short sentences per paragraph block; re-centering on every
  // one would visibly race ahead of the actual reading pace. See scroll.js.
  // `scrollBlock`/`scrollBehavior` let a specific locator (the title)
  // override the defaults -- see buildTitleUnit()'s comment for why.
  scrollIntoViewSmart(target, {
    behavior: locator.scrollBehavior || 'smooth',
    block: locator.scrollBlock || 'center',
  });
  return true;
}
