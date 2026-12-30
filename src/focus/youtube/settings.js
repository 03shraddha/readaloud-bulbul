/**
 * src/focus/youtube/settings.js
 *
 * Every "Clean up YouTube" setting, for the content script, the toolbar menu
 * and the settings page. Classic script: puts `BoyleYouTube` on globalThis.
 *
 * `group` and `parent` only shape the settings page. A setting with a `menu`
 * name also shows in the toolbar menu. Each key becomes a `boyle-yt-<key>`
 * attribute on <html> while it is on, and content.css reads those attributes.
 * The values are in chrome.storage.sync, one key each, plus `yt_on` for all.
 */

(() => {
  const SETTINGS = [
    // Home and navigation
    { key: "shorts", menu: "Hide Shorts", label: "Hide Shorts", hint: "Shelves, tabs, search results, sidebar link", group: "Shorts", def: true },
    { key: "shorts_page", label: "Open Shorts as normal videos", hint: "Plays /shorts/ links in the regular player. Off sends them Home", group: "Shorts", def: true, parent: "shorts" },
    { key: "feed", menu: "Hide home feed", label: "Hide home feed", group: "Home and menus", def: true },
    { key: "redirect_home", label: "Open Subscriptions instead of Home", group: "Home and menus", def: false, parent: "feed" },
    { key: "subs", label: "Hide Subscriptions", group: "Home and menus", def: false },
    { key: "trending", label: "Hide Explore and Trending", group: "Home and menus", def: false },
    { key: "you", label: "Hide the You and History section", group: "Home and menus", def: false },
    { key: "moreyt", label: "Hide More from YouTube", group: "Home and menus", def: true },
    { key: "header", label: "Hide top header", group: "Home and menus", def: false },
    { key: "notifs", label: "Hide notification bell and count", group: "Home and menus", def: true, parent: "header" },
    { key: "search", label: "Hide extra shelves in search", hint: "People also watched, For you, and similar", group: "Home and menus", def: true },
    // Watch page
    { key: "sidebar", menu: "Hide suggested videos", label: "Hide video sidebar", group: "Watch page", def: true },
    { key: "recommended", label: "Hide recommended videos", group: "Watch page", def: true, parent: "sidebar" },
    { key: "chat", label: "Hide live chat", group: "Watch page", def: true, parent: "sidebar" },
    { key: "playlists", label: "Hide playlist panel", group: "Watch page", def: true, parent: "sidebar" },
    { key: "donate", label: "Hide fundraiser", group: "Watch page", def: true, parent: "sidebar" },
    { key: "endscreen", menu: "Hide end screens", label: "Hide end screen feed", group: "Watch page", def: true },
    { key: "cards", label: "Hide end screen cards", group: "Watch page", def: true },
    { key: "comments", menu: "Hide comments", label: "Hide comments", group: "Watch page", def: false },
    { key: "prof", label: "Hide comment profile photos", group: "Watch page", def: false, parent: "comments" },
    { key: "mix", label: "Hide Mixes", group: "Watch page", def: false },
    { key: "merch", label: "Hide merch, tickets, offers", group: "Watch page", def: true },
    { key: "meta", label: "Hide video info", group: "Watch page", def: false },
    { key: "bar", label: "Hide buttons bar", group: "Watch page", def: false, parent: "meta" },
    { key: "channel", label: "Hide channel row", group: "Watch page", def: false, parent: "meta" },
    { key: "desc", label: "Hide description", group: "Watch page", def: false, parent: "meta" },
    { key: "autoplay", label: "Turn off autoplay", group: "Watch page", def: true },
    { key: "annotations", label: "Hide annotations", group: "Watch page", def: true },
    // Extras
    { key: "thumbs", label: "Blur thumbnails until hover", hint: "Take the pull out of the click bait", group: "Extras", def: false },
    { key: "stats", label: "Hide view and like counts", group: "Extras", def: false },
    { key: "premium", label: "Hide Premium and upgrade prompts", group: "Extras", def: true },
    { key: "previews", label: "Turn off hover video previews", group: "Extras", def: false }
  ];

  const DEFAULTS = { yt_on: true };
  for (const s of SETTINGS) DEFAULTS[s.key] = s.def;

  globalThis.BoyleYouTube = { SETTINGS, DEFAULTS, KEYS: SETTINGS.map((s) => s.key) };
})();
