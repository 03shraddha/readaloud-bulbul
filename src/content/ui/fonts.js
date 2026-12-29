/**
 * src/content/ui/fonts.js
 *
 * Loads the Geist fonts for the player. @font-face does not work inside a
 * shadow root, so the fonts go on the document, under names that no page uses.
 * They are loaded from bytes, because a page's own security policy can block
 * a font URL.
 */

import { createLogger } from '../../shared/logger.js';

const log = createLogger('content:fonts');

const FONTS = [
  ['Boyle Geist', 'fonts/geist.woff2'],
  ['Boyle Geist Mono', 'fonts/geist-mono.woff2'],
];

let loading = null;

export function loadFonts() {
  loading ??= Promise.all(
    FONTS.map(async ([family, path]) => {
      const bytes = await (await fetch(chrome.runtime.getURL(path))).arrayBuffer();
      const font = new FontFace(family, bytes, { weight: '100 900' });
      await font.load();
      document.fonts.add(font);
    })
  ).catch((err) => {
    // The player still works in the system font.
    log.debug('fonts not loaded', err?.message);
  });
  return loading;
}
