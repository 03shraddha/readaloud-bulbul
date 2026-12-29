/**
 * src/background/session.js
 *
 * The authoritative Session object (shared_contracts §2/§3/§4/§9). Holds the
 * flat sentence array indexed by Sentence.index, per-unit metadata, cursor,
 * status, rate and exhausted flag; implements START_READING, APPEND_UNITS,
 * every CONTROL_* transition, and the exact skip/seek sequence from §9
 * (mutate cursor -> AUDIO_FLUSH{fromIndex} -> reset prefetch -> re-enqueue).
 * Emits PLAYBACK_STATE on every state change and HIGHLIGHT_SENTENCE on
 * SENTENCE_STARTED.
 *
 * This module tracks a single active session at a time (module-level
 * `current`), matching the product model of "read this one page aloud" and
 * the fact that there is exactly one offscreen document / audio pipeline.
 * Activating a new tab implicitly ends whatever session was running.
 */

import { MSG, TARGET, makeEnvelope, safeSendTabMessage } from '../shared/messages.js';
import {
  RATES,
  DEFAULT_RATE,
  SESSION_SNAPSHOT_TTL_MS,
  DEFAULT_CHARS_PER_SECOND,
} from '../shared/constants.js';
import { createLogger } from '../shared/logger.js';
import { PrefetchQueue } from './prefetch-queue.js';
import * as offscreenManager from './offscreen-manager.js';
import * as persistence from './persistence.js';

const log = createLogger('background:session');

const MIN_RATE = Math.min(...RATES);
const MAX_RATE = Math.max(...RATES);
const MAX_READ_STATUS_IDS = 500;

/** No sign of life from the player for this long while it should be playing:
 * check it. Ticks normally arrive about four times a second. */
const AUDIO_WATCHDOG_MS = 4000;
/** Restarts to try before the session pauses and tells the reader. */
const AUDIO_WATCHDOG_TRIES = 3;

/** The default speech speed counts as this much measured audio, so one short
 * line ("October 9, 2026") cannot throw off the time-left estimate. */
const SPEED_PRIOR_SECONDS = 30;

/** @returns {string} */
function genSessionId() {
  const rand = Math.random().toString(36).slice(2, 6);
  return `s_${Date.now()}_${rand}`;
}

/**
 * @param {*} rate
 * @returns {number}
 */
function clampRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n)) return DEFAULT_RATE;
  return Math.min(MAX_RATE, Math.max(MIN_RATE, n));
}

/**
 * @returns {import('../shared/types.js').PlaybackState}
 */
function idlePlaybackState() {
  return {
    sessionId: null,
    status: 'idle',
    index: -1,
    sentenceId: null,
    unitId: null,
    unitLabel: null,
    currentText: '',
    totalSentences: 0,
    exhausted: false,
    rate: persistence.getCachedSettings()?.rate ?? DEFAULT_RATE,
    queuedAhead: 0,
    contentKey: null,
    kind: null,
    error: null,
    title: null,
    progress: null,
    secondsLeft: null,
  };
}

class Session {
  /**
   * @param {{sessionId:string, tabId:number}} params
   */
  constructor({ sessionId, tabId }) {
    this.sessionId = sessionId;
    this.tabId = tabId;

    this.contentKey = null;
    this.contentHash = null;
    this.kind = null;
    this.title = null;
    this.url = null;

    /** @type {Array<import('../shared/types.js').Sentence & {unitId:string}>} sparse, indexed by Sentence.index */
    this.sentences = [];
    /** @type {Map<string, {kind:string, label:string|null, meta:object}>} */
    this.unitMeta = new Map();

    this.cursor = -1;
    this.status = 'extracting';
    this.rate = persistence.getCachedSettings()?.rate ?? DEFAULT_RATE;
    this.exhausted = false;
    this.totalSentences = 0;
    this.error = null;
    this.destroyed = false;
    /** Whether handleControlPlay() has ever run -- lets the very first Play
     * show 'buffering' (audio may genuinely still be in flight) while a
     * later resume-from-pause shows 'playing' immediately (it was already
     * flowing before the pause). See handleControlPlay(). */
    this.everPlayed = false;

    /** Generation counter: increments on each seekTo(), used to ignore
     * stale SENTENCE_STARTED events that arrive after a seek (especially
     * backwards seeks where in-flight audio events could move cursor forward
     * again, undoing the back navigation). See handleSentenceStarted(). */
    this.seekGeneration = 0;

    /** Last offscreen init-generation this session observed, or null before
     * its first ensureOffscreenReady(). See offscreenWasReinitialized(). */
    this.offscreenGeneration = null;

    /** Selection-only read: the last Sentence.index to play before pausing,
     * or null for an ordinary read. Set by a CONTROL_SEEK that carries
     * endIndex; cleared by any other seek/skip and by finishBoundedRead(). */
    this.stopAfterIndex = null;

    /** Where inside the current sentence the audio is, from the offscreen
     * player's PLAYBACK_TICK: {index, ms}. Used to pick a sentence up
     * mid-way when its audio has to be sent again after a long pause. See
     * resumeOffsetFor(). */
    this.playhead = null;

    /** Rebuilt after a service-worker restart, and the audio was playing when
     * the old worker died. The next event from the player continues it. */
    this.wasPlaying = false;
    /** Continue playback as soon as the content script has sent the text. */
    this.playWhenLoaded = false;

    /** @type {ReturnType<typeof setTimeout>|null} see armAudioWatchdog() */
    this.audioWatchdog = null;
    this.audioWatchdogTries = 0;

    /** @type {Map<number, number|null>} index -> durationHintMs, cleared once consumed */
    this.durationHints = new Map();
    // For the progress bar: charPrefix[i] is the count of characters in the
    // sentences before sentence i. Built lazily, dropped when units change.
    this.charPrefix = null;
    // Measured speech speed at 1x, for the "About N min left" label.
    this.measuredChars = 0;
    this.measuredMs = 0;

    // X/Twitter-only resume anchors (see shared_contracts §7).
    this.lastStatusId = null;
    /** @type {string[]} */
    this.readStatusIds = [];

    this.prefetchQueue = new PrefetchQueue(this);
  }

  /** @param {object} envelope */
  sendToTab(envelope) {
    if (this.tabId == null) return;
    safeSendTabMessage(this.tabId, envelope);
  }

  /**
   * Store freshly-arrived units' sentences into the flat, index-keyed array
   * and record per-unit metadata. Indices are assigned monotonically by
   * content/main.js and never reused, so appends are simple in-place writes.
   * @param {import('../shared/types.js').ReadUnit[]} units
   */
  ingestUnits(units) {
    this.charPrefix = null;
    for (const unit of units || []) {
      this.unitMeta.set(unit.id, { kind: unit.kind, label: unit.label, meta: unit.meta });
      for (const sentence of unit.sentences || []) {
        this.sentences[sentence.index] = { ...sentence, unitId: unit.id };
        if (sentence.index + 1 > this.totalSentences) {
          this.totalSentences = sentence.index + 1;
        }
      }
    }
  }

  /**
   * @param {import('../shared/types.js').StartReadingPayload} payload
   */
  applyStartReading(payload) {
    this.contentKey = payload.contentKey;
    this.contentHash = payload.contentHash;
    this.kind = payload.kind;
    this.title = payload.title;
    this.url = payload.url;
    this.exhausted = !!payload.exhausted;

    this.ingestUnits(payload.units);
    this.cursor = payload.startIndex ?? 0;

    this.sendToTab(
      makeEnvelope(MSG.SESSION_STARTED, TARGET.CONTENT, this.sessionId, {
        sessionId: this.sessionId,
        contentKey: this.contentKey,
        startIndex: this.cursor,
        totalSentences: this.totalSentences,
      })
    );
  }

