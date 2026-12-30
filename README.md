<table align="right"><tr><td><img width="400" src="docs/demo.gif" alt="Boyle hides an ad, then reads the article aloud and highlights each word"></td></tr></table>

# Boyle

Boyle is a Chrome extension that reads web pages out loud, hides ads, and
helps you stay on task.

## What it does

- Reads articles, blogs, and most web pages aloud, sentence by sentence.
- Works on X (Twitter) too: reads tweets, threads, and long-form Articles.
- Highlights the sentence it is currently reading on the page.
- Skips images. Reads real captions if a page has them.
- Hides Google ads, other ads, and sponsored links. You can turn this
  off for one site or for all sites.
- Lets you play, pause, skip forward or back, and change speed.
- Blocks sites that distract you, gives them a daily limit, or makes you wait
  before they open.
- Keeps a timer on top of every site.
- Plays videos faster or slower on any site: YouTube, Netflix, Prime Video, and
  more.
- Cleans up YouTube: hides Shorts, the home feed, suggested videos, and more.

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
5. Open any page and click the toolbar icon. A small menu opens with six
   rows. Click a row to see its options.
   - **Read aloud**: press play to start. The shortcut is Option+Shift+R
     (Alt+Shift+R on Windows).
   - **Hide ads**: use the switch to turn it on or off for this site.
   - **Block sites**: add a site and pick what happens (see below).
   - **Timer**: pick 10, 15, or 30 minutes, or your own number up to 600. Drag
     the timer where you like. At zero, **Change tab** takes you to the last
     tab you used on another site. On YouTube the video is paused as well.
   - **Speed up videos**: drag the slider (0.1× to 5×) or pick a quick speed.
     Every tab uses it, and Boyle remembers it. The switch goes back to normal
     speed. Calls and live streams are not sped up. If you have another speed
     extension, remove it, because the two change each other's speed.
   - **Clean up YouTube**: use the switch for all of it. The settings page has
     the full list.

The voice needs the backend from step 3. The other five tools work without it.

### Block sites

| Choice | What happens |
|---|---|
| **Block** | To open the site, you type at least 6 words about what you should be doing. You choose for how long. |
| **Daily limit** | The site is open until your minutes for the day run out. Then it is blocked. |
| **Pause first** | You wait 10 seconds, then choose. Boyle does not ask again for 10 minutes. |

- A site covers its subdomains: `x.com` also covers `pro.x.com`.
- **Lock in** blocks the whole list for 25 minutes, 1 hour, or 2 hours. You
  cannot open or remove a site until it ends.
- **Block only at set hours** keeps the list open outside the days and hours
  you pick. A range such as 22:00 to 06:00 runs past midnight.
- **See your week** shows how often each site was blocked, the time you spent,
  and the words you typed. It stays on your computer for 30 days.
- A change that makes a site easier to open asks for the 6 words first.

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
