/**
 * src/shared/time-left.js
 *
 * The "time left" text, for the player and for the toolbar menu.
 */

/**
 * @param {number|null} seconds
 * @returns {string} "About 12 min left", for the right side of the progress bar
 */
export function formatTimeLeft(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '';
  if (seconds < 45) return 'Less than a minute left';
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `About ${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `About ${hours} h ${rest} min left` : `About ${hours} h left`;
}