  /**
   * Best-effort resume: apply a stored progress record on top of a
   * just-started session, if it still applies.
   * @param {import('../shared/types.js').ProgressRecord|null} record
   * @returns {boolean} true if a cursor was actually resumed from `record`;
   *   false if there was nothing to apply (no record, rejected as stale,
   *   or no matching position found) -- callers use this to decide whether
   *   a more precise fallback lookup is worth trying. See handleStartReading().
   */
  tryApplyResume(record) {
    if (!record) return false;

    if (this.kind === 'article') {
      if (!persistence.isArticleResumeValid(this, record)) {
        this.sendToTab(
          makeEnvelope(MSG.TOAST, TARGET.CONTENT, this.sessionId, {
            level: 'info',
            message: 'This article changed since you last read it — starting from the top.',
          })
        );
        return false;
      }
      const clamped = Math.min(Math.max(record.index || 0, 0), Math.max(this.totalSentences - 1, 0));
      this.cursor = clamped;
      return true;
    }

    if (this.kind === 'twitter') {
      const firstUnitMeta = this.sentences[0] ? this.unitMeta.get(this.sentences[0].unitId) : null;
      if (firstUnitMeta?.meta?.isArticleView) {
        // X's long-form Article view has no reliable per-sentence resume
        // anchor (its title/body units carry no tweet statusId at all) --
        // and jumping the cursor to wherever a stale lastStatusId happens
        // to match among the regular tweets/replies below the article is
        // actively wrong, not just imprecise: it skips the article outright
        // and yanks the page down to an unrelated tweet. Always start a
        // fresh Article read at the top instead of guessing.
        return false;
      }

      this.lastStatusId = record.lastStatusId || null;
      this.readStatusIds = Array.isArray(record.readStatusIds) ? record.readStatusIds.slice(-MAX_READ_STATUS_IDS) : [];

      if (this.lastStatusId) {
        const idx = this.sentences.findIndex(
          (s) => s && this.unitMeta.get(s.unitId)?.meta?.statusId === this.lastStatusId
        );
        if (idx !== -1) {
          this.cursor = Math.min(idx + 1, Math.max(this.totalSentences - 1, 0));
          return true;
        }
      }
      return false;
    }

    return false;
  }

  /**
   * Extraction is done and the session is ready, but nothing AUDIBLE
   * happens until the user actually presses Play (handleControlPlay) --
   * activating the extension should never start audio on its own.
   *
   * Synthesis DOES start now, though, silently: fetching/queuing audio
   * makes no sound by itself (the offscreen AudioQueue only actually plays
   * once handleControlPlay's AUDIO_PLAY sets its wantsPlay flag), and
   * warming the pipeline now -- while the widget just sits there paused,
   * waiting on the user -- means the first sentence's audio is usually
   * already in hand by the time Play is pressed, instead of that whole
   * network round-trip happening visibly after the click.
   */
  markReady() {
    if (this.status === 'stopped' || this.destroyed) return;
    log.info('session ready', this.sessionId, 'sentences', this.sentences?.length, 'cursor', this.cursor);
    this.status = 'paused';
    this.emitPlaybackState();

    // "Prepare audio on open": make the first sentences now, so Play starts
    // at once. When the setting is off, nothing is sent to the voice server
    // until the reader presses Play.
    if (persistence.getCachedSettings()?.prepareAudio !== false) {
      this.prefetchQueue.start(this.cursor);
    }
  }

  /**
   * @param {import('../shared/types.js').AppendUnitsPayload} payload
   */
  appendUnits(payload) {
    // Only the RESYNC_UNITS reply carries these: a session rebuilt from a
    // snapshot knows its contentKey but not what it is reading.
    if (payload.source) {
      this.kind = this.kind ?? payload.source.kind ?? null;
      this.title = this.title ?? payload.source.title ?? null;
      this.url = this.url ?? payload.source.url ?? null;
      this.contentHash = this.contentHash ?? payload.source.contentHash ?? null;
    }
    this.ingestUnits(payload.units);
    this.exhausted = !!payload.exhausted;

    if (this.playWhenLoaded && this.totalSentences > 0) {
      this.playWhenLoaded = false;
      if (this.exhausted && this.cursor >= this.totalSentences) {
        this.endSession('completed');
        return;
      }
      this.handleControlPlay(); // also starts the prefetch queue
      return;
    }
    // A recovered-from-snapshot session (see recoverSessionForTab()) starts
    // with prefetchQueue.stopped still true -- it deliberately never called
    // start() because it had no sentences to fill with yet, only a bare
    // cursor. This first APPEND_UNITS (the RESYNC_UNITS reply) is what
    // actually gives it real content, so bootstrap the queue now instead of
    // onUnitsAppended(), which is a no-op against a queue that was never
    // started (fill() bails immediately on `stopped`).
    if (this.prefetchQueue.stopped) {
      this.prefetchQueue.start(this.cursor);
    } else {
      this.prefetchQueue.onUnitsAppended();
    }
    if (payload.source) this.emitPlaybackState();
  }

  /**
   * The service worker restarted while the audio page kept playing. Its
   * events are the proof that audio runs, and they carry a position newer
   * than the snapshot: continue from there.
   * @param {number} index
   * @param {{index:number, ms:number, durationMs:number|null}|null} playhead
   */
  continueAfterRestart(index, playhead) {
    this.wasPlaying = false;
    this.cursor = index;
    this.playhead = playhead;
    if (this.totalSentences > 0) this.handleControlPlay();
    else this.playWhenLoaded = true;
  }

  /**
   * The player ran out of audio before sentence `index` was ready.
   * @param {number} index
   */
  waitForSentence(index) {
    if (this.status !== 'playing' || !this.sentences[index]) return;
    // The cursor must move first: while buffering, a SENTENCE_STARTED ahead
    // of the cursor is treated as stale.
    this.cursor = index;
    this.playhead = null;
    this.status = 'buffering';
    this.emitPlaybackState();
  }

  // --- audio watchdog ---------------------------------------------------------

  /**
   * Chrome can close the audio page, or a clip can hang, without any event.
   * The player then showed "playing" forever while nothing moved. Every sign
   * of life re-arms this timer; when it runs out, restart from the playhead.
   */
  armAudioWatchdog() {
    clearTimeout(this.audioWatchdog);
    this.audioWatchdog = setTimeout(() => this.checkAudioAlive(), AUDIO_WATCHDOG_MS);
  }

  checkAudioAlive() {
    if (this.destroyed || (this.status !== 'playing' && this.status !== 'buffering')) return;
    const queue = this.prefetchQueue;
    // Silence with a known cause: audio is being made, or text is loading.
    if (queue.inFlight.size > 0 || queue.awaitingMoreUnits || queue.backendDown || this.sentences.length === 0) {
      this.armAudioWatchdog();
      return;
    }

    this.audioWatchdogTries += 1;
    log.warn('no sign of life from the player', { index: this.cursor, attempt: this.audioWatchdogTries });
    if (this.audioWatchdogTries > AUDIO_WATCHDOG_TRIES) {
      this.audioWatchdogTries = 0;
      this.handleControlPause();
      this.sendToTab(
        makeEnvelope(MSG.TOAST, TARGET.CONTENT, this.sessionId, {
          level: 'error',
          message: 'The audio stopped. Press Play to continue from here.',
        })
      );
      return;
    }
    // Rebuilds a closed audio page and sends the audio again. If the page is
    // still there but holds nothing to play, the second try sends it again.
    if (this.audioWatchdogTries > 1) this.reseedOffscreenAudio();
    this.handleControlPlay();
  }

