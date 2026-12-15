// Generate only the Pages artifact. The LFS object and the offline release stay identical.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Script } from 'node:vm';

const source = readFileSync('Discovery-Astra-4K.html', 'utf8');
const layers = new Map();
let html = source.replace(/<script type="application\/json" id="p-([\w-]+)">([\s\S]*?)<\/script>\s*/g,
  (_, key, data) => {
    assert(!layers.has(key), 'Duplicate layer: ' + key);
    layers.set(key, data);
    return '';
  });
assert(layers.has('score'), 'Missing score. Check out the HTML with Git LFS first.');
const score = JSON.parse(layers.get('score'));
const keyName = n => 'k' + String(n).padStart(4, '0');
const frames = score.shots.flat();
const cover = 521;
const poster = frames.indexOf(cover);
assert(poster >= 0);

// Cover, opening, and visible credits must render without another round trip.
const inline = new Set(['score', ...frames.slice(0, 6).map(keyName),
  ...frames.slice(poster, poster + 2).map(keyName)]);
const order = frames.map(n => [n, keyName(n)]);
for (const b of score.blocks) {
  const key = 't' + b.id;
  if (b.start <= cover + 28 && b.start + b.states.length >= cover - 25) inline.add(key);
  order.push([b.start - 28, key]);
}
const take = key => {
  const value = layers.get(key);
  assert(value, 'Missing layer: ' + key);
  layers.delete(key);
  return JSON.parse(value);
};
const head = [...inline].map(key =>
  '<script type="application/json" id="p-' + key + '">' +
  JSON.stringify(take(key)).replaceAll('<', '\\u003c') + '</script>').join('\n');

// Keep the response for each group small, even in sections with very dense artwork.
mkdirSync('_site/frames', { recursive: true });
const files = [], manifest = {};
let pack = {}, size = 0;
function flush() {
  if (!size) return;
  const data = JSON.stringify(pack);
  const url = 'frames/' + createHash('sha256').update(data).digest('hex').slice(0, 20) + '.json';
  for (const key of Object.keys(pack)) manifest[key] = files.length;
  files.push(url);
  writeFileSync('_site/' + url, data);
  pack = {};
  size = 0;
}
for (const [, key] of order.sort(([a], [b]) => a - b)) {
  if (inline.has(key)) continue;
  const length = layers.get(key).length;
  if (size + length > 1100000) flush();
  pack[key] = take(key);
  size += length;
}
flush();
const timelineEnd = files.length;
pack = { contours: take('contours') };
size = 1;
flush();
assert.equal(layers.size, 0, 'Unexpected data in the offline edition');

// This function runs in the browser, separately from the renderer's GPU cache.
function installLoader(manifest, files, timelineEnd) {
  const cache = new Map();
  async function request(i, priority) {
    for (let attempt = 0; ; ++attempt) {
      try {
        const response = await fetch(files[i], { priority, signal: AbortSignal.timeout(25000) });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
      } catch (e) {
        if (attempt === 2) throw e;
        await new Promise(done => setTimeout(done, 350 * (attempt + 1)));
      }
    }
  }
  function load(i, priority) {
    if (cache.has(i)) return cache.get(i);
    const pending = request(i, priority).catch(error => {
      if (cache.get(i) === pending) cache.delete(i);
      throw error;
    });
    cache.set(i, pending);
    if (cache.size > 12) cache.delete(cache.keys().next().value);
    return pending;
  }
  let last = -2;
  function prime(i) {
    if (i === last) return;
    last = i;
    for (let j = i + 1; j <= i + 4 && j < timelineEnd; ++j)
      load(j, 'low').catch(() => {});
  }
  window.readDiscoveryLayer = async key => {
    if (key === 'k0000') prime(-1);
    const local = document.getElementById('p-' + key);
    if (local) return JSON.parse(local.textContent);
    const index = manifest[key];
    if (index === undefined) throw new Error('图层缺失：' + key);
    const group = load(index, 'high');
    if (key.startsWith('k')) prime(index);
    return (await group)[key];
  };
}

// Adapt just the data accessor; fail the build if the bundle's interface changes.
const accessor = /let ([\w$]+)=document\.getElementById\("p-"\+([\w$]+)\);if\(!\1\)throw new Error\([^;]+\);return JSON\.parse\(\1\.textContent\)/g;
assert.equal([...html.matchAll(accessor)].length, 1, 'Unrecognized layer loader');
html = html.replace(accessor, 'return window.readDiscoveryLayer($2)');
assert(html.includes("connect-src 'none'"));
html = html.replace("connect-src 'none'", "connect-src 'self'");
const start = html.lastIndexOf('<script>');
assert(start > 0);
const loader = '(' + installLoader + ')(' + [manifest, files, timelineEnd].map(v => JSON.stringify(v)).join(',') + ');';
html = html.slice(0, start) + head + '\n<script>' + loader + '</script>\n' + html.slice(start);
for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(js);
writeFileSync('_site/index.html', html);
console.log('HTML:', Buffer.byteLength(html), 'bytes;', files.length, 'groups;', frames.length, 'plates');
