#!/usr/bin/env node
/**
 * scripts/make-icons.mjs
 *
 * Zero-dependency Node script that writes the four placeholder toolbar
 * icons by emitting raw PNG chunks (IHDR/IDAT/IEND, deflated via
 * node:zlib): a pale rounded key with an orange sound wave, in the colours of
 * src/shared/theme.js. No Sarvam logo, monogram, or wordmark — this is
 * a generic abstract mark only.
 *
 * Keeps binary icon assets reproducible from source instead of checking in
 * mystery blobs. Run with: node scripts/make-icons.mjs
 */

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = join(__dirname, '..', 'icons');

const SIZES = [16, 32, 48, 128];

// The colours of src/shared/theme.js: a pale raised key with an orange wave.
const KEY_LIGHT = [0xfb, 0xfc, 0xfd];
const KEY_DARK = [0xd3, 0xda, 0xe5];
const WAVE = [0xff, 0x6a, 0x33];

/** Samples per pixel side, for smooth edges. */
const SAMPLES = 6;

function crc32(buf) {
  let crc = ~0;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function lerp(a, b, t) {
  return Math.round(a + (b - a) * t);
}

/** Is the point inside a rounded box? All values are parts of the icon size. */
function inRoundedBox(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const dx = x - Math.min(Math.max(x, x0 + r), x1 - r);
  const dy = y - Math.min(Math.max(y, y0 + r), y1 - r);
  return dx * dx + dy * dy <= r * r;
}

/** @returns {number[]|null} the colour at a point, or null outside the icon */
function colorAt(x, y) {
  if (!inRoundedBox(x, y, 0, 0, 1, 1, 0.27)) return null;
  const half = 0.052;
  const bars = [0.15, 0.31, 0.21];
  for (let i = 0; i < bars.length; i++) {
    const cx = 0.5 + (i - 1) * 0.2;
    if (inRoundedBox(x, y, cx - half, 0.5 - bars[i], cx + half, 0.5 + bars[i], half)) return WAVE;
  }
  const t = (x + y) / 2;
  return KEY_LIGHT.map((c, k) => lerp(c, KEY_DARK[k], t));
}

/**
 * @param {number} size
 * @returns {Buffer} raw RGBA rows, each with a leading 0x00 filter byte
 */
function renderRGBA(size) {
  const rowBytes = size * 4 + 1;
  const raw = Buffer.alloc(rowBytes * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0];
      let hits = 0;
      for (let s = 0; s < SAMPLES * SAMPLES; s++) {
        const px = (x + ((s % SAMPLES) + 0.5) / SAMPLES) / size;
        const py = (y + (Math.floor(s / SAMPLES) + 0.5) / SAMPLES) / size;
        const color = colorAt(px, py);
        if (!color) continue;
        hits++;
        color.forEach((c, k) => (sum[k] += c));
      }
      if (!hits) continue;
      const offset = y * rowBytes + 1 + x * 4;
      sum.forEach((c, k) => (raw[offset + k] = Math.round(c / hits)));
      raw[offset + 3] = Math.round((255 * hits) / (SAMPLES * SAMPLES));
    }
  }
  return raw;
}

function encodePng(size) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(size, 0); // width
  ihdrData.writeUInt32BE(size, 4); // height
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // color type: RGBA
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdr = chunk('IHDR', ihdrData);

  const raw = renderRGBA(size);
  const idatData = deflateSync(raw);
  const idat = chunk('IDAT', idatData);

  const iend = chunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdr, idat, iend]);
}

function main() {
  mkdirSync(ICONS_DIR, { recursive: true });
  for (const size of SIZES) {
    const png = encodePng(size);
    const outPath = join(ICONS_DIR, `icon${size}.png`);
    writeFileSync(outPath, png);
    console.log(`wrote ${outPath} (${png.length} bytes)`);
  }
}

main();