  // --- offscreen document lifetime ------------------------------------------

  /**
   * Call right after every `await offscreenManager.ensureOffscreenReady()`.
   *
   * Chrome closes an offscreen document created with the AUDIO_PLAYBACK
   * reason once it has gone ~30s without actually playing audio -- and it
   * does so silently, with no event this extension can listen for. A pause
   * longer than that (or a long first read where the user never presses Play)
   * therefore destroys the document behind our back. ensureOffscreenReady()
   * then transparently recreates it and re-sends OFFSCREEN_INIT, which calls
   * AudioQueue.reset(): the replacement queue is EMPTY.
   *
   * That empty queue is what made Play-after-a-long-pause do nothing at all.
   * Every sentence background had already handed over is sitting in
   * prefetchQueue.dispatched, which only ever drains on SENTENCE_ENDED -- and
   * those sentences no longer exist anywhere, so that event never comes.
   * queuedAhead stays pinned at PREFETCH_AHEAD, fill() refuses to fetch
   * anything more, AUDIO_PLAY sets wantsPlay on a queue with nothing in it,
   * and the session sits silent forever with no error surfaced.
   *
   * @returns {boolean} true if the document was (re)initialized since this
   *   session last looked, meaning the caller must re-seed it.
   */
  offscreenWasReinitialized() {
    const generation = offscreenManager.getOffscreenGeneration();
    const previous = this.offscreenGeneration;
    this.offscreenGeneration = generation;
    // A null `previous` is this session's FIRST look, i.e. the init that
    // belongs to it -- nothing was lost, so there is nothing to re-seed.
    return previous !== null && previous !== generation;
  }

  /**
   * Re-synthesize from the playhead into a freshly-created offscreen
   * document. The audio for the current sentence is gone with the old
   * document, so playback restarts at the beginning of that sentence rather
   * than mid-word -- there is no byte left anywhere to resume from.
   */
  reseedOffscreenAudio() {
    if (this.destroyed || this.status === 'stopped') return;
    log.info('offscreen document was replaced; re-seeding audio from the playhead', {
      sessionId: this.sessionId,
      index: this.cursor,
    });
    if (this.status !== 'paused') {
      this.status = 'buffering';
      this.emitPlaybackState();
    }
    this.prefetchQueue.start(Math.max(0, this.cursor));
  }

  // --- CONTROL_* transitions -------------------------------------------------

  handleControlPlay() {
    log.info('Play pressed; status', this.status, 'cursor', this.cursor);
    if (this.status === 'stopped' || this.status === 'error' || this.destroyed) return;
    if (this.exhausted && this.totalSentences === 0) {
      // Nothing will ever play, so do not show "loading".
      this.sendToTab(
        makeEnvelope(MSG.TOAST, TARGET.CONTENT, this.sessionId, {
          level: 'info',
          message: 'Boyle found no text to read on this page.',
        })
      );
      return;
    }
    this.wasPlaying = false;
    this.armAudioWatchdog();

    // If a REQUEST_MORE_UNITS was left outstanding with its stall timer
    // deferred (fired while paused; see PrefetchQueue._armStallTimer()),
    // resuming is exactly the moment to give it a fresh 15s window -- so a
    // still-never-arriving response can eventually end the session instead
    // of hanging forever now that playback is live again.
    this.prefetchQueue.rearmStallTimerIfAwaiting();
    this.prefetchQueue.resumeAfterBackendDown();
    // With "Prepare audio on open" off, the queue has not started yet.
    if (this.prefetchQueue.stopped) this.prefetchQueue.start(this.cursor);

    // First-ever Play: markReady() already started prefetching but audio
    // may genuinely still be in flight, so show 'buffering' rather than
    // claim 'playing' early. A later resume-from-pause was already flowing
    // before the pause, so it can go straight to 'playing' (unless a
    // buffer-low re-fetch is already in progress -- don't clobber that).
    if (!this.everPlayed) {
      this.everPlayed = true;
      this.status = 'buffering';
    } else if (this.status !== 'buffering') {
      this.status = 'playing';
    }
    this.emitPlaybackState();

    offscreenManager
      .ensureOffscreenReady(this.sessionId, this.rate, this.cursor)
      .then(() => {
        if (this.destroyed) return;
        // AUDIO_PLAY first, unconditionally: it only sets wantsPlay, so on a
        // replacement document it arms the empty queue to start the instant
        // the re-seeded audio lands, instead of arriving after it and
        // leaving the first re-fetched sentence sitting there loaded but
        // paused.
        offscreenManager.sendToOffscreen(makeEnvelope(MSG.AUDIO_PLAY, TARGET.OFFSCREEN, this.sessionId, {}));
        if (this.offscreenWasReinitialized()) this.reseedOffscreenAudio();
      })
      .catch((err) => {
        // Without this, a failed offscreen-document handshake (rare, but
        // e.g. a stale document Chrome refuses to recreate) left AUDIO_PLAY
        // never sent at all -- status stuck on 'buffering' forever, no
        // error surfaced anywhere, indistinguishable from "Play does
        // nothing". Recover to 'paused' so the button is honest and another
        // press can retry, and tell the user something actually went wrong.
        log.error('failed to start offscreen playback', err);
        if (this.destroyed) return;
        this.status = 'paused';
        this.emitPlaybackState();
        this.sendToTab(
          makeEnvelope(MSG.TOAST, TARGET.CONTENT, this.sessionId, {
            level: 'error',
            message: 'Could not start audio playback. Try Play again.',
          })
        );
      });

    persistence.scheduleProgressSave(this);
  }

  handleControlPause() {
    if (this.status === 'stopped' || this.status === 'error' || this.destroyed) return;
    this.wasPlaying = false;
    this.playWhenLoaded = false;
    this.status = 'paused';
    offscreenManager.sendToOffscreen(makeEnvelope(MSG.AUDIO_PAUSE, TARGET.OFFSCREEN, this.sessionId, {}));
    this.emitPlaybackState();
    persistence.flushProgress(this);
  }

  /**
   * The TTS backend did not answer at all. Pause where we are and tell the
   * reader, so nothing is skipped. Play tries again.
   * @param {string} [message] - when it did answer, but refuses to work
   */
  handleBackendUnreachable(message) {
    if (this.status === 'stopped' || this.destroyed) return;
    const base = persistence.getCachedSettings()?.backendBaseUrl || 'the backend';
    this.status = 'paused';
    offscreenManager.sendToOffscreen(makeEnvelope(MSG.AUDIO_PAUSE, TARGET.OFFSCREEN, this.sessionId, {}));
    this.emitPlaybackState();
    this.sendToTab(
      makeEnvelope(MSG.TOAST, TARGET.CONTENT, this.sessionId, {
        level: 'error',
        message: message || `Cannot reach the voice server at ${base}. Press Play to try again. If this continues, run "npm run service:install" in the Boyle folder.`,
        code: message ? 'REFUSED' : 'NETWORK',
      })
    );
  }

  handleControlToggle() {
    if (this.status === 'playing' || this.status === 'buffering') {
      this.handleControlPause();
    } else {
      this.handleControlPlay();
    }
  }

