/**
 * src/content/ads/hide-ads.js
 *
 * Hides ads and sponsored links. A classic script that runs at
 * document_start, on its own: it needs neither main.js nor the player.
 *
 * Two layers:
 *  1. ads.css hides everything that is surely an ad, before the page draws.
 *  2. This file finds what a fixed list cannot: ads known only by a hint in
 *     their class name or by an "Advertisement" label, and the empty boxes
 *     that stay behind when an ad is hidden.
 *
 * It only hides. It removes no node and blocks no request, so turning it off
 * brings the page back at once, with no reload. It reads storage and never
 * writes it.
 */

(function bootBoyleAds() {
  if (globalThis.__boyleAdsAlive?.()) return;
  globalThis.__boyleAdsAlive = () => Boolean(chrome.runtime?.id);

  // After Boyle is reloaded, the copy that was in the page stops, and the new
  // copy takes over what it hid.
  const TAKEOVER = 'boyle-ads-takeover';
  document.dispatchEvent(new Event(TAKEOVER));
  let replaced = false;
  document.addEventListener(TAKEOVER, () => {
    replaced = true;
    active = false;
    observer?.disconnect();
    clearTimeout(timer);
  }, { once: true });

  const SETTINGS_KEY = 'ra.settings'; // same as src/shared/keys.js
  const ON = 'data-boyle-ads';
  const MARK = 'data-boyle-ad';
  const SCAN_GAP_MS = 400;
  const MAX_CLIMB = 6;
  const MAX_NODES = 400;

  /** Sure signs of an ad. Keep the same as ads.css. */
  const SURE_ADS = [
    '[data-google-query-id]',
    'iframe[id^="google_ads_iframe"]',
    '[id^="google_ads_iframe"][id$="__container__"]',
    '[id^="div-gpt-ad"]',
    '[id^="gpt_ad_"]',
    '[id^="gpt-ad-"]',
    'ins.adsbygoogle',
    '.google-auto-placed',
    'iframe[id^="aswift_"]',
    'iframe[src*="doubleclick.net"]',
    'iframe[src*="googlesyndication.com"]',
    'ins[data-anchor-status]',
    'amp-ad',
    'amp-sticky-ad',
    '#tads',
    '#tadsb',
    '#bottomads',
    'ytd-ad-slot-renderer',
    'ytd-rich-item-renderer:has(> #content > ytd-ad-slot-renderer)',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-display-ad-renderer',
    '#masthead-ad',
    '#player-ads',
    '.trc_spotlight_item.syndicatedItem',
    '.ob-dynamic-rec-container.ob-p',
    'iframe[src*="amazon-adsystem.com"]',
    'iframe[src*="adnxs.com"]',
    'iframe[src*="criteo."]',
    'iframe[src*="media.net"]',
    '[data-type="_mgwidget"]',
    '[id^="rc-widget-"]',
    '.colombiaonesuccess',
    '#carbonads',
    '[data-ea-publisher]',
    '.adthrive-ad',
    '.mv-ad-box',
    '.ezoic-ad',
    '.teads-inread',
  ].join(',');

  /** Google full-screen ads that hold a link click. See ads.css. */
  const KEEP = 'ins[data-vignette-loaded],ins[id^="gpt_unit_"]:not([data-anchor-status])';

  /** Names that only hint at an ad. Each match must pass looksLikeAd(). */
  const MAYBE_ADS = [
    '.ad-slot', '.ad-container', '.ad-wrapper', '.ad-unit', '.ad-banner', '.ad-box',
    '.ad-placement', '.ad-placeholder', '.adslot', '.ad_slot', '.adbox', '.ad-leaderboard',
    '.advert', '.advertisement', '.advertising', '.banner-ad', '.banner-ads',
    '.dfp-ad', '.dfp-slot', '.gpt-ad', '.google-ad', '.google-ads', '.sponsored-links',
    '[data-ad-slot]', '[data-ad-unit]', '[data-adunit]',
    '[aria-label="Advertisement" i]', '[aria-label="Advertisements" i]',
  ].join(',');

  /** A label that stands alone above an ad. */
  const AD_LABEL_RE = /^[\s\-–—:•|.]*(advertisements?|advt\.?|publicidad|publicité|anzeige|विज्ञापन)[\s\-–—:•|.]*$/i;

  /** Text that has no use once the ad next to it is hidden. */
  const LEFTOVER_RE = /^(ad|ads|advertisements?|advt\.?|publicidad|publicité|anzeige|विज्ञापन|sponsored|sponsored (links|content)|promoted( links| content)?|paid content|story continues below( this ad)?|article continues below( this ad)?|continue reading below( advertisement)?|scroll (down )?to continue( reading)?|subscribe to see fewer ads|remove ads|report (this )?ad|close( ad)?|(by )?(taboola|outbrain)|ads by google|x|×)$/i;

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'BR', 'HR']);
  const CONTENT_TAGS = new Set(['IMG', 'PICTURE', 'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'INPUT', 'TEXTAREA', 'SELECT', 'FORM']);
  const NEVER_HIDE = 'html,body,head,main,article,h1,[role="main"],#boyle-root';
  const AD_NAME_RE = /(^|[-_ ])(ads?|advert\w*|gpt|dfp|sponsor\w*|taboola|outbrain)([-_ \d]|$)/i;

  let active = false;
  let observer = null;
  let timer = null;
  let lastScan = 0;

  /** Every element that this file hides now. */
  let marked = new Set(document.querySelectorAll(`[${MARK}]`));

  /** @param {Element} el */
  function isProtected(el) {
    return el.matches(NEVER_HIDE) || !!el.querySelector('main,article,h1,[role="main"],#boyle-root,' + KEEP) || !!el.closest(KEEP);
  }

  /** @param {Element} el */
  function isAdFrame(el) {
    if (el.tagName !== 'IFRAME') return false;
    const src = el.getAttribute('src') || '';
    return !src || /^(about:|javascript:)/i.test(src) || el.matches(SURE_ADS);
  }

  /**
   * True when `el` holds nothing that a reader would miss: only ads, ad
   * labels, and empty boxes.
   * @param {Element} el
   * @param {Set<Element>} ads
   * @param {boolean} framesAreAds - count unnamed frames as ads (label case)
   */
  function onlyHoldsAds(el, ads, framesAreAds = false) {
    if (isProtected(el)) return false;
    let seen = 0;
    const stack = [...el.childNodes];
    while (stack.length) {
      const node = stack.pop();
      if (++seen > MAX_NODES) return false;
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.data.replace(/\s+/g, ' ').trim().replace(/[.:]$/, '');
        if (text && /[\p{L}\p{N}]/u.test(text) && !LEFTOVER_RE.test(text)) return false;
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || SKIP_TAGS.has(node.tagName)) continue;
      // `marked` is not checked here: a box hidden by an earlier scan must
      // prove again that it is still empty.
      if (ads.has(node) || node.matches(SURE_ADS)) continue;
      if (CONTENT_TAGS.has(node.tagName)) {
        if (framesAreAds && isAdFrame(node)) continue;
        if (node.tagName === 'IMG' && node.width <= 2 && node.height <= 2 && !marked.has(el)) continue;
        return false;
      }
      if (node.shadowRoot) return false;
      if (!node.firstChild) {
        // An empty box can be the place where the page adds content later.
        const name = `${node.id} ${node.getAttribute('class') || ''}`;
        if (node.id && !AD_NAME_RE.test(name)) return false;
        if (!marked.has(el) && node.offsetHeight >= 40 && !AD_NAME_RE.test(name)) return false;
        continue;
      }
      stack.push(...node.childNodes);
    }
    return true;
  }

  /**
   * Checks an element that is known only by its name.
   * @param {Element} el
   */
  function looksLikeAd(el) {
    if (isProtected(el)) return false;
    if (!marked.has(el)) {
      // Pages put a tiny or off-screen "ad" in place to detect ad blockers.
      // Leave it alone, or the page asks the reader to turn this off.
      const box = el.getBoundingClientRect();
      if (box.width < 20 || box.height < 20 || box.right < 0 || box.bottom + window.scrollY < 0) return false;
    }
    if (el.querySelector('video,form,textarea')) return false;
    // Real ads carry little text of their own. Articles about ads do not.
    return (el.textContent || '').length < 600 && el.querySelectorAll('p').length < 4;
  }

  /**
   * Taboola and Outbrain mix paid links with the site's own stories. Hide the
   * whole list only when every item in it is paid.
   * @param {Set<Element>} ads
   */
  function addPaidLists(ads) {
    const lists = [
      ['.trc_related_container', '.trc_spotlight_item', '.syndicatedItem'],
      ['.OUTBRAIN', '.ob-dynamic-rec-container', '.ob-p'],
    ];
    for (const [list, item, paid] of lists) {
      for (const el of document.querySelectorAll(list)) {
        const items = [...el.querySelectorAll(item)];
        if (items.length && items.every((i) => i.matches(paid)) && !isProtected(el)) ads.add(el);
      }
    }
  }

  /**
   * Finds a box that holds only an "Advertisement" label and a frame.
   * @param {Set<Element>} ads
   */
  function addLabelledAds(ads) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const labels = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.length < 60 && AD_LABEL_RE.test(node.data)) labels.push(node.parentElement);
    }
    for (const label of labels) {
      if (!label || SKIP_TAGS.has(label.tagName) || label.closest('a,button,nav,label')) continue;
      let best = null;
      for (let el = label, i = 0; el && i < MAX_CLIMB; el = el.parentElement, i++) {
        if (!onlyHoldsAds(el, ads, true)) break;
        best = el;
      }
      // The word alone proves nothing: it can be a heading. An ad has a frame
      // under its label, or the space for one.
      if (best && (marked.has(best) || best.querySelector('iframe') || best.offsetHeight >= 90)) ads.add(best);
    }
  }

  function scan() {
    timer = null;
    lastScan = performance.now();
    if (!active || !document.body) return;
    // A page can replace <html> (document.open), which drops the attribute.
    if (!document.documentElement.hasAttribute(ON)) document.documentElement.setAttribute(ON, '');

    /** @type {Set<Element>} */
    const ads = new Set();
    for (const el of document.querySelectorAll(SURE_ADS)) {
      if (!el.closest(KEEP)) ads.add(el);
    }
    addPaidLists(ads);
    for (const el of document.querySelectorAll(MAYBE_ADS)) {
      if (!ads.has(el) && looksLikeAd(el)) ads.add(el);
    }

    // Hide the box around an ad as well, so no blank space stays behind.
    const boxes = new Set(ads);
    for (const ad of ads) {
      for (let el = ad.parentElement, i = 0; el && i < MAX_CLIMB; el = el.parentElement, i++) {
        if (boxes.has(el)) continue;
        if (!onlyHoldsAds(el, boxes)) break;
        boxes.add(el);
      }
    }
    addLabelledAds(boxes);
    apply(boxes);
  }

  /** @param {Set<Element>} next */
  function apply(next) {
    for (const el of marked) if (!next.has(el)) unhide(el);
    for (const el of next) {
      if (!el.hasAttribute(MARK)) el.setAttribute(MARK, '');
      // Google writes `display: block !important` on some ads. Only another
      // inline value can win over that. The mark remembers the old value.
      if (el.style?.getPropertyPriority('display') === 'important' && el.style.display !== 'none') {
        el.setAttribute(MARK, el.style.display);
        el.style.setProperty('display', 'none', 'important');
      }
    }
    marked = next;
  }

  /** @param {Element} el */
  function unhide(el) {
    const before = el.getAttribute(MARK);
    el.removeAttribute(MARK);
    if (before) el.style.setProperty('display', before, 'important');
  }

  function scheduleScan() {
    if (timer !== null || !active) return;
    timer = setTimeout(scan, Math.max(0, SCAN_GAP_MS - (performance.now() - lastScan)));
  }

  function start() {
    if (active) return;
    active = true;
    document.documentElement.setAttribute(ON, '');
    observer = new MutationObserver(scheduleScan);
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-google-query-id', 'data-ad-status', 'data-anchor-status', 'data-vignette-loaded'],
    });
    scheduleScan();
  }

  function stop() {
    active = false;
    observer?.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = null;
    document.documentElement.removeAttribute(ON);
    apply(new Set());
  }

  /** @param {object|undefined} settings - the stored `ra.settings` record */
  function applySettings(settings) {
    const host = location.hostname.replace(/^www\./, '');
    const allowed = Array.isArray(settings?.adsAllowedSites) ? settings.adsAllowedSites : [];
    const siteOff = allowed.some((site) => host === site || host.endsWith(`.${site}`));
    if (settings?.hideAds !== false && !siteOff) start();
    else stop();
  }

  async function load() {
    if (replaced) return;
    try {
      applySettings((await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY]);
    } catch {
      stop(); // the extension was reloaded: leave this page alone
    }
  }

  // Boyle was turned off or removed, and no new copy came: put the page back.
  let goneChecks = 0;
  const watch = setInterval(() => {
    if (!replaced && chrome.runtime?.id) return;
    if (!replaced && ++goneChecks < 3) return;
    clearInterval(watch);
    if (!replaced) stop();
  }, 2000);

  load();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) applySettings(changes[SETTINGS_KEY].newValue);
  });
  // A page that comes back from the back/forward cache can have missed a change.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) load();
  });
})();
