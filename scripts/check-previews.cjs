// Exercise the shipped media as well as the HTML renderer. A stale dark
// screenshot or an accent in navigation should fail even if every link works.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const assets = path.resolve(__dirname, '../assets');
const statusViews = new Set(['editor', 'experiments', 'gpu-matrix', 'gpu-panel', 'gpu-processes', 'reproducibility', 'deliveries', 'commands']);
let minimumLight = 1, maximumColor = 0;
async function check(source, name, options = {}) {
  const { data, info } = await sharp(source, options).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const count = info.width * info.height;
  const icon = name === 'app icon', movie = name.startsWith('frame ');
  assert.equal(info.channels, 3);
  assert(info.width >= (icon ? 512 : 900) && info.height >= (icon ? 512 : 600), name + ' dimensions');
  let light = 0, colored = 0, dark = 0;
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (Math.min(r, g, b) > 190) light++;
    if (Math.max(r, g, b) < 110) dark++;
    if (Math.max(r, g, b) - Math.min(r, g, b) > 8) colored++;
  }
  assert(light / count > (icon ? .5 : .89) && dark / count > .003, name + ' must have a light background and readable foreground');
  assert(colored / count <= (movie || statusViews.has(name) ? .01 : 0), name + ' unexpected color coverage');
  if (!icon) minimumLight = Math.min(minimumLight, light / count);
  maximumColor = Math.max(maximumColor, colored / count);
}
async function main() {
  await check(path.join(assets, '../build/icon_512.png'), 'app icon');
  const dir = path.join(assets, 'screenshots');
  const names = fs.readdirSync(dir).filter((file) => file.endsWith('.png'));
  for (const name of names) await check(path.join(dir, name), name.slice(0, -4));
  const gif = path.join(assets, 'demo/workflow.gif');
  const { pages, delay } = await sharp(gif).metadata();
  assert(pages >= 20 && delay.length === pages && delay.every((d) => d > 0), 'Missing animation frames');
  for (let i = 0; i < pages; i++) await check(gif, 'frame ' + i, { page: i });
  assert(fs.statSync(path.join(assets, 'demo/workflow.webm')).size > 0, 'Missing WebM walkthrough');
  console.log(JSON.stringify({ screenshots: names.length, gifFrames: pages, durationMs: delay.reduce((a,b) => a + b, 0), minimumLight, maximumColor }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