  /**
   * @param {'user-stop'|'completed'|'navigation'|'error'} [reason]
   */
  handleControlStop(reason = 'user-stop') {
    this.endSession(reason);
  }

  /**
   * @param {import('../shared/types.js').ControlSkipPayload} payload
   */
  handleControlSkip(payload) {
    const direction = payload?.direction;
    const granularity = payload?.granularity;

    let newIndex;
    if (granularity === 'unit') {
      newIndex = this.findUnitBoundaryIndex(direction);
    } else {
      newIndex = direction === 'next' ? this.cursor + 1 : this.cursor - 1;
    }

    this.seekTo(Math.max(0, newIndex));
  }

  /**
   * @param {import('../shared/types.js').ControlSeekPayload} payload
   */
  handleControlSeek(payload) {
    // The progress slider sends a fraction of the whole text (0 to 1).
    const fraction = Number(payload?.fraction);
    const idx =
      payload?.index == null && Number.isFinite(fraction)
        ? this.indexForFraction(fraction)
        : Math.max(0, Math.floor(Number(payload?.index)) || 0);
    // endIndex makes this a selection-only read: play idx..endIndex, then
    // pause. Anything that is not a whole number at or after idx is ignored
    // and the seek behaves as it always did.
    const end = Number(payload?.endIndex);
    const stopAfter = Number.isInteger(end) && end >= idx ? end : null;
    this.seekTo(idx, { stopAfter });
  }

  /**
   * The selected text has been read to its end (PrefetchQueue saw the
   * offscreen queue run dry at the bound). Pause on the sentence after it,
   * so the next Play carries on from there.
   */
  finishBoundedRead() {
    const bound = this.stopAfterIndex;
    this.stopAfterIndex = null;
    if (bound == null || this.destroyed || this.status === 'stopped') return;

    const next = bound + 1;
    if (this.exhausted && next >= this.totalSentences) {
      this.endSession('completed');
      return;
    }

    // Offscreen ended the bound sentence and now waits on `next`, so the
    // two cursors agree again.
    this.cursor = next;
    this.playhead = null;
    this.status = 'paused';
    offscreenManager.sendToOffscreen(makeEnvelope(MSG.AUDIO_PAUSE, TARGET.OFFSCREEN, this.sessionId, {}));
    this.emitPlaybackState();
    this.sendToTab(
      makeEnvelope(MSG.TOAST, TARGET.CONTENT, this.sessionId, {
        level: 'info',
        message: 'Finished the selected text. Press Play to keep reading.',
      })
    );
    persistence.flushProgress(this);

    // Warm the sentences after the selection while paused, same as
    // markReady() does at session start.
    this.prefetchQueue.fill();
  }

  /**
   * Offset (ms) at which offscreen should start sentence `index`, or 0 to
   * start at its first word.
   *
   * Non-zero only for the sentence the playhead is inside. That sentence is
   * dispatched a second time in exactly one situation: its audio was lost
   * (Chrome closed the idle offscreen document during a pause, or the
   * service worker restarted). A skip or seek clears the playhead first, so
   * those always start a sentence from the top. If offscreen still holds
   * the sentence, it ignores the duplicate and this value is never used.
   * @param {number} index
   * @returns {number}
   */
  resumeOffsetFor(index) {
    const head = this.playhead;
    if (!head || head.index !== index || index !== this.cursor) return 0;
    // Under a second in, restarting the sentence is cleaner than seeking.
    if (!(head.ms > 1000)) return 0;
    // Step back a little so the first word heard is whole.
    return Math.max(0, Math.round(head.ms - 250));
  }

  /**
   * @param {import('../shared/types.js').ControlSetRatePayload} payload
   */
  handleControlSetRate(payload) {
    this.rate = clampRate(payload?.rate);
    offscreenManager.sendToOffscreen(
      makeEnvelope(MSG.AUDIO_SET_RATE, TARGET.OFFSCREEN, this.sessionId, { rate: this.rate })
    );
    persistence.updateSetting('rate', this.rate);
    this.emitPlaybackState();
    persistence.scheduleProgressSave(this);
  }

  /**
   * The exact skip/seek sequence from shared_contracts §9: mutate cursor ->
   * AUDIO_FLUSH{fromIndex} -> reset prefetch -> re-enqueue.
   *
   * Increments seekGeneration to invalidate any in-flight SENTENCE_STARTED
   * events from before this seek (especially important for backwards seeks,
   * where audio events could move the cursor forward again and undo the
   * navigation).
   * @param {number} newIndex
   * @param {{stopAfter?: number|null}} [opts] - stopAfter makes this a
   *   selection-only read (see stopAfterIndex). Every seek without it
   *   returns the session to an ordinary, unbounded read.
   */
  seekTo(newIndex, opts = {}) {
    // Seeking past the end of finished content would leave the prefetch queue
    // waiting on a sentence that can never arrive (`exhausted` means no
    // APPEND_UNITS is coming), stranding the session in 'buffering' forever.
    let target = Math.max(0, newIndex);
    if (this.exhausted && this.totalSentences > 0) {
      target = Math.min(target, this.totalSentences - 1);
    }

    this.cursor = target;
    this.seekGeneration++;
    // A seek always starts its target sentence from the first word.
    this.playhead = null;
    this.stopAfterIndex =
      Number.isInteger(opts.stopAfter) && opts.stopAfter >= target ? opts.stopAfter : null;

    // AUDIO_FLUSH must actually reach a live offscreen document. Sending it
    // blind (as this used to) silently vanishes into safeSendRuntimeMessage's
    // ignored "no receiver" error if the document hasn't been created yet —
    // e.g. the user skips ahead several times right after the article loads,
    // before the very first prefetch's ensureOffscreenReady() call has
    // resolved. When that happens the offscreen AudioQueue's cursor is left
    // stuck at whatever it was last initialized to; _pump() then refuses to
    // ever promote any of the newly-synthesized sentences at the skip
    // target, because none of their indices match that stale cursor. Play
    // afterwards shows 'buffering' forever, with the target sentence (and
    // several past it) already synthesized and sitting unused. Routing the
    // flush through ensureOffscreenReady() (same as handleControlPlay()
    // does for AUDIO_PLAY) guarantees the document exists first, and if it
    // still needed creating, seeds it with the CURRENT target rather than
    // whatever cursor value was captured back when the document creation
    // was first kicked off.
    offscreenManager
      .ensureOffscreenReady(this.sessionId, this.rate, target)
      .then(() => {
        // Result deliberately discarded: prefetchQueue.start(target) below
        // already re-seeds everything a replacement document would need.
        // Recording the generation here is what stops the NEXT Play from
        // seeing a stale value and redundantly restarting the queue on top
        // of this seek. See offscreenWasReinitialized().
        this.offscreenWasReinitialized();
        offscreenManager.sendToOffscreen(
          makeEnvelope(MSG.AUDIO_FLUSH, TARGET.OFFSCREEN, this.sessionId, { fromIndex: target })
        );
      })
      .catch((err) => {
        log.error('failed to ensure offscreen ready for seek', err);
      });

    this.prefetchQueue.start(target);

    if (this.status !== 'paused' && this.status !== 'stopped') {
      this.status = 'buffering';
    }

    this.emitPlaybackState();
    persistence.scheduleProgressSave(this);
  }

