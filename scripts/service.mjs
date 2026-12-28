/**
 * scripts/service.mjs
 *
 * Runs the voice server as a macOS LaunchAgent, so nobody has to start it by
 * hand: launchd starts it at login and starts it again if it ever stops.
 *
 *   npm run service:install     install (or update) and start
 *   npm run service:status      is it installed, and does it answer?
 *   npm run service:uninstall   stop it and remove it
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../backend/config.js';

const LABEL = 'local.boyle.server';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLIST = path.join(os.homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const LOG = path.join(os.homedir(), 'Library/Logs/Boyle-server.log');
const DOMAIN = `gui/${process.getuid?.()}`;
const HEALTH_URL = `http://127.0.0.1:${config.port}/v1/health`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const launchctl = (...args) => spawnSync('launchctl', args, { encoding: 'utf8' });
const isLoaded = () => launchctl('print', `${DOMAIN}/${LABEL}`).status === 0;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function xml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The `node` on PATH, not process.execPath: Homebrew resolves the latter to
 *  a versioned folder that the next `brew upgrade` deletes. */
function stableNodePath() {
  return execFileSync('/usr/bin/which', ['node'], { encoding: 'utf8' }).trim();
}

function plist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(stableNodePath())}</string>
    <string>${xml(path.join(REPO, 'backend/server.js'))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(REPO)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>1</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict>
</plist>
`;
}

async function health() {
  try {
    const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(2000) });
    return await res.json();
  } catch {
    return null;
  }
}

async function waitFor(check, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(200);
  }
  return null;
}

async function unload() {
  if (!isLoaded()) return;
  launchctl('bootout', `${DOMAIN}/${LABEL}`);
  if (!(await waitFor(() => !isLoaded(), 10000))) fail('The old service did not stop. Try again.');
}

async function install() {
  if (!fs.existsSync(path.join(REPO, 'backend/node_modules/express'))) {
    fail('Run "npm install" in the backend folder first.');
  }
  await unload();
  if (await health()) {
    fail(`Another voice server already uses port ${config.port}. Stop it (Ctrl+C in its terminal), then run this again.`);
  }
  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  fs.writeFileSync(PLIST, plist());
  launchctl('enable', `${DOMAIN}/${LABEL}`);
  const result = launchctl('bootstrap', DOMAIN, PLIST);
  if (result.status !== 0) fail(`launchctl could not start the service: ${result.stderr.trim()}`);

  const info = await waitFor(health, 10000);
  if (!info) fail(`The service started but does not answer. See ${LOG}`);
  console.log(`The voice server is running at ${HEALTH_URL} and starts by itself at login.`);
  if (info.mock) console.warn('It plays placeholder tones: set SARVAM_API_KEY in backend/.env, then run this again.');
}

async function status() {
  const info = await health();
  console.log(`Installed: ${isLoaded() ? 'yes' : 'no'}`);
  console.log(`Answers:   ${info ? `yes, up ${info.uptime_s} s, ${info.mock ? 'mock tones' : info.model}` : 'no'}`);
  console.log(`Log:       ${LOG}`);
  if (!info) process.exitCode = 1;
}

async function uninstall() {
  await unload();
  fs.rmSync(PLIST, { force: true });
  console.log('The voice server service is removed.');
}

if (process.platform !== 'darwin') fail('This service works on macOS only. Use "npm run backend".');
const command = { install, status, uninstall }[process.argv[2]];
if (!command) fail('Usage: node scripts/service.mjs install|status|uninstall');
await command();
