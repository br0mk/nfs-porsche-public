// The game site's Worker (deployment/game-worker.mjs) on this computer, with its R2 bucket played by
// local files: a release made of a browser build (nfs5.js, nfs5.wasm, default-saves.zip), the game's
// page files (audio-worklet.js) and a game folder. Nothing is uploaded; the page is served exactly as the
// Worker would serve it (localised pages, COOP/COEP, ranges), so a release can be tried before deploying.
//   node scripts/local_preview.mjs --build <recon/host/obj-web> --web <recon/host/web> --disc <game folder> [--texpack <dir>] [--port 8796]
// Open http://127.0.0.1:<port>/?lang=de (127.0.0.1 is a secure context: shared memory works).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../deployment/game-worker.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
for (const k of ['build', 'web', 'disc']) if (!args[k]) { console.error(`--${k} is required`); process.exit(2); }
const port = +(args.port || 8796), RELEASE = 'local';
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.zip': 'application/zip', '.html': 'text/html' };

// the bucket: <release>/build/*, <release>/disc/* (with disc/manifest.json as deploy_game.py makes it), <release>/<page files>
function manifest() {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name), r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r); else out.push({ path: r, size: fs.statSync(p).size });
    }
  };
  walk(args.disc, '');
  return Buffer.from(JSON.stringify(out));
}
let manifestData = null, packIndex = null;
function source(key) {
  if (!key.startsWith(RELEASE + '/')) return null;
  let rel = key.slice(RELEASE.length + 1);
  if (rel.split('/').includes('..')) return null;
  if (rel === 'disc/manifest.json') return { data: manifestData ||= manifest() };
  if (rel.startsWith('texpack/') && args.texpack) {
    if (rel === 'texpack/index.json') return { data: packIndex ||= Buffer.from(JSON.stringify(fs.readdirSync(args.texpack).filter((f) => f.endsWith('.nfp')).map((f) => f.slice(0, -4)).sort())) };
    rel = rel.slice(8);
    const file = path.join(args.texpack, rel);
    try { const st = fs.statSync(file); return st.isFile() ? { file, size: st.size } : null; } catch { return null; }
  }
  const file = rel.startsWith('build/') ? path.join(args.build, rel.slice(6))
    : rel.startsWith('disc/') ? path.join(args.disc, rel.slice(5)) : path.join(args.web, rel);
  try { const st = fs.statSync(file); return st.isFile() ? { file, size: st.size } : null; } catch { return null; }
}
function object(key, range) {
  const s = source(key);
  if (!s) return null;
  const size = s.data ? s.data.length : s.size;
  let offset = 0, length = size, r;
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  if (m) {
    if (m[1] === '') { offset = Math.max(0, size - +m[2]); r = { suffix: +m[2] }; }
    else { offset = +m[1]; const end = m[2] === '' ? size - 1 : Math.min(+m[2], size - 1); length = end - offset + 1; r = { offset, length }; }
  }
  let body = s.data ? s.data.subarray(offset, offset + length) : null;
  if (!body) {                                  // only the bytes asked for (the music archive is 115 MB)
    body = Buffer.alloc(Math.max(0, length));
    const fd = fs.openSync(s.file, 'r');
    try { fs.readSync(fd, body, 0, body.length, offset); } finally { fs.closeSync(fd); }
  }
  return {
    size, range: r, httpEtag: `"${size}"`, body,
    writeHttpMetadata(h) { h.set('Content-Type', types[path.extname(key)] || 'application/octet-stream'); },
  };
}
const env = {
  RELEASE,
  ...(args.texpack ? { TEXPACK: RELEASE + '/texpack' } : {}),
  GAME: { head: async (key) => object(key, null), get: async (key, opt) => object(key, opt?.range?.get?.('Range')) },
};

http.createServer(async (req, res) => {
  try {
    const request = new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers: req.headers });
    const response = await worker.fetch(request, env, { waitUntil() {} });
    const headers = {};
    response.headers.forEach((v, k) => { headers[k] = headers[k] ? headers[k] + ', ' + v : v; });
    res.writeHead(response.status, headers);
    if (response.body) res.end(Buffer.from(await response.arrayBuffer())); else res.end();
  } catch (e) {
    res.writeHead(500); res.end(String(e.stack || e));
  }
}).listen(port, '127.0.0.1', () => console.log(`site preview: http://127.0.0.1:${port}/ (release ${RELEASE}: ${args.build})`));
