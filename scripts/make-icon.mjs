// Builds assets/ai-bucket-monitor.ico (16–256 px) from the app's bucket mark, plus the home-screen
// app icons in public/ (192, 512, maskable 512, and the 180 px Apple touch icon).
// Renders with the installed Microsoft Edge through Playwright, then packs PNG frames into an ICO.
//   node scripts/make-icon.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

// Same drawing as the in-app AppMark, with fixed colors and a slightly bolder stroke for small sizes.
const svg = (stroke) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <defs><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6cc4ec"/><stop offset="1" stop-color="#2f8fcf"/></linearGradient></defs>
  <rect x="0.75" y="0.75" width="30.5" height="30.5" rx="8" fill="#161d28" stroke="#33435a" stroke-width="1.2"/>
  <path d="M8.5 10.5h15l-1.6 12.2a2 2 0 0 1-2 1.8h-7.8a2 2 0 0 1-2-1.8z" fill="none" stroke="#e8edf4" stroke-width="${stroke}" stroke-linejoin="round"/>
  <path d="M10.2 16.2h11.6l-.86 6.4a1 1 0 0 1-1 .9h-7.9a1 1 0 0 1-1-.9z" fill="url(#w)"/>
  <path d="M11 10.5c0-2.6 2.2-4.5 5-4.5s5 1.9 5 4.5" fill="none" stroke="#8a97ac" stroke-width="${stroke * 0.9}" stroke-linecap="round"/>
</svg>`;

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge', headless: true });
const page = await browser.newPage({ deviceScaleFactor: 1 });
const frames = [];
for (const size of SIZES) {
  await page.setViewportSize({ width: size, height: size });
  const stroke = size <= 24 ? 2.2 : size <= 48 ? 1.9 : 1.6;
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg(stroke).replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`,
  );
  frames.push({ size, png: await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } }) });
}

// Home-screen icons. "Maskable" fills the whole square and keeps the mark inside Android's safe zone.
const appIcons = [
  { file: 'icon-192.png', size: 192, maskable: false },
  { file: 'icon-512.png', size: 512, maskable: false },
  { file: 'icon-maskable-512.png', size: 512, maskable: true },
  { file: 'apple-touch-icon.png', size: 180, maskable: true },
];
for (const icon of appIcons) {
  await page.setViewportSize({ width: icon.size, height: icon.size });
  const inner = Math.round(icon.size * (icon.maskable ? 0.72 : 1));
  const mark = svg(1.6).replace('<svg ', `<svg width="${inner}" height="${inner}" `);
  await page.setContent(
    `<html><body style="margin:0;width:${icon.size}px;height:${icon.size}px;display:grid;place-items:center;background:${icon.maskable ? '#161d28' : 'transparent'}">${mark}</body></html>`,
  );
  const png = await page.screenshot({ omitBackground: !icon.maskable, clip: { x: 0, y: 0, width: icon.size, height: icon.size } });
  writeFileSync(path.join(root, 'public', icon.file), png);
}
await browser.close();

// ICO container: 6-byte header, 16-byte directory entries, then PNG-compressed frames.
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(frames.length, 4);
let offset = 6 + 16 * frames.length;
const entries = frames.map(({ size, png }) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(size >= 256 ? 0 : size, 0);
  e.writeUInt8(size >= 256 ? 0 : size, 1);
  e.writeUInt8(0, 2);
  e.writeUInt8(0, 3);
  e.writeUInt16LE(1, 4);
  e.writeUInt16LE(32, 6);
  e.writeUInt32LE(png.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += png.length;
  return e;
});
const out = path.join(root, 'assets', 'ai-bucket-monitor.ico');
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, Buffer.concat([header, ...entries, ...frames.map((f) => f.png)]));
writeFileSync(path.join(root, 'assets', 'ai-bucket-monitor-256.png'), frames.at(-1).png);
console.log(`wrote ${out} (${SIZES.join(', ')} px) and ${appIcons.map((i) => i.file).join(', ')} in public/`);
