/**
 * src/content/main.js
 *
 * Foundation-owned in-page orchestrator, and the single content-side
 * message endpoint. Loaded via dynamic import() from src/content/loader.js.
 *
 * Responsibilities (see shared_contracts §1, §2, §3, §10):
 *  - Resolve an extractor via the registry (src/content/extract/registry.js).
 *  - On ACTIVATE: run extract(), assign monotonic Sentence.index values,
 *    keep a session-local Map<sentenceId, Sentence> (holding the opaque
 *    locators), strip locators before sending, and send START_READING.
 *  - On REQUEST_MORE_UNITS: call extractor.extractMore() and reply
 *    APPEND_UNITS.
 *  - On HIGHLIGHT_SENTENCE: run the ensureVisible -> resolveAnchor ->
 *    highlighter/fallback sequence and reply HIGHLIGHT_RESULT.
 *  - Forward PLAYBACK_STATE / CLEAR_HIGHLIGHT / RESUME_AVAILABLE /
 *    SESSION_ENDED / TOAST to the widget.
 *  - Forward widget control callbacks to the background as CONTROL_*.
 *  - Tear down on pagehide and on SPA URL change (X pushState); an SPA
 *    navigation also sends CONTROL_STOP so the background session actually
 *    ends (same path as the widget's own Stop button) instead of being left
 *    running against a view the content script has already discarded.
 *
 * main.js imports the widget, highlighter, and extractors ONLY through
 * their published interfaces (dynamic import of web-accessible module
 * URLs) — this is what keeps the extractor and UI tasks from touching each
 * other's files. Those modules (widget.js, highlighter.js, article.js,
 * twitter.js, ...) are placeholders/empty directories at foundation time;
 * this file is safe to load before they exist because the imports below
 * are dynamic and defensively wrapped.
 */

import { MSG, TARGET, makeEnvelope, isForTarget, safeSendRuntimeMessage } from '../shared/messages.js';
import { createLogger } from '../shared/logger.js';
import { startDebugTrail } from '../shared/debug-trail.js';
import { getSettings } from '../shared/storage.js';
import { SETTINGS_KEY } from '../shared/keys.js';
import { getResolvedExtractor } from './extract/registry.js';
import { setScrollPrefs } from './extract/lib/scroll.js';

const log = createLogger('content:main');

// Keep the last log lines in chrome.storage.local so a failed read can be
// traced afterwards. See src/shared/debug-trail.js.
startDebugTrail('content');

/** @type {string|null} */
let sessionId = null;

/**
 * Read-only snapshot of `ra.settings`, refreshed on every ACTIVATE. The
 * background service worker owns all WRITES (shared_contracts §7); reading
 * here is what lets extractors honor autoScroll/skipPromoted/announceRetweets
 * and lets the highlighter honor highlightStyle.
 * @type {object}
 */
let currentSettings = {};

/** sentenceId of the highlight currently applied, so we can clear it. */
let activeHighlightId = null;

/**
 * Monotonic counter tagging each handleHighlightSentence() invocation.
 * ensureVisible()/resolveAnchor() latency varies wildly per sentence (a
 * near-instant DOM lookup vs. multi-second tweet-mount search), so an older
 * HIGHLIGHT_SENTENCE call can still be in-flight when a newer one for a
 * later sentence arrives and finishes first. Comparing a call's captured
 * requestId against this counter right before it touches the highlighter is
 * how it detects "a newer request has since taken over" and bails out
 * instead of clobbering the correct, current highlight.
 */
let highlightRequestSeq = 0;

/** @type {import('../shared/types.js').Extractor|null} */
let activeExtractor = null;

/** True while ACTIVATE looks for the text. */
let extracting = false;

/** Session-local map of sentenceId -> Sentence (WITH locator; never sent off-page). */
const sentenceMap = new Map();

/** Monotonic cursor for Sentence.index, never reused within a session. */
let nextSentenceIndex = 0;

/**
 * Every locator-free unit batch ever sent for the CURRENT activation (the
 * original START_READING batch plus every APPEND_UNITS batch since), in
 * order. This is what makes RESYNC_UNITS possible: this content script's own
 * extraction state survives a background service-worker restart untouched
 * (it's a separate execution context), so re-supplying a background Session
 * that lost its sentence array in that restart doesn't require re-running
 * extraction at all -- everything it needs was already produced and is just
 * sitting here. See handleResyncUnits().
 * @type {import('../shared/types.js').ReadUnit[]}
 */
let lastSentUnits = [];