  /**
   * Find the first sentence index belonging to the next/previous ReadUnit
   * relative to the current cursor (used for granularity:'unit' skips).
   * @param {'next'|'prev'} direction
   * @returns {number}
   */
  findUnitBoundaryIndex(direction) {
    const currentSentence = this.sentences[this.cursor];
    const currentUnitId = currentSentence?.unitId;

    if (direction === 'next') {
      for (let i = this.cursor + 1; i < this.sentences.length; i++) {
        const s = this.sentences[i];
        if (s && s.unitId !== currentUnitId) return i;
      }
      return this.cursor + 1; // nothing else loaded yet; fall back to next sentence
    }

    let i = this.cursor - 1;
    while (i >= 0 && this.sentences[i]?.unitId === currentUnitId) i -= 1;
    if (i < 0) return 0;

    const prevUnitId = this.sentences[i].unitId;
    while (i > 0 && this.sentences[i - 1]?.unitId === prevUnitId) i -= 1;
    return Math.max(0, i);
  }

  // --- offscreen -> background events ---------------------------------------

  /**
   * @param {import('../shared/types.js').SentenceStartedPayload} payload
   */
  handleSentenceStarted(payload) {
    // Ignore events for sentences before the current cursor (stale/out-of-order).
    if (payload.index < this.cursor) return;

    // Ignore events that would move cursor forward if we're buffering after a seek.
    // This prevents in-flight audio events from undoing a backwards seek. The offscreen
    // audio queue may emit SENTENCE_STARTED for audio that started playing before the
    // flush was received, moving the cursor forward even though we just navigated back.
    if (payload.index > this.cursor && this.status === 'buffering') {
      return; // Discard — wait for the seek target's audio to start instead.
    }

    this.cursor = payload.index;
    if (this.playhead && this.playhead.index !== payload.index) this.playhead = null;
    const sentence = this.sentences[payload.index];
    const unit = sentence ? this.unitMeta.get(sentence.unitId) : null;

    if (this.status !== 'paused' && this.status !== 'stopped') {
      this.status = 'playing';
    }
    this.emitPlaybackState();

    this.sendToTab(
      makeEnvelope(MSG.HIGHLIGHT_SENTENCE, TARGET.CONTENT, this.sessionId, {
        sentenceId: payload.sentenceId,
        unitId: sentence?.unitId ?? null,
        index: payload.index,
        text: sentence?.text ?? '',
        unitLabel: unit?.label ?? null,
        durationMs: this.durationHints.get(payload.index) ?? null,
      })
    );

    if (this.kind === 'twitter' && unit?.meta?.statusId) {
      this.lastStatusId = unit.meta.statusId;
      if (!this.readStatusIds.includes(unit.meta.statusId)) {
        this.readStatusIds.push(unit.meta.statusId);
        if (this.readStatusIds.length > MAX_READ_STATUS_IDS) this.readStatusIds.shift();
      }
    }

    persistence.scheduleProgressSave(this);
  }

  /**
   * @param {import('../shared/types.js').SentenceEndedPayload} payload
   */
  handleSentenceEnded(payload) {
    // Learn the real speech speed from each sentence that played to its end.
    const chars = this.sentences[payload.index]?.text?.length || 0;
    const ms = Number(payload?.durationMs);
    if (chars > 0 && Number.isFinite(ms) && ms > 300) {
      this.measuredChars += chars;
      this.measuredMs += ms;
    }
    this.durationHints.delete(payload.index);
    if (this.playhead && this.playhead.index === payload.index) this.playhead = null;
    this.prefetchQueue.onSentenceEnded(payload.index);
  }

  /**
   * @param {import('../shared/types.js').PlaybackTickPayload} _payload
   */
  handlePlaybackTick(_payload) {
    const index = _payload?.index;
    const ms = Number(_payload?.currentTimeMs);
    if (typeof index !== 'number' || index !== this.cursor || !Number.isFinite(ms)) return;
    this.audioWatchdogTries = 0;
    this.armAudioWatchdog();
    this.playhead = { index, ms, durationMs: Number(_payload?.durationMs) || null };
    this.sendToTab(
      makeEnvelope(MSG.PLAYBACK_PROGRESS, TARGET.CONTENT, this.sessionId, {
        index,
        sentenceId: this.sentences[index]?.id ?? null,
        currentTimeMs: ms,
        durationMs: Number(_payload?.durationMs) || null,
        rate: this.rate,
        playing: this.status === 'playing',
        ...this.progressInfo(),
      })
    );

    // Offscreen sends one last tick as it pauses (see AudioQueue.pause()).
    // handleControlPause() already wrote the snapshot a moment before that
    // tick arrived, so write it again with the exact position. This is the
    // copy a restarted service worker reads back.
    if (this.status === 'paused' && !this.destroyed) {
      persistence.saveSessionSnapshot(this);
    }
  }

  /**
   * @param {import('../shared/types.js').QueueDrainedPayload} payload
   */
  handleQueueDrained(payload) {
    this.prefetchQueue.handleQueueDrained(payload?.lastIndex);
  }

  /**
   * @param {import('../shared/types.js').BufferLowPayload} payload
   */
  handleBufferLow(payload) {
    this.prefetchQueue.handleBufferLow(payload?.queuedCount);
  }

  /**
   * @param {import('../shared/types.js').PlaybackErrorPayload} payload
   */
  handlePlaybackError(payload) {
    log.warn('PLAYBACK_ERROR', payload);
    this.sendToTab(
      makeEnvelope(MSG.TOAST, TARGET.CONTENT, this.sessionId, {
        level: 'warn',
        message: 'A playback error occurred; skipping ahead.',
        code: payload?.code,
      })
    );
    // Frees the capacity that index held and, via the dead-index tracking
    // in PrefetchQueue, makes sure offscreen doesn't end up permanently
    // stuck waiting for a sentence that just errored out.
    this.durationHints.delete(payload?.index);
    this.prefetchQueue.onPlaybackError(payload?.index);
  }

  handleHighlightResult(payload) {
    if (!payload?.ok) {
      log.debug('HIGHLIGHT_RESULT not ok', payload?.reason, 'for', payload?.sentenceId);
    }
  }

  // --- state emission ---------------------------------------------------

  /** @returns {import('../shared/types.js').PlaybackState} */
  getPlaybackState() {
    const sentence = this.cursor >= 0 ? this.sentences[this.cursor] : null;
    const unit = sentence ? this.unitMeta.get(sentence.unitId) : null;

    return {
      sessionId: this.sessionId,
      status: this.status,
      index: this.cursor,
      sentenceId: sentence?.id ?? null,
      unitId: sentence?.unitId ?? null,
      unitLabel: unit?.label ?? null,
      currentText: sentence?.text ?? '',
      totalSentences: this.totalSentences,
      exhausted: this.exhausted,
      rate: this.rate,
      queuedAhead: this.prefetchQueue.queuedAhead,
      contentKey: this.contentKey,
      kind: this.kind,
      error: this.error,
      title: this.title,
      ...this.progressInfo(),
    };
  }

  /** @returns {number[]} characters before each sentence, plus the total at the end */
  charPrefixSums() {
    if (this.charPrefix && this.charPrefix.length === this.sentences.length + 1) return this.charPrefix;
    const sums = new Array(this.sentences.length + 1);
    let total = 0;
    for (let i = 0; i < this.sentences.length; i++) {
      sums[i] = total;
      total += this.sentences[i]?.text?.length || 0;
    }
    sums[this.sentences.length] = total;
    this.charPrefix = sums;
    return sums;
  }

