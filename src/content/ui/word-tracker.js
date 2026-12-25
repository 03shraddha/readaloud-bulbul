/**
 * src/content/ui/word-tracker.js
 *
 * Finds the word that is being spoken inside the sentence on screen.
 *
 * Bulbul returns audio with no word timings. So the position is an
 * estimate: the player reports how far the audio of the sentence has run
 * (PLAYBACK_PROGRESS, about four times a second), and the same part of the
 * sentence's characters is taken as "spoken". A pause after a comma or a
 * full stop counts as a few extra characters, because the voice stops there
 * for a moment.
 *
 * Between two reports the clock runs on by itself, so the mark moves word
 * by word and not in jumps of a quarter second.
 */

/** Extra weight, in characters, for the pause after punctuation. */
const PAUSE_AFTER_COMMA = 3;
const PAUSE_AFTER_STOP = 7;
/** Bulbul audio starts with a short silence. */
const LEAD_IN_MS = 90;
const STEP_MS = 60;

/**
 * @param {{onWord: (range: Range|null) => void}} callbacks
 */
export function createWordTracker({ onWord }) {
  /** @type {{range: Range, endWeight: number}[]} */
  let words = [];
  let totalWeight = 0;
  let sentenceId = null;
  let activeWord = -1;

  // Last report from the player, and when it arrived.
  let reportMs = 0;
  let reportAt = 0;
  let durationMs = 0;
  let rate = 1;
  let playing = false;
  let timer = null;

  function stopTimer() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function show(index) {
    if (index === activeWord) return;
    activeWord = index;
    onWord(index >= 0 && words[index] ? words[index].range : null);
  }

  function step() {
    if (!words.length || !(durationMs > 0)) return;
    // If the reports stop (a stall, a closed player), do not run far ahead.
    const elapsed = playing ? Math.min(performance.now() - reportAt, 500) * rate : 0;
    const t = Math.min(Math.max(reportMs + elapsed - LEAD_IN_MS, 0), durationMs);
    const target = (t / Math.max(durationMs - LEAD_IN_MS, 1)) * totalWeight;
    // Words are few (a sentence), so a plain scan from the current word is
    // enough. Going back happens only after a seek inside the sentence.
    let i = activeWord >= 0 && words[activeWord].endWeight <= target ? activeWord : 0;
    while (i < words.length - 1 && words[i].endWeight <= target) i += 1;
    show(i);
  }

  /**
   * Split the sentence's DOM range into one Range per word.
   * @param {Range} range
   */
  function buildWords(range) {
    const out = [];
    const root =
      range.commonAncestorContainer.nodeType === Node.TEXT_NODE
        ? range.commonAncestorContainer.parentNode
        : range.commonAncestorContainer;
    if (!root) return out;

    // Text pieces of the sentence, in document order.
    const pieces = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? range.commonAncestorContainer : walker.nextNode();
    while (node) {
      if (range.intersectsNode(node)) {
        const start = node === range.startContainer ? range.startOffset : 0;
        const end = node === range.endContainer ? range.endOffset : node.data.length;
        if (end > start) pieces.push({ node, start, end });
      }
      if (node === range.commonAncestorContainer) break;
      node = walker.nextNode();
    }

    let weight = 0;
    // A word can cross two text nodes (a link or bold text that starts in
    // the middle of it). `open` holds a word that reached the end of a piece.
    let open = null;
    const close = (endNode, endOffset, text) => {
      if (!open) return;
      try {
        const r = document.createRange();
        r.setStart(open.node, open.offset);
        r.setEnd(endNode, endOffset);
        const full = open.text + text;
        weight += full.length + 1;
        if (/[.!?;:।]["')\]]*$/.test(full)) weight += PAUSE_AFTER_STOP;
        else if (/[,—–]["')\]]*$/.test(full)) weight += PAUSE_AFTER_COMMA;
        out.push({ range: r, endWeight: weight });
      } catch {
        /* skip a word we cannot map */
      }
      open = null;
    };

    for (const piece of pieces) {
      const text = piece.node.data.slice(piece.start, piece.end);
      const re = /\S+/g;
      let m;
      // The piece starts with a space: a word left open by the last piece ends there.
      if (open && /^\s/.test(text)) close(open.lastNode, open.lastOffset, '');
      while ((m = re.exec(text))) {
        const startOffset = piece.start + m.index;
        const endOffset = startOffset + m[0].length;
        const touchesEnd = m.index + m[0].length === text.length;
        if (open && m.index === 0) {
          // Continues the open word.
          if (touchesEnd) {
            open.text += m[0];
            open.lastNode = piece.node;
            open.lastOffset = endOffset;
          } else {
            close(piece.node, endOffset, m[0]);
          }
          continue;
        }
        open = { node: piece.node, offset: startOffset, text: '', lastNode: piece.node, lastOffset: endOffset };
        if (touchesEnd) {
          open.text = m[0];
        } else {
          close(piece.node, endOffset, m[0]);
        }
      }
    }
    if (open) close(open.lastNode, open.lastOffset, '');
    return out;
  }

  return {
    /**
     * A new sentence is highlighted on the page.
     * @param {string} id
     * @param {{kind:'range', range:Range}|{kind:'element', element:Element}|null} anchor
     */
    setSentence(id, anchor) {
      sentenceId = id;
      activeWord = -1;
      words = [];
      totalWeight = 0;
      reportMs = 0;
      reportAt = performance.now();
      durationMs = 0;
      onWord(null);
      try {
        let range = null;
        if (anchor?.kind === 'range' && anchor.range) range = anchor.range;
        else if (anchor?.kind === 'element' && anchor.element) {
          range = document.createRange();
          range.selectNodeContents(anchor.element);
        }
        if (range && !range.collapsed) {
          words = buildWords(range);
          totalWeight = words.length ? words[words.length - 1].endWeight : 0;
        }
      } catch {
        words = [];
      }
    },

    /**
     * @param {{sentenceId:string|null, currentTimeMs:number, durationMs:number|null, rate:number, playing:boolean}} p
     */
    onProgress(p) {
      if (!p || p.sentenceId !== sentenceId) return;
      reportMs = Number(p.currentTimeMs) || 0;
      reportAt = performance.now();
      if (Number(p.durationMs) > 0) durationMs = Number(p.durationMs);
      rate = Number(p.rate) > 0 ? Number(p.rate) : 1;
      playing = !!p.playing;
      step();
      if (playing && !timer) timer = setInterval(step, STEP_MS);
      if (!playing) stopTimer();
    },

    /** Playback paused or stopped: keep the mark, stop the clock. */
    setPlaying(isPlaying) {
      if (!isPlaying) {
        playing = false;
        stopTimer();
      }
    },

    clear() {
      stopTimer();
      words = [];
      totalWeight = 0;
      sentenceId = null;
      activeWord = -1;
      onWord(null);
    },

    /** For tests. */
    wordCount: () => words.length,
    activeIndex: () => activeWord,
  };
}

export default createWordTracker;
