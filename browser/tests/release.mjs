// The Worker's release mapping: the build of the page's own release (build/...?r=<release>), the game
// folder from DISC_RELEASE when it is set, and the asset bases the official page gets.
import assert from 'node:assert/strict';
import worker from '../deployment/game-worker.mjs';
const asked = [];
const GAME = {
  head: async (key) => (asked.push(key), { size: 1, httpEtag: '"x"', writeHttpMetadata() {} }),
  get: async (key) => (asked.push(key), { size: 1, httpEtag: '"x"', body: 'x', writeHttpMetadata() {} }),
};
const env = { GAME, RELEASE: 'web-20261201-120000', DISC_RELEASE: 'web-20261102-140719' };
const get = async (url, e = env) => { asked.length = 0; const r = await worker.fetch(new Request(url), e, {}); return [r, asked[0]]; };

let [r, key] = await get('https://nfspu-game.nfspu.workers.dev/build/nfs5.js');
assert.equal(r.status, 200); assert.equal(key, 'web-20261201-120000/build/nfs5.js');
[, key] = await get('https://nfspu-game.nfspu.workers.dev/build/nfs5.js?r=web-20261102-140719');
assert.equal(key, 'web-20261102-140719/build/nfs5.js');
[, key] = await get('https://nfspu-game.nfspu.workers.dev/build/nfs5.js?r=../secret');
assert.equal(key, 'web-20261201-120000/build/nfs5.js');
[, key] = await get('https://nfspu-game.nfspu.workers.dev/disc/manifest.json?r=web-20261201-120000');
assert.equal(key, 'web-20261102-140719/disc/manifest.json');
[, key] = await get('https://nfspu-game.nfspu.workers.dev/disc/Music/a.bin', { GAME, RELEASE: 'web-20261201-120000' });
assert.equal(key, 'web-20261201-120000/disc/Music/a.bin');

const html = await (await worker.fetch(new Request('https://nfspu.online/?lang=en'), env, {})).text();
assert.match(html, /window\.nfspuAssetBase="https:\/\/static\.nfspu\.online\/web-20261201-120000\/"/);
assert.match(html, /window\.nfspuDiscBase="https:\/\/static\.nfspu\.online\/web-20261102-140719\/"/);
assert.match(html, /window\.nfspuRelease="web-20261201-120000"/);
const page = await (await worker.fetch(new Request('https://nfspu.online/nfs5-page.js'), env, {})).text();
assert.match(page, /loadScript\('build\/nfs5\.js'\+\(window\.nfspuRelease\?'\?r='\+window\.nfspuRelease:''\)\)/);
assert.match(page, /window\.nfspuDiscBase\|\|window\.nfspuAssetBase\|\|location\.href/);
[r, key] = await get('https://nfspu-game.nfspu.workers.dev/texpack/0011223344556677.nfp', { ...env, TEXPACK: 'texpack-1' });
assert.equal(key, 'texpack-1/0011223344556677.nfp');
[r] = await get('https://nfspu-game.nfspu.workers.dev/texpack/index.json');
assert.equal(r.status, 404);
const packed = await (await worker.fetch(new Request('https://nfspu.online/?lang=en'), { ...env, TEXPACK: 'texpack-1' }, {})).text();
assert.match(packed, /window\.nfspuTexpackBase="https:\/\/static\.nfspu\.online\/texpack-1\/"/);
assert.doesNotMatch(html, /nfspuTexpackBase/);
console.log('PASS: build of the page\'s release, game folder from DISC_RELEASE, texture pack prefix, asset bases');