  /**
   * Progress through the text by characters, and the time left at the
   * current speed. A feed that still loads more content (an X timeline) has
   * no known end, so both values are null there.
   * @returns {{progress:number|null, secondsLeft:number|null}}
   */
  progressInfo() {
    if (!this.exhausted || this.sentences.length === 0) return { progress: null, secondsLeft: null };
    const sums = this.charPrefixSums();
    const total = sums[sums.length - 1];
    if (!total) return { progress: null, secondsLeft: null };
    const cursor = Math.min(Math.max(this.cursor, 0), this.sentences.length - 1);
    let before = sums[cursor];
    // Count the part of this sentence that has been spoken, so the bar moves
    // while a long sentence plays.
    const head = this.playhead;
    if (head && head.index === cursor && head.durationMs > 0) {
      before += (sums[cursor + 1] - before) * Math.min(1, head.ms / head.durationMs);
    }
    const charsPerSecond =
      (this.measuredChars + DEFAULT_CHARS_PER_SECOND * SPEED_PRIOR_SECONDS) /
      (this.measuredMs / 1000 + SPEED_PRIOR_SECONDS);
    const secondsLeft = (total - before) / charsPerSecond / (this.rate || 1);
    return { progress: before / total, secondsLeft: Math.round(secondsLeft) };
  }

  /**
   * @param {number} fraction - 0 to 1 of the whole text
   * @returns {number} the sentence that holds that point
   */
  indexForFraction(fraction) {
    const sums = this.charPrefixSums();
    const total = sums[sums.length - 1];
    if (!total) return 0;
    const target = Math.min(Math.max(fraction, 0), 1) * total;
    let lo = 0;
    let hi = this.sentences.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sums[mid] <= target) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /**
   * A setting changed while this session runs.
   * @param {string} key
   */
  handleSettingChanged(key) {
    if (this.destroyed || this.status === 'stopped') return;
    if (key === 'speaker') {
      // Audio that waits in the player was made with the old voice. Drop it
      // and make the current sentence again with the new one.
      this.seekTo(Math.max(0, this.cursor), { stopAfter: this.stopAfterIndex });
    } else if (key === 'prepareAudio') {
      if (persistence.getCachedSettings()?.prepareAudio !== false && this.prefetchQueue.stopped) {
        this.prefetchQueue.start(Math.max(0, this.cursor));
      }
    }
  }

  emitPlaybackState() {
    this.sendToTab(makeEnvelope(MSG.PLAYBACK_STATE, TARGET.CONTENT, this.sessionId, this.getPlaybackState()));
  }

  /**
   * @param {'user-stop'|'completed'|'navigation'|'error'} reason
   * @param {string} [message]
   */
  endSession(reason, message) {
    if (this.destroyed) return;
    log.info('session ended', this.sessionId, 'reason', reason, message || '', 'cursor', this.cursor);
    this.destroyed = true;
    this.status = 'stopped';
    clearTimeout(this.audioWatchdog);

    this.prefetchQueue.stop();
    offscreenManager.sendToOffscreen(makeEnvelope(MSG.AUDIO_STOP, TARGET.OFFSCREEN, this.sessionId, {}));
    offscreenManager.closeOffscreenDocument();

    // These two MUST be sequenced, not fired in parallel: flushProgress()
    // ends by writing a fresh SessionSnapshot, and chrome.storage.local
    // .remove() resolves in fewer turns than putProgress()+putSessionSnapshot,
    // so a parallel clear lands FIRST and the snapshot gets written straight
    // back afterwards. That leftover snapshot used to be inert; now that
    // recoverSessionForTab() exists it would resurrect this just-ended session
    // as 'paused' on the next CONTROL_*/REQUEST_STATE for the tab, for a whole
    // SESSION_SNAPSHOT_TTL_MS.
    persistence
      .flushProgress(this)
      .catch((err) => log.error('flushProgress on end failed', err))
      .then(() => persistence.clearSessionSnapshot())
      .catch((err) => log.error('clearSessionSnapshot on end failed', err));
    persistence.cancelProgressSave(this.sessionId);

    // Omitting sentenceId clears every highlight (shared_contracts §3).
    this.sendToTab(makeEnvelope(MSG.CLEAR_HIGHLIGHT, TARGET.CONTENT, this.sessionId, {}));
    this.sendToTab(makeEnvelope(MSG.SESSION_ENDED, TARGET.CONTENT, this.sessionId, { reason, message }));

    if (current === this) current = null;
  }
}

// ---------------------------------------------------------------------------
// Module-level singleton session + exported handlers (service-worker calls these)
// ---------------------------------------------------------------------------

/** @type {Session|null} */
let current = null;

/**
 * Ends whatever session is active (if any) and reserves a new sessionId for
 * `tabId`, to be sent along with ACTIVATE. Call this BEFORE sending ACTIVATE.
 * @param {number} tabId
 * @returns {string} the new sessionId
 */
export function prepareNewSession(tabId, { autoPlay = false } = {}) {
  if (current) {
    current.endSession('navigation');
  }
  const sessionId = genSessionId();
  current = new Session({ sessionId, tabId });
  current.autoPlay = autoPlay;
  return sessionId;
}

/**
 * Call if sending ACTIVATE for a just-prepared session fails entirely (tab
 * gone, injection failed) so we don't leave a permanently 'extracting' ghost
 * session around.
 * @param {string} sessionId
 */
export function abortPendingSession(sessionId) {
  if (current && current.sessionId === sessionId) {
    current = null;
  }
}

/**
 * @param {string|null} incomingSessionId
 * @param {number|null} [tabId]
 * @returns {Session|null}
 */
function requireCurrent(incomingSessionId, tabId) {
  if (!current) return null;
  if (incomingSessionId != null && current.sessionId !== incomingSessionId) return null;
  if (tabId != null && current.tabId !== tabId) return null;
  return current;
}

// ---------------------------------------------------------------------------
// Lazy service-worker-restart recovery (see shared_contracts §7).
//
// MV3 idles the service worker out (commonly within ~30s of inactivity),
// which wipes this module's `current` singleton. That is far more common
// than a full browser restart, so recovery is done LAZILY here -- on the
// next message that actually needs `current` -- rather than eagerly via
// chrome.runtime.onStartup (which only fires on browser restart and would
// miss this case entirely).
//
// recoverSessionForTab() is the ONE place that turns a persisted
// SessionSnapshot back into a live Session; resolveCurrent() is the ONE
// place every requireCurrent()-style caller goes through so there is a
// single source of truth for "how do we get the current session" -- both
// direct CONTROL_* handlers and the REQUEST_STATE / getPlaybackStateFor
// flow recover through it.
// ---------------------------------------------------------------------------

/**
 * Attempts to rebuild `current` for `tabId` from the persisted session
 * snapshot. Never throws -- any failure (no snapshot, stale snapshot, tab
 * gone) is treated as "nothing to recover" and the stale snapshot (if any)
 * is cleaned up so it isn't retried forever.
 * @param {number|null} tabId
 * @returns {Promise<Session|null>}
 */
function recoverSessionForTab(tabId) {
  // Several messages can arrive at once on a fresh worker (the player alone
  // sends four a second). They must share one recovery, or each would build
  // its own Session and replace the one before.
  if (!recovering) {
    recovering = rebuildSession(tabId).finally(() => {
      recovering = null;
    });
  }
  return recovering.then((session) => (session && session.tabId === tabId ? session : null));
}

/** @type {Promise<Session|null>|null} */
let recovering = null;