/** The most recent `exhausted` flag reported alongside `lastSentUnits`. */
let lastKnownExhausted = false;

/** What this page is, sent again with RESYNC_UNITS.
 * @type {{kind:string, title:string, url:string, contentHash:string}|null} */
let lastSource = null;

/** @type {ReturnType<typeof import('./ui/widget.js')>|null} */
let widgetModule = null;

/** @type {any} */
let highlighterModule = null;

let lastUrl = location.href;

// ---------------------------------------------------------------------------
// Lazy, defensive loaders for the UI modules (owned by a separate task).
// ---------------------------------------------------------------------------

async function getWidget() {
  if (widgetModule) return widgetModule;
  try {
    const url = chrome.runtime.getURL('src/content/ui/widget.js');
    const mod = await import(url);
    widgetModule = mod.default ?? mod;
    return widgetModule;
  } catch (err) {
    log.warn('widget module unavailable', err);
    return null;
  }
}

/** Marks the word that is being spoken. Created on first use. */
let wordTracker = null;

async function getWordTracker() {
  if (wordTracker) return wordTracker;
  try {
    const url = chrome.runtime.getURL('src/content/ui/word-tracker.js');
    const mod = await import(url);
    const highlighter = await getHighlighter();
    wordTracker = mod.createWordTracker({ onWord: (range) => highlighter?.setWord?.(range) });
    return wordTracker;
  } catch (err) {
    log.warn('word tracker unavailable', err);
    return null;
  }
}

/**
 * Push the current settings to everything on the page that shows them: the
 * highlight colours, the scroll rules, and the player's own switches.
 */
async function applySettings() {
  setScrollPrefs({
    follow: currentSettings.autoScroll !== false,
    center: currentSettings.centerLine === true,
  });
  widgetModule?.setSettings?.(currentSettings);
  if (highlighterModule || activeExtractor) {
    const highlighter = await getHighlighter();
    highlighter?.setPalette?.(currentSettings.highlightPalette);
  }
}

