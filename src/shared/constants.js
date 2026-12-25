/**
 * src/shared/constants.js
 *
 * Single source of truth for every tunable/default in shared_contracts §11.
 * No task may hardcode any of these values — import from here instead.
 */

// --- Backend ---
export const DEFAULT_BACKEND_BASE_URL = 'http://localhost:8787';
export const SYNTH_PATH = '/v1/synthesize';
export const SYNTH_BATCH_PATH = '/v1/synthesize/batch';
export const HEALTH_PATH = '/v1/health';
export const VOICES_PATH = '/v1/voices';

// --- Text ---
export const MAX_SENTENCE_CHARS = 900;
export const BULBUL_MAX_CHARS = 2500;

// --- Audio pipeline ---
// Raised from 3/2 after real (non-mock) testing showed the buffer eroding
// over a reading session -- Bulbul v3's real per-sentence latency is close
// enough to each sentence's own audio duration that a 3-sentence lead
// doesn't stay ahead for long. More buffer depth + more concurrent
// requests gives synthesis more room to stay ahead of playback; it can't
// eliminate the first-sentence-of-a-session cold start (nothing to
// prefetch before the read begins), only the sustained per-sentence gap.
export const PREFETCH_AHEAD = 6;
export const TTS_CONCURRENCY = 3;
export const TICK_INTERVAL_MS = 250;

// --- Persistence ---
export const PROGRESS_SAVE_DEBOUNCE_MS = 2000;
export const MAX_PROGRESS_ENTRIES = 200;
// How long a chrome.storage.local session snapshot (ra.session) stays
// eligible for lazy service-worker-restart recovery before it's treated as
// stale and discarded. See src/background/session.js recoverSessionForTab().
export const SESSION_SNAPSHOT_TTL_MS = 60 * 60 * 1000; // 1 hour

// --- Extraction ---
export const EXTRACT_MORE_TIMEOUT_MS = 8000;

// --- Playback rate options ---
export const RATES = [0.75, 1, 1.2, 1.25, 1.5, 1.75, 2];
// shubh reads a bit slow at 1x -- default a notch faster; 1x stays one
// click away on the rate selector for anyone who wants it back.
export const DEFAULT_RATE = 1.2;

// --- Languages / voice ---
export const SUPPORTED_LANGUAGES = [
  'bn-IN',
  'en-IN',
  'gu-IN',
  'hi-IN',
  'kn-IN',
  'ml-IN',
  'mr-IN',
  'od-IN',
  'pa-IN',
  'ta-IN',
  'te-IN',
];
// bulbul:v4-flash speaker IDs are voice_language_style (e.g.
// simran_en_sales), replacing v3's bare voice name (e.g. 'shubh') --
// confirmed live, a v3-shaped ID is rejected outright with HTTP 400 on v4.
// simran_enhi_customer is Simran's English + Hindi code-mix voice (customer
// care style). It reads English and Hinglish text. simran_en_sales and
// aparna_en_companion stay one click away in the options speaker list.
export const DEFAULT_SPEAKER = 'simran_enhi_customer';

// Voices offered in the player's "Reading voice" list. Every ID was checked
// against the live bulbul:v4-flash speaker list. A saved voice that is not
// in this list still shows in the menu under its own ID.
export const READING_VOICES = [
  { id: 'simran_enhi_customer', label: 'Simran · English + Hindi' },
  { id: 'simran_en_narration', label: 'Simran · Narration' },
  { id: 'shubh_en_audiobook', label: 'Shubh · Audiobook' },
  { id: 'shubh_en_narration', label: 'Shubh · Narration' },
  { id: 'ishita_en_stories', label: 'Ishita · Stories' },
  { id: 'aditi_en_stories', label: 'Aditi · Stories' },
  { id: 'sarang_en_narration', label: 'Sarang · Narration' },
  { id: 'girish_en_documentary', label: 'Girish · Documentary' },
  { id: 'amelia_en_conversational', label: 'Amelia · Conversational' },
  { id: 'aparna_en_companion', label: 'Aparna · Companion' },
  { id: 'simran_en_sales', label: 'Simran · Sales' },
];