/**
 * @param {number|null} tabId
 * @returns {Promise<Session|null>}
 */
async function rebuildSession(tabId) {
  if (tabId == null) return null;

  const snapshot = await persistence.readSessionSnapshot();
  if (!snapshot || snapshot.tabId !== tabId) return null;

  const age = Date.now() - (snapshot.updatedAt || 0);
  if (age > SESSION_SNAPSHOT_TTL_MS) {
    log.debug('discarding stale session snapshot', { tabId, ageMs: age });
    persistence.clearSessionSnapshot().catch((err) => log.error('clearSessionSnapshot (stale) failed', err));
    return null;
  }

  try {
    await chrome.tabs.get(tabId);
  } catch (err) {
    log.debug('snapshot tab no longer exists, discarding snapshot', tabId, err?.message);
    persistence.clearSessionSnapshot().catch((clearErr) => log.error('clearSessionSnapshot (gone tab) failed', clearErr));
    return null;
  }

  if (current) return current; // a new session started during the lookups above

  const recovered = new Session({ sessionId: snapshot.sessionId, tabId });
  recovered.contentKey = snapshot.contentKey;
  recovered.cursor = snapshot.index;
  recovered.rate = snapshot.rate;
  if (Number(snapshot.offsetMs) > 0) {
    recovered.playhead = { index: snapshot.index, ms: Number(snapshot.offsetMs), durationMs: null };
  }
  if (Number.isInteger(snapshot.stopAfterIndex)) recovered.stopAfterIndex = snapshot.stopAfterIndex;
  // Re-establish as 'paused' -- never auto-resume audio off a bare SW
  // restart. This just unblocks the next CONTROL_* (e.g. the user pressing
  // play again) or the existing CONTENT_READY -> RESUME_AVAILABLE prompt
  // from silently no-op'ing against a null `current`.
  // If the audio page survived and still plays, its next event continues the
  // session: see continueFromPlayer().
  recovered.status = 'paused';
  recovered.wasPlaying = snapshot.status === 'playing' || snapshot.status === 'buffering';

  // The snapshot carries only cursor/rate/contentKey -- NOT the sentence
  // array (chrome.storage would have to hold the whole article/thread to do
  // that). Naively calling prefetchQueue.start() here would immediately hit
  // fill()'s "no sentence at this index" branch and fall back to
  // REQUEST_MORE_UNITS -- which, for an 'article' (or X Article-view)
  // session, hits the content extractor's extractMore(), a permanent
  // `{units: [], exhausted: true}` stub (there's nothing incremental to
  // fetch; articles are extracted in one upfront pass). That would mark the
  // session exhausted with ZERO sentences ever ingested and strand it
  // forever -- a later Play would sit on 'buffering' with no error and no
  // way to ever recover. Twitter-kind sessions would technically survive
  // that path (extractMore() there is real), but would also trigger an
  // unwanted auto-scroll hunt for more tweets on a tab the user may not even
  // be looking at.
  //
  // Instead, ask the content script to resend everything it already
  // extracted (RESYNC_UNITS) -- its own state was never touched by this
  // service-worker restart, so nothing needs re-extracting. prefetchQueue
  // stays in its default `stopped: true` state until that reply actually
  // lands as an APPEND_UNITS; appendUnits() starts the queue at that point
  // (see its own comment). If the content script never replies (tab
  // navigated away, extension context gone), the session simply stays
  // stopped/paused rather than spinning forever on empty content -- the
  // correct outcome when there truly is nothing left to resume.
  safeSendTabMessage(tabId, makeEnvelope(MSG.RESYNC_UNITS, TARGET.CONTENT, recovered.sessionId, {}));

  current = recovered;
  log.info('recovered session from snapshot after service-worker restart', {
    tabId,
    sessionId: recovered.sessionId,
    index: recovered.cursor,
  });
  return recovered;
}

/**
 * Async counterpart to requireCurrent(): returns the in-memory session if
 * it already satisfies (incomingSessionId, tabId), otherwise -- only when
 * there is currently no session at all for this tab -- tries the lazy
 * snapshot recovery above and re-checks. Returns null (never throws) if
 * nothing usable is found, matching requireCurrent()'s contract.
 * @param {string|null} incomingSessionId
 * @param {number|null} tabId
 * @returns {Promise<Session|null>}
 */
async function resolveCurrent(incomingSessionId, tabId) {
  const existing = requireCurrent(incomingSessionId, tabId);
  if (existing) return existing;
  // A session IS active, just not this one/tab -- not our business to recover.
  if (current) return null;

  const recovered = await recoverSessionForTab(tabId);
  if (!recovered) return null;

  return requireCurrent(incomingSessionId, tabId);
}

/**
 * @param {import('../shared/types.js').StartReadingPayload} payload
 * @param {number|null} tabId
 * @param {string|null} incomingSessionId
 */
export async function handleStartReading(payload, tabId, incomingSessionId) {
  const session = requireCurrent(incomingSessionId, tabId);
  if (!session) {
    log.warn('START_READING for unknown/stale session, ignoring', incomingSessionId, tabId);
    return;
  }

  session.applyStartReading(payload);

  const pending = tabId != null ? persistence.getPendingResume(tabId) : null;
  let resumed = false;
  if (pending) {
    resumed = session.tryApplyResume(pending.record);
    persistence.clearPendingResume(tabId);
  }

  if (!resumed) {
    // Falls through here in two cases: (a) no pending offer at all -- the
    // "pending" resume is populated exactly once, at CONTENT_READY
    // (page-load) time, and consumed exactly once by whichever ACTIVATE
    // reads it first, so re-clicking the toolbar icon again later in the
    // same page load (rather than using the widget's own Play button)
    // always found it already gone; or (b) a pending offer existed but
    // tryApplyResume() rejected/couldn't use it (e.g. its URL-based guess
    // landed on a since-changed article version) -- in which case the
    // EXACT contentKey, now known post-extraction, might still have a
    // valid, more specific record even though the coarser guess didn't.
    // Either way, a direct lookup by the session's real contentKey is
    // strictly more precise than the pending offer's URL-based guess.
    const record = await persistence.getStoredProgress(session.contentKey);

    // The lookup above is this function's only await, and a rapid second
    // (or third) activation on the same tab -- e.g. mashing the toolbar
    // icon -- can replace `current` with a NEWER session while it was in
    // flight. Applying a resume to `session` past this point would mutate
    // an object nothing references anymore and could still fire a stray
    // toast/message for a session the user has already moved past. Bail
    // out quietly rather than act on stale state; mirrors resolveCurrent()'s
    // own re-check after its recovery await, just above.
    if (current !== session) {
      log.debug('session superseded during resume lookup, discarding stale resume attempt', session.sessionId);
      return;
    }

    if (record) session.tryApplyResume(record);
  }

  // Extraction finishing does not mean the user wants audio yet -- activating
  // the extension should land on a ready-to-go, paused widget; playback only
  // starts once they press Play (handleControlPlay does the real startup the
  // first time). See markReady()/handleControlPlay(). The toolbar menu and
  // the shortcut are different: there the user did ask for audio.
  session.markReady();
  if (session.autoPlay && session.status === 'paused') session.handleControlPlay();
}

/**
 * @param {import('../shared/types.js').AppendUnitsPayload} payload
 * @param {string|null} incomingSessionId
 * @param {number|null} [tabId]
 */
