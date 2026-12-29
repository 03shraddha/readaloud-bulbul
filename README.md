<table align="right"><tr><td><img width="400" src="docs/demo.gif" alt="Boyle reads an article aloud and highlights each sentence and word"></td></tr></table>

# Boyle

Boyle is a Chrome extension that reads web pages out loud.

## What it does

- Reads articles, blogs, and most web pages aloud, sentence by sentence.
- Works on X (Twitter) too: reads tweets, threads, and long-form Articles.
- Highlights the sentence it is currently reading on the page.
- Skips images. Reads real captions if a page has them.
- Hides Google ads, other ads, and sponsored links. You can turn this
  off for one site or for all sites.
- Lets you play, pause, skip forward or back, and change speed.

## How to use it

1. Get a Sarvam API key at [sarvam.ai](https://www.sarvam.ai).
2. Clone this repo and add your key to `backend/.env` (copy it from
   `backend/.env.example` first).
3. Install the backend as a background service (macOS). You do this once:
   ```bash
   cd backend && npm install && cd ..
   npm run service:install
   ```
   It starts at login and starts again if it stops. `npm run service:status`
   shows its state, and `npm run service:uninstall` removes it. If you change
   `backend/.env` or move this folder, run `npm run service:install` again.
   On other systems, use `npm run backend` and keep that terminal open.
4. Load the extension in Chrome:
   - Go to `chrome://extensions`
   - Turn on **Developer mode**
   - Click **Load unpacked** and pick this repo's folder
   - Pin the toolbar icon
5. Open any page and click the toolbar icon. A small menu opens with two
   rows. Click a row to see its options.
   - **Read aloud**: press play to start. The shortcut is Option+Shift+R
     (Alt+Shift+R on Windows).
   - **Hide ads**: use the switch to turn it on or off for this site.

No API key yet? Run `npm run backend:mock` instead. It plays a placeholder
tone so you can try the extension without one.

Your API key stays on your own machine. It is never sent to Chrome and
never committed to git.

## More docs

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), how the extension is
  built.
- [`docs/CONTRACTS.md`](docs/CONTRACTS.md), the message and storage
  contracts.
- [`docs/TESTING.md`](docs/TESTING.md), the manual test checklist.