async function getHighlighter() {
  if (highlighterModule) return highlighterModule;
  try {
    const url = chrome.runtime.getURL('src/content/ui/highlighter.js');
    const mod = await import(url);
    highlighterModule = mod.default ?? mod;
    return highlighterModule;
  } catch (err) {
    log.warn('highlighter module unavailable', err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Sentence bookkeeping
// ---------------------------------------------------------------------------

/**
 * Assign monotonic indices to freshly-extracted units' sentences, store the
 * full (locator-bearing) Sentence in sentenceMap, and return a locator-free
 * deep copy suitable for sending off-page.
 * @param {import('../shared/types.js').ReadUnit[]} units
 * @returns {import('../shared/types.js').ReadUnit[]}
 */
function assignIndicesAndStrip(units) {
  return units.map((unit) => ({
    ...unit,
    sentences: unit.sentences.map((sentence) => {
      const withIndex = { ...sentence, index: nextSentenceIndex++ };
      sentenceMap.set(withIndex.id, withIndex);

      // Strip the opaque locator before this ever leaves the page context.
      const { locator, ...stripped } = withIndex;
      return stripped;
    }),
  }));
}

// ---------------------------------------------------------------------------
// Message handlers: background -> content
// ---------------------------------------------------------------------------

async function handleActivate() {
  extracting = true;
  try {
    // Every ACTIVATE starts a brand-new background Session whose flat
    // sentence array is empty, so session-local indices MUST restart at 0.
    teardown();
    log.info('ACTIVATE on', location.host, location.pathname.slice(0, 60));

    activeExtractor = await getResolvedExtractor(location);
    if (!activeExtractor) {
      log.error('no extractor resolved for host', location.host);
      return;
    }

    try {
      currentSettings = await getSettings();
    } catch (err) {
      log.warn('could not read settings; using extractor defaults', err);
      currentSettings = {};
    }

    // Show the player immediately; extraction can take a moment.
    const widget = await getWidget();
    widget?.mount?.();
    widget?.setPosition?.(currentSettings.widgetPosition ?? null);
    // Lets the widget's Play button start from a text selection when there is
    // one (play-from-selection); no-op if the widget build predates it.
    widget?.setStartResolver?.(resolveSelectionStartIndex);
    await applySettings();

    await activeExtractor.init({
      log: createLogger(`content:${activeExtractor.id}`),
      settings: currentSettings,
    });

    const result = await activeExtractor.extract();
    log.info(
      'extracted with',
      activeExtractor.id,
      'units',
      result?.units?.length,
      'sentences',
      (result?.units || []).reduce((n, u) => n + (u.sentences?.length || 0), 0)
    );

    // Position the page at the very first sentence right now, rather than
    // waiting for the first HIGHLIGHT_SENTENCE round-trip -- that depends on
    // TTS synthesis finishing (a second or more of backend latency), during
    // which the page could load further content and the eventual scroll
    // would visibly race to catch up. Doing it here means there's exactly
    // one deliberate scroll at session start, immediately.
    const firstSentence = result.units[0]?.sentences[0] ?? null;
    if (firstSentence) {
      try {
        await activeExtractor.ensureVisible(firstSentence);
      } catch (err) {
        log.warn('initial ensureVisible failed', err);
      }
    }

    const units = assignIndicesAndStrip(result.units);
    const startIndex = units[0]?.sentences[0]?.index ?? 0;

    lastSentUnits = units;
    lastKnownExhausted = !!result.exhausted;
    lastSource = {
      kind: activeExtractor.id,
      title: result.title,
      url: location.href,
      contentHash: result.contentHash,
    };

    await safeSendRuntimeMessage(
      makeEnvelope(MSG.START_READING, TARGET.BACKGROUND, sessionId, {
        contentKey: result.contentKey,
        contentHash: result.contentHash,
        kind: activeExtractor.id,
        title: result.title,
        url: location.href,
        units,
        startIndex,
        exhausted: result.exhausted,
      })
    );
  } catch (err) {
    log.error('ACTIVATE failed', err);
  } finally {
    extracting = false;
  }
}

/**
 * @param {import('../shared/types.js').RequestMoreUnitsPayload} payload
 */
async function handleRequestMoreUnits(payload) {
  if (!activeExtractor) return;
  try {
    const result = await activeExtractor.extractMore(payload.reason);
    const units = result ? assignIndicesAndStrip(result.units) : [];
    const exhausted = result ? result.exhausted : true;

    lastSentUnits = lastSentUnits.concat(units);
    lastKnownExhausted = exhausted;

    await safeSendRuntimeMessage(
      makeEnvelope(MSG.APPEND_UNITS, TARGET.BACKGROUND, sessionId, { units, exhausted })
    );
  } catch (err) {
    log.error('extractMore failed', err);
    lastKnownExhausted = true;
    await safeSendRuntimeMessage(
      makeEnvelope(MSG.APPEND_UNITS, TARGET.BACKGROUND, sessionId, { units: [], exhausted: true })
    );
  }
}

/**
 * RESYNC_UNITS: background lost its in-memory Session.sentences array (a
 * service-worker restart, most commonly triggered by pausing long enough for
 * MV3 to evict the idle worker -- see session.js's recoverSessionForTab())
 * and is rebuilding a session from a bare persisted snapshot (cursor/rate/
 * contentKey only, no sentence data). Rather than treating this like a
 * buffer-low REQUEST_MORE_UNITS -- which for an 'article'-kind extractor
 * would hit extractMore()'s permanent `{units: [], exhausted: true}` stub
 * and strand the session with zero content, forever -- just resend
 * everything already extracted this page load. This content script's own
 * state was never affected by the background's restart, so there's nothing
 * to re-extract.
 */
async function handleResyncUnits() {
  await safeSendRuntimeMessage(
    makeEnvelope(MSG.APPEND_UNITS, TARGET.BACKGROUND, sessionId, {
      units: lastSentUnits,
      exhausted: lastKnownExhausted,
      source: lastSource,
    })
  );
}

/**
 * @param {number} requestId - value captured at the top of the
 *   handleHighlightSentence() call being checked
 * @returns {boolean} true if a newer HIGHLIGHT_SENTENCE has started since,
 *   meaning this call is superseded and must not touch shared state
 */
function isStaleHighlightRequest(requestId) {
  return requestId !== highlightRequestSeq;
}

/**
 * The §10 highlight/fallback protocol.
 * @param {import('../shared/types.js').HighlightSentencePayload} payload
 */
async function handleHighlightSentence(payload) {
  const requestId = ++highlightRequestSeq;
  const sentence = sentenceMap.get(payload.sentenceId);
  const widget = await getWidget();

  if (!sentence || !activeExtractor) {
    // Superseded while awaiting the widget module: a newer request already
    // owns activeHighlightId, so leave it alone and skip HIGHLIGHT_RESULT
    // entirely -- background/session.js's handler is a diagnostic sink, not
    // a per-request handshake, so silently no-op-ing here is safe.
    if (isStaleHighlightRequest(requestId)) return;
    await clearActiveHighlight();
    widget?.showTextFallback?.(payload.text);
    await safeSendRuntimeMessage(
      makeEnvelope(MSG.HIGHLIGHT_RESULT, TARGET.BACKGROUND, sessionId, {
        sentenceId: payload.sentenceId,
        index: payload.index,
        ok: false,
        reason: 'unmounted',
      })
    );
    return;
  }

  try {
    // Resuming from pause re-emits SENTENCE_STARTED for the sentence that was
    // already playing (the offscreen queue resets its startedEmitted flag on
    // pause -- see audio-queue.js pause()), so this handler runs again for a
    // sentence that is already highlighted and already on screen. Re-running
    // ensureVisible() there re-scrolls the page on every single pause->play,
    // which reads as jankiness. Skip the scroll when the request is for the
    // sentence we are already showing; the highlight below is idempotent.
    const isAlreadyActive = payload.sentenceId === activeHighlightId;
    if (!isAlreadyActive) {
      await activeExtractor.ensureVisible(sentence);
    }
    const anchor = await activeExtractor.resolveAnchor(sentence);

    // ensureVisible()/resolveAnchor() together can take anywhere from
    // near-instant to multiple seconds (extractor-dependent). If a later
    // HIGHLIGHT_SENTENCE has already resolved and become the active one
    // while we were awaiting those, we are stale: bail out now, before
    // touching the highlighter, activeHighlightId, or sending a result --
    // the newer request already did all of that correctly, and clearing or
    // re-highlighting on its behalf would be a visible backward jump.
    if (isStaleHighlightRequest(requestId)) return;

    if (anchor) {
      const highlighter = await getHighlighter();
      if (isStaleHighlightRequest(requestId)) return;
      // Nothing else clears the previous sentence's highlight, so without
      // this every read sentence would stay lit for the whole session.
      if (activeHighlightId && activeHighlightId !== payload.sentenceId) {
        highlighter?.clear?.(activeHighlightId);
      }
      await highlighter?.apply?.(anchor, {
        sentenceId: payload.sentenceId,
        style: currentSettings.highlightStyle,
      });
      // apply() is itself async and can race the same way; re-check right
      // before claiming ownership so a stale apply() never overwrites the
      // newer highlight it just finished painting over.
      if (isStaleHighlightRequest(requestId)) return;
      activeHighlightId = payload.sentenceId;
      (await getWordTracker())?.setSentence(payload.sentenceId, anchor);
      await safeSendRuntimeMessage(
        makeEnvelope(MSG.HIGHLIGHT_RESULT, TARGET.BACKGROUND, sessionId, {
          sentenceId: payload.sentenceId,
          index: payload.index,
          ok: true,
        })
      );
    } else {
      await clearActiveHighlight();
      widget?.showTextFallback?.(payload.text);
      await safeSendRuntimeMessage(
        makeEnvelope(MSG.HIGHLIGHT_RESULT, TARGET.BACKGROUND, sessionId, {
          sentenceId: payload.sentenceId,
          index: payload.index,
          ok: false,
          reason: 'no-anchor',
        })
      );
    }
  } catch (err) {
    log.error('highlight failed', err);
    if (isStaleHighlightRequest(requestId)) return;
    await clearActiveHighlight();
    widget?.showTextFallback?.(payload.text);
    await safeSendRuntimeMessage(
      makeEnvelope(MSG.HIGHLIGHT_RESULT, TARGET.BACKGROUND, sessionId, {
        sentenceId: payload.sentenceId,
        index: payload.index,
        ok: false,
        reason: 'error',
      })
    );
  }
}

/**
 * Play-from-selection resolver, handed to the widget so its Play button can
 * read just the text the user has selected on the page. Returns the index of
 * the first and last extracted sentence the selection touches ({index,
 * endIndex}); the session reads that span and then pauses. Returns null when
 * there's no usable selection (the common case) so Play keeps its normal
 * "start from the cursor / top" behavior.
 *
 * Deliberately uses only resolveAnchor(), never ensureVisible(): resolving an
 * anchor is a cheap, side-effect-free Range lookup, whereas ensureVisible()
 * scrolls the page, which must not happen merely from inspecting a selection.
 * @returns {Promise<{index:number, endIndex?:number}|null>}
 */
async function resolveSelectionStartIndex() {
  if (!activeExtractor || sentenceMap.size === 0) return null;

  let selection;
  try {
    selection = window.getSelection();
  } catch {
    return null;
  }
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const selectedText = selection.toString();
  if (!selectedText || !selectedText.trim()) return null;

  let selRange;
  try {
    selRange = selection.getRangeAt(0);
  } catch {
    return null;
  }
  if (!selRange || selRange.collapsed) return null;

  const startNode = selRange.startContainer;
  const startOffset = selRange.startOffset;
  const endNode = selRange.endContainer;
  const endOffset = selRange.endOffset;

  /**
   * True when there is real text between two DOM points, in that order.
   * A plain boundary comparison is not enough: a triple-click selects one
   * paragraph but puts the selection end at offset 0 of the NEXT block, and
   * a drag often starts in the whitespace after the previous sentence. Both
   * touch a neighbouring sentence without selecting a single word of it.
   */
  const hasTextBetween = (fromNode, fromOffset, toNode, toOffset) => {
    try {
      const probe = document.createRange();
      probe.setStart(fromNode, fromOffset);
      probe.setEnd(toNode, toOffset);
      // setEnd() before the start does not throw; it collapses the range.
      if (probe.collapsed) return false;
      return /\S/.test(probe.toString());
    } catch {
      return false;
    }
  };

  // Sentence indices are monotonic and document-ordered. Walk them in order
  // and keep every sentence that shares at least one selected word:
  //   - it ends after the selection starts, and
  //   - it starts before the selection ends.
  // The first hit is where reading starts, the last hit is where it stops.
  const ordered = Array.from(sentenceMap.values()).sort((a, b) => a.index - b.index);

  let firstIndex = null;
  let lastIndex = null;

  for (const sentence of ordered) {
    let range = null;
    try {
      const anchor = await activeExtractor.resolveAnchor(sentence);
      if (!anchor) continue;
      if (anchor.kind === 'range' && anchor.range) {
        range = anchor.range;
      } else if (anchor.kind === 'element' && anchor.element) {
        range = document.createRange();
        range.selectNode(anchor.element);
      }
    } catch {
      continue;
    }
    if (!range) continue;

    const endsAfterSelectionStart = hasTextBetween(startNode, startOffset, range.endContainer, range.endOffset);
    if (!endsAfterSelectionStart) continue; // whole sentence sits before the selection

    const startsBeforeSelectionEnd = hasTextBetween(range.startContainer, range.startOffset, endNode, endOffset);
    if (!startsBeforeSelectionEnd) {
      // First sentence past the selection end. Everything after it is
      // further still, so stop looking.
      if (firstIndex !== null) break;
      // The selection sits in a gap before this sentence (an image, a
      // caption that is not read). Start here; there is no end bound.
      firstIndex = sentence.index;
      break;
    }

    if (firstIndex === null) firstIndex = sentence.index;
    lastIndex = sentence.index;
  }

  if (firstIndex === null) return null;

  // Drop the native selection so it doesn't sit under the reading highlight
  // that's about to land on the same text.
  try {
    selection.removeAllRanges();
  } catch {
    /* ignore */
  }

  // endIndex present => read only the selected sentences, then pause.
  return lastIndex === null ? { index: firstIndex } : { index: firstIndex, endIndex: lastIndex };
}

/** Clear whatever highlight is currently applied, if any. */
async function clearActiveHighlight() {
  if (!activeHighlightId) return;
  const highlighter = await getHighlighter();
  highlighter?.clear?.(activeHighlightId);
  activeHighlightId = null;
  wordTracker?.clear();
}

async function handleClearHighlight(payload) {
  const highlighter = await getHighlighter();
  highlighter?.clear?.(payload?.sentenceId);
  if (payload?.sentenceId == null || payload.sentenceId === activeHighlightId) {
    activeHighlightId = null;
    wordTracker?.clear();
  }
}

async function forwardToWidget(type, payload) {
  const widget = await getWidget();
  widget?.onMessage?.(type, payload);
}

/**
 * Single content-side message endpoint. Routes background -> content
 * messages declared in shared_contracts §3.
 */
function onRuntimeMessage(env, _sender, sendResponse) {
  if (!isForTarget(env, TARGET.CONTENT)) return undefined;

  // ACTIVATE is what *establishes* the current session (each toolbar click
  // mints a fresh sessionId), so it must never be dropped by the stale-session
  // filter below — otherwise the second and every subsequent activation of a
  // tab would be silently ignored.
  if (
    env.type !== MSG.ACTIVATE &&
    env.sessionId != null &&
    sessionId != null &&
    env.sessionId !== sessionId
  ) {
    return undefined;
  }

  switch (env.type) {
    case MSG.ACTIVATE:
      if (env.sessionId) sessionId = env.sessionId;
      handleActivate();
      break;
    case MSG.SESSION_STARTED:
      sessionId = env.payload?.sessionId ?? sessionId;
      forwardToWidget(env.type, env.payload);
      break;
    case MSG.REQUEST_MORE_UNITS:
      handleRequestMoreUnits(env.payload);
      break;
    case MSG.RESYNC_UNITS:
      handleResyncUnits();
      break;
    case MSG.CHECK_ALIVE:
      // Another session's page never answers: see the filter above.
      sendResponse({ alive: !!activeExtractor || extracting });
      break;
    case MSG.HIGHLIGHT_SENTENCE:
      handleHighlightSentence(env.payload);
      break;
    case MSG.CLEAR_HIGHLIGHT:
      handleClearHighlight(env.payload);
      break;
    case MSG.SESSION_ENDED:
      lastPlaybackStatus = 'idle';
      clearActiveHighlight();
      forwardToWidget(env.type, env.payload);
      break;
    case MSG.PLAYBACK_PROGRESS:
      wordTracker?.onProgress(env.payload);
      widgetModule?.setProgress?.(env.payload);
      break;
    case MSG.PLAYBACK_STATE:
      lastPlaybackStatus = env.payload?.status ?? lastPlaybackStatus;
      if (lastPlaybackStatus !== 'playing') wordTracker?.setPlaying(false);
      forwardToWidget(env.type, env.payload);
      break;
    case MSG.RESUME_AVAILABLE:
    case MSG.TOAST:
      forwardToWidget(env.type, env.payload);
      break;
    default:
      log.debug('unhandled message', env.type);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Widget -> background control forwarding
// ---------------------------------------------------------------------------

/**
 * Registered with the widget module so its control callbacks (play/pause/
 * skip/seek/rate/options) get relayed to the background as CONTROL_* messages.
 * @param {string} controlType - one of MSG.CONTROL_*
 * @param {object} [payload]
 */
export function sendControl(controlType, payload = {}) {
  safeSendRuntimeMessage(makeEnvelope(controlType, TARGET.BACKGROUND, sessionId, payload));
}

// ---------------------------------------------------------------------------
// Boot + teardown
// ---------------------------------------------------------------------------

function announceContentReady() {
  const extractorId = activeExtractor?.id ?? null;
  safeSendRuntimeMessage(
    makeEnvelope(MSG.CONTENT_READY, TARGET.BACKGROUND, sessionId, {
      url: location.href,
      host: location.host,
      extractorId,
      title: document.title,
    })
  );
}

function teardown() {
  activeExtractor?.dispose?.();
  activeExtractor = null;
  sentenceMap.clear();
  nextSentenceIndex = 0;
  lastSentUnits = [];
  lastKnownExhausted = false;
  activeHighlightId = null;
  wordTracker?.clear();
  lastPlaybackStatus = 'idle';
  // Synchronous best-effort: only possible if the module was already loaded
  // (pagehide gives us no time to await a dynamic import).
  highlighterModule?.clearAll?.();
  // The widget must disappear on teardown (SPA navigation / pagehide), not
  // just on SESSION_ENDED — see src/content/ui/widget.js module doc. This is
  // a no-op if the widget was never mounted (widgetModule.unmount() only
  // acts on an existing singleton, never creates one). handleActivate()
  // always calls teardown() before mounting a fresh widget, so this never
  // races the next mount — mount()/unmount() are independent, idempotent.
  widgetModule?.unmount?.();
}

// ---------------------------------------------------------------------------
// Click a line in the article to play from there.
// ---------------------------------------------------------------------------

let lastPlaybackStatus = 'idle';
let pressPoint = null;

/** Things a click is meant for. A click on one of these never starts a read. */
const CLICK_IGNORE_SELECTOR =
  'a[href], button, input, textarea, select, summary, label, video, audio, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [contenteditable=""], [contenteditable="true"]';

/** A hand moves a little during a click. Past this many pixels it is a drag. */
const DRAG_PX = 10;
/** How far past the end of a line a click still means that line. */
const LINE_END_SLACK_PX = 24;

/**
 * @param {number} x
 * @param {number} y
 * @returns {{node: Node, offset: number}|null} the text position under the pointer
 */
function textPositionAt(x, y) {
  try {
    if (typeof document.caretPositionFromPoint === 'function') {
      const pos = document.caretPositionFromPoint(x, y);
      if (pos && pos.offsetNode) return { node: pos.offsetNode, offset: pos.offset };
    }
    if (typeof document.caretRangeFromPoint === 'function') {
      const range = document.caretRangeFromPoint(x, y);
      if (range) return { node: range.startContainer, offset: range.startOffset };
    }
  } catch {
    /* fall through */
  }
  return null;
}

/**
 * The browser gives a caret position even for a click on empty space far
 * from any text. Accept the click only when the pointer is on a line of this
 * text: on a word, on the space between two words, in the gap between two
 * lines, or just past the end of a line. A margin click stays a margin click.
 */
function isOnLine(node, x, y) {
  if (!node || node.nodeType !== Node.TEXT_NODE || !node.data.trim()) return false;
  try {
    const text = document.createRange();
    text.selectNodeContents(node);
    // The boxes hug the letters. The rest of the line height is a gap that
    // looks like text to the reader, so share it between the two lines.
    const lineHeight = parseFloat(getComputedStyle(node.parentElement).lineHeight) || 0;
    return Array.from(text.getClientRects()).some((r) => {
      const slackY = Math.max(3, (lineHeight - r.height) / 2 + 1);
      return (
        x >= r.left - LINE_END_SLACK_PX &&
        x <= r.right + LINE_END_SLACK_PX &&
        y >= r.top - slackY &&
        y <= r.bottom + slackY
      );
    });
  } catch {
    return false;
  }
}

/** The nearest ancestor that is laid out as a block: a paragraph, a cell. */
function blockOf(node) {
  let el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  while (el && getComputedStyle(el).display.startsWith('inline')) el = el.parentElement;
  return el;
}

/**
 * The sentence at a text position. A position between two sentences of one
 * paragraph (the space after a full stop) belongs to the closest one there.
 */
async function findSentenceAt(node, offset) {
  const ordered = Array.from(sentenceMap.values()).sort((a, b) => a.index - b.index);
  const block = blockOf(node);
  let before = null;
  for (const sentence of ordered) {
    try {
      const anchor = await activeExtractor.resolveAnchor(sentence);
      if (!anchor) continue;
      if (anchor.kind === 'range' && anchor.range) {
        const side = anchor.range.comparePoint(node, offset);
        if (side === 0) return sentence;
        if (!block?.contains(anchor.range.startContainer)) continue;
        // comparePoint: 1 = the click is after this sentence, -1 = before it.
        if (side > 0) before = sentence;
        else return before ?? sentence;
      } else if (anchor.kind === 'element' && anchor.element) {
        if (anchor.element.contains(node)) return sentence;
      }
    } catch {
      /* a detached range: try the next sentence */
    }
  }
  return before;
}

function selectedText() {
  try {
    const selection = window.getSelection();
    return selection && !selection.isCollapsed ? selection.toString().trim() : '';
  } catch {
    return '';
  }
}

function onPagePointerDown(e) {
  pressPoint = { x: e.clientX, y: e.clientY, selected: selectedText() };
}

/** False once Boyle was reloaded or updated: this page holds the old copy. */
function extensionIsAlive() {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

async function onPageClick(e) {
  if (!activeExtractor || !sessionId || sentenceMap.size === 0) return;
  // No live session (not started yet, or closed): the page keeps its clicks.
  if (lastPlaybackStatus === 'idle' || lastPlaybackStatus === 'stopped') return;
  if (e.button !== 0 || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  // The second click of a double click: the first one already moved the reading.
  if (e.detail > 1) return;
  // A drag selects text. It is not a click on a line.
  if (pressPoint && Math.hypot(e.clientX - pressPoint.x, e.clientY - pressPoint.y) > DRAG_PX) return;
  const target = e.target;
  if (!(target instanceof Element) || target.closest(CLICK_IGNORE_SELECTOR)) return;
  if (target.closest('#boyle-root, #boyle-resume-root, #boyle-timer')) return;
  // Text that this press selected. Some pages keep an older selection alive
  // through a click; that one says nothing about this click.
  const selected = selectedText();
  if (selected && selected !== pressPoint?.selected) return;

  const pos = textPositionAt(e.clientX, e.clientY);
  if (!pos || !isOnLine(pos.node, e.clientX, e.clientY)) return;

  if (!extensionIsAlive()) {
    widgetModule?.onMessage?.(MSG.TOAST, {
      level: 'info',
      message: 'Boyle was updated. Reload this page to keep reading.',
    });
    return;
  }

  const extractorAtClick = activeExtractor;
  const sentence = await findSentenceAt(pos.node, pos.offset);
  if (activeExtractor !== extractorAtClick) return;
  if (!sentence) {
    log.info('click on text that is not part of the reading');
    return;
  }

  log.info('click on a line: play from sentence', sentence.index);
  sendControl(MSG.CONTROL_SEEK, { index: sentence.index });
  if (lastPlaybackStatus !== 'playing' && lastPlaybackStatus !== 'buffering') {
    sendControl(MSG.CONTROL_PLAY, {});
  }
  // The voice can need a few seconds. Light up the line now, so the reader
  // sees that the click worked.
  handleHighlightSentence({ sentenceId: sentence.id, index: sentence.index, text: sentence.text });
}

/** X routes that open on top of the page being read and leave it mounted. */
const X_OVERLAY_PATH_RE = /(\/(photo|video)\/\d+\/?$)|(^\/compose\/)|(^\/intent\/)|(^\/i\/(display|keyboard_shortcuts|flow)\b)/i;
const X_HOST_RE = /(^|\.)(x|twitter)\.com$/i;

/**
 * The part of a URL that identifies "which view is this". The hash is left
 * out everywhere: a table-of-contents link or a scroll-spy that rewrites
 * `#section` as the reader moves is the same page. The query string is left
 * out too, except on X (search results live in `?q=`): many sites rewrite
 * tracking parameters with replaceState while the page is being read, and
 * that must not end a session.
 * @param {Location|URL} loc
 * @returns {string}
 */
function navigationKey(loc) {
  const path = (loc.pathname || '/').replace(/\/+$/, '') || '/';
  const isX = X_HOST_RE.test(loc.hostname || '');
  return `${loc.origin}${path}${isX ? loc.search || '' : ''}`;
}

function watchForSpaNavigation() {
  // SPA route changes (X, Substack's reader, most app-like sites) swap the
  // view without a page load, so pagehide never fires.
  //
  // The pushState patch below is kept, but it cannot be the only signal: a
  // content script runs in an isolated world with its own `history`
  // wrapper, so calls the PAGE makes to pushState never pass through the
  // patched function. With only that patch and popstate, clicking from one
  // tweet to another went undetected, and the session kept reading and
  // highlighting against a view that was gone. A cheap poll of the URL
  // sees every kind of same-document navigation, whichever world made it.
  const checkUrl = () => {
    if (location.href === lastUrl) return;

    const previousUrl = lastUrl;
    let previousKey = previousUrl;
    try {
      previousKey = navigationKey(new URL(previousUrl));
    } catch {
      /* keep the raw href */
    }

    // A photo viewer or the compose box opening over the page being read is
    // not a navigation away from it: the content underneath stays mounted.
    // Do not record the overlay URL either, so closing it is a no-op too.
    if (X_HOST_RE.test(location.hostname) && X_OVERLAY_PATH_RE.test(location.pathname)) return;

    lastUrl = location.href;
    if (navigationKey(location) === previousKey) return; // hash/query-only change

    log.debug('SPA navigation detected', { from: previousUrl, to: lastUrl });

    // Local teardown alone only clears this content script's own state;
    // the background session (session.js) has no other way to learn the
    // view it's reading just disappeared. Tell it via the same CONTROL_STOP
    // the widget's Stop button sends, so it ends the session the normal
    // way (SESSION_ENDED/CLEAR_HIGHLIGHT flow back as usual) instead of
    // being left running against a torn-down view. No-op background-side
    // if there's no active session (or it belongs to a different tab).
    if (sessionId) {
      sendControl(MSG.CONTROL_STOP);
    }

    teardown();
  };

  window.addEventListener('popstate', checkUrl);

  const originalPushState = history.pushState;
  history.pushState = function patchedPushState(...args) {
    const result = originalPushState.apply(this, args);
    checkUrl();
    return result;
  };

  setInterval(checkUrl, 600);
}

/**
 * Keep `currentSettings` fresh mid-session. Mutated IN PLACE because
 * extractors hold a reference to the very object handed to init(ctx) and
 * re-read it on each call (see article.js `this._settings`), so an in-place
 * update is what makes a live autoScroll toggle actually take effect.
 */
function watchSettings() {
  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      const change = changes[SETTINGS_KEY];
      if (!change || !change.newValue) return;
      Object.assign(currentSettings, change.newValue);
      applySettings();
    });
  } catch (err) {
    log.debug('could not subscribe to settings changes', err);
  }
}

function boot() {
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  watchSettings();
  window.addEventListener('pagehide', teardown);
  window.addEventListener('pointerdown', onPagePointerDown, true);
  window.addEventListener('click', onPageClick, true);
  watchForSpaNavigation();
  announceContentReady();
  log.debug('content main booted', { url: location.href });
}

boot();