export async function handleAppendUnits(payload, incomingSessionId, tabId = null) {
  (await resolveCurrent(incomingSessionId, tabId))?.appendUnits(payload);
}

/**
 * @param {string|null} incomingSessionId
 * @param {number|null} [tabId]
 */
export async function handleControlPlay(incomingSessionId, tabId = null) {
  (await resolveCurrent(incomingSessionId, tabId))?.handleControlPlay();
}

/**
 * @param {string|null} incomingSessionId
 * @param {number|null} [tabId]
 */
export async function handleControlPause(incomingSessionId, tabId = null) {
  (await resolveCurrent(incomingSessionId, tabId))?.handleControlPause();
}

/**
 * @param {string|null} incomingSessionId
 * @param {number|null} [tabId]
 */
export async function handleControlToggle(incomingSessionId, tabId = null) {
  (await resolveCurrent(incomingSessionId, tabId))?.handleControlToggle();
}

/**
 * @param {string|null} incomingSessionId
 * @param {'user-stop'|'completed'|'navigation'|'error'} [reason]
 * @param {number|null} [tabId]
 */
export async function handleControlStop(incomingSessionId, reason = 'user-stop', tabId = null) {
  (await resolveCurrent(incomingSessionId, tabId))?.handleControlStop(reason);
}

/**
 * @param {import('../shared/types.js').ControlSkipPayload} payload
 * @param {string|null} incomingSessionId
 * @param {number|null} [tabId]
 */
export async function handleControlSkip(payload, incomingSessionId, tabId = null) {
  (await resolveCurrent(incomingSessionId, tabId))?.handleControlSkip(payload);
}

/**
 * @param {import('../shared/types.js').ControlSeekPayload} payload
 * @param {string|null} incomingSessionId
 * @param {number|null} [tabId]
 */
export async function handleControlSeek(payload, incomingSessionId, tabId = null) {
  (await resolveCurrent(incomingSessionId, tabId))?.handleControlSeek(payload);
}

/**
 * @param {import('../shared/types.js').ControlSetRatePayload} payload
 * @param {string|null} incomingSessionId
 * @param {number|null} [tabId]
 */
export async function handleControlSetRate(payload, incomingSessionId, tabId = null) {
  (await resolveCurrent(incomingSessionId, tabId))?.handleControlSetRate(payload);
}

/**
 * @param {import('../shared/types.js').HighlightResultPayload} payload
 * @param {string|null} incomingSessionId
 * @param {number|null} [tabId]
 */
export async function handleHighlightResult(payload, incomingSessionId, tabId = null) {
  (await resolveCurrent(incomingSessionId, tabId))?.handleHighlightResult(payload);
}

/**
 * An event from the player reached a worker that has just restarted. Without
 * this, the events were dropped: the audio ran out, and the player on the
 * page stayed frozen at the last sentence.
 * @param {string|null} sessionId
 * @param {number} index - sentence to continue from
 * @param {{index:number, ms:number, durationMs:number|null}|null} [playhead]
 * @returns {boolean} true if the event was handled here
 */
function continueFromPlayer(sessionId, index, playhead = null) {
  if (current && !current.wasPlaying && !current.playWhenLoaded) return false;
  if (!Number.isInteger(index)) return true;

  if (current) {
    if (sessionId == null || current.sessionId === sessionId) current.continueAfterRestart(index, playhead);
    return true;
  }

  persistence
    .readSessionSnapshot()
    .then(async (snapshot) => {
      if (!snapshot || (sessionId != null && snapshot.sessionId !== sessionId)) return;
      const session = await recoverSessionForTab(snapshot.tabId);
      if (session?.wasPlaying) session.continueAfterRestart(index, playhead);
    })
    .catch((err) => log.error('recovery from a player event failed', err));
  return true;
}

export function handleSentenceStarted(payload, sessionId = null) {
  if (continueFromPlayer(sessionId, payload?.index)) return;
  current.handleSentenceStarted(payload);
}

export function handleSentenceEnded(payload, sessionId = null) {
  if (continueFromPlayer(sessionId, payload?.index + 1)) return;
  current.handleSentenceEnded(payload);
}

export function handlePlaybackTick(payload, sessionId = null) {
  const head = {
    index: payload?.index,
    ms: Number(payload?.currentTimeMs) || 0,
    durationMs: Number(payload?.durationMs) || null,
  };
  if (continueFromPlayer(sessionId, payload?.index, head)) return;
  current.handlePlaybackTick(payload);
}

export function handleQueueDrained(payload, sessionId = null) {
  if (continueFromPlayer(sessionId, payload?.lastIndex + 1)) return;
  current.handleQueueDrained(payload);
}

export function handleBufferLow(payload) {
  current?.handleBufferLow(payload);
}

export function handlePlaybackError(payload) {
  current?.handlePlaybackError(payload);
}

/**
 * REQUEST_STATE handler. Ignores sessionId (a fresh widget boot legitimately
 * doesn't know one yet) but scopes to the requesting tab when known. This is
 * the "normal getSessionSnapshot flow" that recoverSessionForTab() also
 * backs -- a widget re-querying state right after a service-worker restart
 * gets the recovered (paused) state instead of a false 'idle', through the
 * same recovery path CONTROL_* uses (see resolveCurrent() above).
 * @param {number|null} tabId
 * @returns {Promise<import('../shared/types.js').PlaybackState>}
 */
export async function getPlaybackStateFor(tabId) {
  if (current && (tabId == null || current.tabId === tabId)) {
    return current.getPlaybackState();
  }
  if (!current && tabId != null) {
    const recovered = await recoverSessionForTab(tabId);
    if (recovered) return recovered.getPlaybackState();
  }
  return idlePlaybackState();
}

/**
 * @param {number} tabId
 * @param {'user-stop'|'completed'|'navigation'|'error'} reason
 */
export function endSessionForTab(tabId, reason) {
  if (current && current.tabId === tabId) {
    current.endSession(reason);
  }
}

/**
 * The address of this tab changed. End its session, unless the page that
 * holds the text answers that it is still there.
 * @param {number} tabId
 */
export async function endSessionIfPageGone(tabId) {
  const session = current;
  if (!session || session.tabId !== tabId) return;
  const reply = await safeSendTabMessage(
    tabId,
    makeEnvelope(MSG.CHECK_ALIVE, TARGET.CONTENT, session.sessionId, {})
  ).catch(() => null);
  if (!reply?.alive && current === session) session.endSession('navigation');
}

/**
 * A new document announced itself in this tab. Chrome reports a reload with
 * no URL change, so onUpdated misses it. The new document knows none of the
 * old session's sentences: Play would give sound with no player and no
 * highlight. End that session; its place is saved, and Play starts from it.
 * @param {number|null} tabId
 */
export async function handlePageLoaded(tabId) {
  if (tabId == null) return;
  if (current) {
    // No sentences yet: this is the document that Play just started.
    if (current.tabId === tabId && current.totalSentences > 0) current.endSession('navigation');
    return;
  }
  const snapshot = await persistence.readSessionSnapshot();
  if (!current && snapshot?.tabId === tabId) await persistence.clearSessionSnapshot();
}

/**
 * A setting changed from the player or the options page.
 * @param {string} key
 */
export function handleSettingChanged(key) {
  if (current) current.handleSettingChanged(key);
}

/** Immediate progress flush for the active session (chrome.runtime.onSuspend). */
export function flushActiveSessionProgress() {
  if (current) {
    persistence.flushProgress(current).catch((err) => log.error('flush on suspend failed', err));
  }
}
