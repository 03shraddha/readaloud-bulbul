/**
 * src/shared/sites.js
 *
 * What kind of page a tab shows, and the site names for the "hide ads" exceptions (`settings.adsAllowedSites`).
 * hide-ads.js is a classic script and cannot import this file, so it applies
 * the same rule itself.
 */

/**
 * @param {string|undefined} url
 * @returns {string|null} host without "www.", or null for a non-web page
 */
export function siteOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/**
 * @param {string|undefined} url
 * @returns {boolean} true for pages Boyle can read: web pages and local files
 */
export function isReadable(url) {
  return /^(https?|file):/i.test(url || '');
}

/**
 * @param {string} host
 * @param {string[]} sites
 * @returns {boolean} true if `host` is one of `sites` or a subdomain of one
 */
export function isSiteListed(host, sites) {
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

/**
 * The exception list after the reader turns hiding on or off for one site.
 * @param {string} host
 * @param {string[]} sites
 * @param {boolean} hide
 * @returns {string[]}
 */
export function setSiteHidden(host, sites, hide) {
  const rest = sites.filter((site) => host !== site && !host.endsWith(`.${site}`));
  return hide ? rest : [...rest, host].sort();
}