// Highlight palettes. `rgb` is the base colour. The sentence gets a light
// wash of it and the current word a stronger one. Both are translucent, so
// the page text stays readable on light and on dark pages.
export const HIGHLIGHT_PALETTES = [
  { id: 'purple', label: 'Purple', rgb: [124, 92, 255] },
  { id: 'blue', label: 'Blue', rgb: [59, 158, 255] },
  { id: 'green', label: 'Green', rgb: [45, 190, 141] },
  { id: 'yellow', label: 'Yellow', rgb: [245, 190, 24] },
  { id: 'orange', label: 'Orange', rgb: [255, 138, 52] },
  { id: 'pink', label: 'Pink', rgb: [255, 95, 162] },
];
export const DEFAULT_HIGHLIGHT_PALETTE = 'purple';
export const SENTENCE_TINT_ALPHA = 0.2;
export const WORD_TINT_ALPHA = 0.5;

// Speech speed of Bulbul at 1x, in characters per second. Used for the
// "About N min left" label until the session has measured real audio.
export const DEFAULT_CHARS_PER_SECOND = 15;

// Every bulbul:v4-flash speaker ID is voice_language_style, where the
// language segment is one of the codes below (Bulbul v4 Flash Best
// Practices Guide, "How a speaker ID is formed" / "Roster coverage by
// language"). Used to detect a speaker value left over from bulbul:v3
// (bare voice names like 'shubh', with no language segment at all).
const V4_SPEAKER_LANGUAGE_SEGMENTS = [
  'hi', 'en', 'enhi', 'mr', 'kn', 'pa', 'ta', 'te', 'bn', 'gu', 'as', 'ml', 'od',
];
const V4_SPEAKER_ID_RE = new RegExp(
  `^[a-z][a-z0-9]*_(${V4_SPEAKER_LANGUAGE_SEGMENTS.join('|')})_[a-z][a-z0-9_]*$`,
  'i'
);

/**
 * A settings.speaker value surviving from a bulbul:v3 install (persisted
 * once via patchSettings()'s full-object writes -- see tts-client.js's
 * synthesizeOnce()) will never resolve to a valid bulbul:v4-flash speaker no
 * matter what DEFAULT_SPEAKER becomes later, because it is an explicit
 * stored value and always wins over a code-level default. Every real
 * bulbul:v4-flash ID has the voice_language_style shape; a stored value
 * that doesn't match it (like the bare 'shubh') is model debris, not a
 * deliberate choice, and must not be sent upstream as-is.
 * @param {string} speaker
 * @returns {boolean}
 */
export function isValidV4SpeakerId(speaker) {
  return typeof speaker === 'string' && V4_SPEAKER_ID_RE.test(speaker.trim());
}

// --- X / Twitter autoscroll pacing ---
export const X_AUTOSCROLL_STEP_PX = 600;
export const X_AUTOSCROLL_MIN_INTERVAL_MS = 1200;
export const X_MAX_UNITS_PER_BATCH = 25;
// Upper bound on how far a single extractMore() scroll-hunt (see
// x-timeline-feeder.js's extractMoreCore()) may move the page. That loop was
// previously bounded only by the EXTRACT_MORE_TIMEOUT_MS wall clock, which on
// a fast machine (short parse times, the low end of scrollStep()'s jitter)
// fits roughly six 600px steps -- about 3600px, well over two viewport
// heights of downward travel while the reader could still be on the first
// sentence of the tweet on screen right now. Capping distance directly, not
// just time, keeps a buffer-refill hunt from traveling that far regardless
// of how fast the steps land. Three steps (matching
// ENSURE_VISIBLE_SEARCH_ATTEMPTS's own bound in twitter.js) is enough room to
// reveal fresh tweets without the trip itself becoming the disruption.
export const X_EXTRACT_MORE_MAX_SCROLL_PX = 3 * X_AUTOSCROLL_STEP_PX;

// --- Offscreen document ---
export const OFFSCREEN_URL = 'src/offscreen/offscreen.html';

// --- Widget / highlight UI ---
export const SHADOW_ROOT_ID = 'boyle-root';
export const WIDGET_Z_INDEX = 2147483000;
export const GRADIENT_FROM = '#2F6BFF';
export const GRADIENT_TO = '#FF8A34';
