// Page side of the browser build: puts the user's game folder into the Emscripten file
// system (/game), starts the recompiled game (build/nfs5.js, a worker runs main) and
// draws the frames it presents into the canvas; keyboard and mouse go to the game.
'use strict';

const $ = (id) => document.getElementById(id);
const statusEl = $('status'), progressEl = $('progress'), logEl = $('log'), canvas = $('screen');

// folders of the disc the game does not read
const SKIP = new Set(['directx', 'drivers', 'edocs', 'ad', 'recycled', '.castanet']);

// the game's stderr: the last 400 lines, shown once per frame (a trace prints thousands a second)
const logLines = [];
let logShown = true, logCount = 0;
function log(line) {
  try { benchLine(line); } catch {}       // ?bench (below; not yet set up while the page loads)
  logLines.push(line);
  logCount++;
  if (logLines.length > 800) logLines.splice(0, logLines.length - 400);
  if (logShown) {
    logShown = false;
    requestAnimationFrame(() => {
      logShown = true;
      logEl.textContent = logLines.slice(-400).join('\n');
      logEl.scrollTop = logEl.scrollHeight;
    });
  }
}
function status(text) { statusEl.textContent = text; }

// ---- game files ---------------------------------------------------------------------
// entries: [{path: 'FEData/Art/x.fsh', size, read: (from, to) => Promise<ArrayBuffer>}]: the
// whole file, or the bytes [from, to) of it
function keep(path) {
  const parts = path.split('/');
  return !parts.some((p) => p.startsWith('.')) && !SKIP.has(parts[0].toLowerCase());
}

// <input webkitdirectory>: the folder the user picked may be the disc itself or contain it;
// the game root is where gimme.dll lies (the shallowest one)
function entriesFromFileList(files) {
  let root = null;
  for (const f of files) {
    const p = f.webkitRelativePath;
    if (p.toLowerCase().endsWith('/gimme.dll') || p.toLowerCase() === 'gimme.dll') {
      const dir = p.slice(0, p.length - 'gimme.dll'.length);
      if (root === null || dir.length < root.length) root = dir;
    }
  }
  if (root === null) throw new Error('The selected folder has no gimme.dll. Select the game disc folder.');
  const out = [];
  for (const f of files) {
    const p = f.webkitRelativePath;
    if (!p.startsWith(root)) continue;
    const rel = p.slice(root.length);
    if (keep(rel)) out.push({ path: rel, size: f.size, read: (from, to) => (to === undefined ? f : f.slice(from, to)).arrayBuffer() });
  }
  return out;
}

// local testing: serve.py lists the game folder it serves under /disc/
async function entriesFromServer() {
  const r = await fetch('disc/manifest.json');
  if (!r.ok) throw new Error('The server does not provide game files (serve.py --disc)');
  const list = await r.json();
  return list.filter((e) => keep(e.path)).map((e) => ({
    path: e.path, size: e.size,
    read: async (from, to) => {
      const url = 'disc/' + e.path.split('/').map(encodeURIComponent).join('/');
      const range = to === undefined ? {} : { headers: { Range: `bytes=${from}-${to - 1}` } };
      for (let attempt = 1; ; attempt++) {
        try {
          const rr = await fetch(url, range);
          if (!rr.ok) throw new Error(`${e.path}: HTTP ${rr.status}`);
          const buf = await rr.arrayBuffer();
          return to !== undefined && rr.status === 200 ? buf.slice(from, to) : buf;
        } catch (err) {
          if (attempt >= 3) throw err;
        }
      }
    },
  }));
}

// The game starts with only the folder tree: it asks for each file when it first looks for it
// (nfs5FileWait, called from frontend_file_wait on the game's side) and waits until the page has
// it; meanwhile every other file streams in behind, the ones the last start asked for first
// (their order is kept in localStorage: names only). A big file (music archives, movies, over
// PARTIAL_MIN) opens at once as a file of its full size, and its 1 MiB pieces come when the
// game reads them (nfs5FileRange from frontend_file_range) or in the background.
const BOOT_KEY = 'nfs5-boot-order';
const traceFiles = new URLSearchParams(location.search).has('files');   // ?files: log what the game waits for
const PARTIAL_MIN = 4 << 20, PIECE = 1 << 20;                          // PARTIAL_MIN as in frontend_web.c
function lazyFiles(FS, entries) {
  const total = entries.reduce((n, e) => n + e.size, 0), byPath = new Map();
  for (const e of entries) {
    byPath.set(e.path.toLowerCase(), e);
    FS.mkdirTree('/game/' + e.path.split('/').slice(0, -1).join('/'));
  }
  let loaded = 0, asked = 0, urgent = 0;   // urgent: loads the game waits for right now
  const t0 = performance.now(), wanted = [];
  progressEl.hidden = false;
  progressEl.max = total || 1;
  const since = () => ((performance.now() - t0) / 1000).toFixed(1);
  function got(n) {
    loaded += n;
    progressEl.value = loaded;
    status(`Game running; downloading files: ${(loaded / 1048576).toFixed(0)} of ${(total / 1048576).toFixed(0)} MB`);
  }
  // a load the game waits for: the background holds back new loads until it is in
  function urgently(p) { urgent++; p.finally(() => urgent--); return p; }
  const partial = (e) => e.size > PARTIAL_MIN;
  // a big file: in the file system at once, full size, its pieces filled in place (MEMFS keeps
  // the array it was given)
  function open(e) {
    if (!e.data) {
      e.data = new Uint8Array(e.size);
      e.pieces = new Array(Math.ceil(e.size / PIECE));
      FS.writeFile('/game/' + e.path, e.data, { canOwn: true });
    }
  }
  function piece(e, k) {
    open(e);
    if (!e.pieces[k]) {
      const from = k * PIECE, to = Math.min(e.size, from + PIECE);
      e.pieces[k] = e.read(from, to).then((buf) => { e.data.set(new Uint8Array(buf), from); got(to - from); });
    }
    return e.pieces[k];
  }
  function load(e) {
    if (partial(e)) {
      open(e);
      return Promise.all(Array.from(e.pieces, (_, k) => piece(e, k)));
    }
    if (!e.promise) {
      e.promise = e.read().then((buf) => {
        FS.writeFile('/game/' + e.path, new Uint8Array(buf), { canOwn: true });
        got(e.size);
      });
    }
    return e.promise;
  }
  // a listing (FindFirstFile) needs names and sizes, not contents: a file not loaded yet gets a
  // zero-filled stand-in of its size, replaced when the game opens it (that goes through wait)
  function standIn(e) {
    if (partial(e)) open(e);
    else if (!e.promise && !e.standIn) {
      e.standIn = true;
      FS.writeFile('/game/' + e.path, new Uint8Array(e.size), { canOwn: true });
    }
  }
  // rel: the host's path in the game folder, any case, '/FEData/Art/x.fsh'; '*' and '?' in the
  // last part (FindFirstFile) list every file that matches
  function wait(rel) {
    const key = rel.replace(/^\/+/, '').toLowerCase(), slash = key.lastIndexOf('/');
    const name = key.slice(slash + 1);
    let list;
    if (/[*?]/.test(name)) {
      const dir = key.slice(0, slash + 1);
      const re = new RegExp('^' + name.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      for (const e of entries) {
        const p = e.path.toLowerCase();
        if (p.startsWith(dir) && !p.slice(dir.length).includes('/') && re.test(p.slice(dir.length))) standIn(e);
      }
      return Promise.resolve();
    } else {
      const e = byPath.get(key);
      list = e ? [e] : [];
    }
    const out = [];
    for (const e of list) {
      if (partial(e)) { if (!e.data && traceFiles) log(`page: ${since()} s open ${e.path} (pieces)`); open(e); continue; }
      if (!e.promise) {
        if (traceFiles) log(`page: ${since()} s wait ${e.path} ${(e.size / 1024).toFixed(0)} KiB`);
        asked += e.size;
        wanted.push(e.path);
        out.push(urgently(load(e)));
      } else out.push(e.promise);
    }
    return Promise.all(out);
  }
  // path: the host's path of an open big file, '/game/...'; bytes [offset, offset + len)
  function range(path, offset, len) {
    const e = byPath.get(path.replace(/^\/game\//, '').toLowerCase());
    if (!e || !e.data || !len) return Promise.resolve();
    const out = [];
    for (let k = Math.floor(offset / PIECE); k * PIECE < Math.min(e.size, offset + len); k++) {
      if (!e.pieces[k]) { asked += Math.min(PIECE, e.size - k * PIECE); out.push(urgently(piece(e, k))); }
      else out.push(e.pieces[k]);
    }
    return Promise.all(out);
  }
  async function background() {
    let order = [];
    try { order = JSON.parse(localStorage.getItem(BOOT_KEY) || '[]'); } catch {}
    const first = order.map((p) => byPath.get(p.toLowerCase())).filter(Boolean);
    // small files first (the boot order before the rest), then the pieces of the big ones
    const queue = [...new Set([...first, ...entries.filter((e) => !partial(e)), ...entries])];
    const jobs = [];
    for (const e of queue) {
      if (partial(e)) for (let k = 0; k < Math.ceil(e.size / PIECE); k++) jobs.push(() => piece(e, k));
      else jobs.push(() => load(e));
    }
    let next = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < jobs.length) {
        // on a slow link what the game waits for goes first: no new background loads meanwhile
        while (urgent > 0) await new Promise((r) => setTimeout(r, 15));
        await jobs[next++]();
      }
    }));
    mod._web_files_complete();
    progressEl.hidden = true;
    status('Game running; all files downloaded');
    log(`page: ${entries.length} files, ${(total / 1048576).toFixed(1)} MiB in ${since()} s` +
        ` (${(asked / 1048576).toFixed(1)} MiB asked for by the game before they came)`);
    try { localStorage.setItem(BOOT_KEY, JSON.stringify(wanted.slice(0, 2000))); } catch {}
  }
  return { wait, range, background };
}

// ---- the game -----------------------------------------------------------------------
let mod = null, running = false;

// the game's memory (~1.9 GiB of address space) is only given back once the previous page's is
// collected: Safari on a phone refuses it for a while after a restart. Wait and try again.
async function withMemory(make) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await make();
    } catch (e) {
      if (attempt >= 6 || !/memory/i.test(String(e && (e.message || e)))) throw e;
      status(`Waiting for the browser to release memory from the previous session… (${attempt})`);
      log(`page: no memory yet (${e}), attempt ${attempt}`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

function loadScript(src) {
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = ok;
    s.onerror = () => fail(new Error('Missing ' + src + ': build with recon/host/web/build.sh'));
    document.head.appendChild(s);
  });
}

// the module and the saves come up with the page: saves can be exported or imported
// before a game folder is picked
const SAVE = '/save';
// shared memory needs a secure context: https, or localhost / 127.0.0.1 (0.0.0.0 is not one)
if (location.hostname === '0.0.0.0') location.replace(location.href.replace('//0.0.0.0', '//127.0.0.1'));
const ready = (async () => {
  if (!isSecureContext)
    throw new Error('Shared memory requires HTTPS or localhost. On this Mac, use ' +
                    'http://127.0.0.1:8793/; on another device, use HTTPS via tailscale serve (docs/WEB.md)');
  if (!crossOriginIsolated) throw new Error('COOP/COEP headers are required (serve this page with serve.py)');
  await loadScript('build/nfs5.js');
  mod = await withMemory(() => NFS5({
    locateFile: (p) => 'build/' + p,
    print: (s) => log(s),
    printErr: (s) => log(s),
    // Exit in the game's menu (ExitProcess) ends the runtime; a fault in it aborts
    onExit: (code) => gameOver(`Game ended${code ? ` (code ${code})` : ''}.`),
    onAbort: (what) => gameOver(`The game stopped with an error: ${what}`),
  }));
  mod.FS.mkdir(SAVE);
  mod.FS.mount(mod.IDBFS, {}, SAVE);
  await syncSaves(true);
  let n = saveFiles().length;
  // first start in this browser: a fresh profile "player" made by the game itself
  // (make-default-saves.sh), so that there is a player to pick at once
  if (!n) {
    const r = await fetch('build/default-saves.zip').catch(() => null);
    if (r && r.ok) {
      await importSaves(new File([await r.blob()], 'default-saves.zip'));
      n = saveFiles().length;
      log('page: first start: the default profile "player" is in place');
    }
  }
  log(`page: saves in this browser: ${n} file(s)`);
  $('export').disabled = false;
  $('import').removeAttribute('disabled');
})();
ready.catch((e) => { status('Error: ' + e.message); log('page: ' + (e.stack || e)); });

async function start(getEntries) {
  $('pick').disabled = $('server').disabled = true;
  try {
    status('Loading game code…');
    await ready;
    // ?env=NFS5_FPS=1&env=NFS5_KEYS=...: the host's environment variables (as on the Mac)
    const env = new URLSearchParams(location.search).getAll('env').filter((kv) => kv.includes('='));
    if (BENCH) env.push(...BENCH_ENV);
    if (graphicsV2) {
      try {
        // ?msaa=1, ?res=1 (the game's own resolution, or 2, 3...), ?filter=glide (no mipmaps): the
        // original's look on the GPU (web/compare.sh); the default is the screen's pixels, 4x MSAA, trilinear
        const q = new URLSearchParams(location.search), opt = {};
        if (q.has('msaa')) opt.msaa = +q.get('msaa');
        if (q.has('res')) opt.res = +q.get('res');
        if (q.has('filter')) opt.filter = q.get('filter');
        document.body.classList.add('gpu');
        try { localStorage.setItem(GPU_TRYING, String(Date.now())); } catch {}
        gpu = await NFS5GPU.create(canvas, log, opt);
        gpu.attach(mod);
        gpu.onfail = () => status('The enhanced graphics stopped: the GPU was lost. Reload the page; you can choose the original graphics.');
        env.push('NFS5_RENDERER=webgpu');
        log('page: graphics: enhanced v2 (WebGPU)');
        // the AI texture pack (?texpack=0: without; the site names where it lies): images come as
        // the game draws them, so a missing pack only means the game's own textures
        if (q.get('texpack') !== '0') {
          const phone = matchMedia('(pointer: coarse)').matches;
          gpu.loadPack(window.nfspuTexpackBase || 'texpack/', (phone ? 256 : 768) * 1048576)
            .catch((e) => log('page: webgpu: no texture pack: ' + e.message));
        }
      } catch (e) {
        gpu = null;
        graphicsV2 = false;
        document.body.classList.remove('gpu');
        try { localStorage.removeItem(GPU_TRYING); } catch {}
        if (gpuParam === null) rememberGraphics(false);
        showGraphics();
        log('page: graphics v2 unavailable, the original renderer draws: ' + e.message);
        // the canvas already has a WebGPU context and cannot give the original its 2D one: one reload,
        // with ?gpu=0 so that it cannot loop
        if (canvas.dataset.webgpu) {
          const u = new URL(location.href);
          u.searchParams.set('gpu', '0');
          location.replace(u);
          return;
        }
        graphicsNote('The enhanced graphics are unavailable in this browser or on this device: the original graphics are on.');
      }
    }
    const entries = await getEntries();
    const files = lazyFiles(mod.FS, entries);
    // frontend_file_wait: the game's thread waits until the promise settles
    const answer = (what, p, ctxp) => p.then(() => mod._web_file_ready(ctxp), (e) => {
      log(`page: ${what}: ${e.message}`);
      mod._web_file_ready(ctxp);
    });
    mod.nfs5FileWait = (rel, ctxp) => answer(rel, files.wait(rel), ctxp);
    mod.nfs5FileRange = (path, offset, len, ctxp) => answer(path, files.range(path, offset, len), ctxp);
    status('Game running');
    startSound();
    mod.callMain(['/game', 'NFS5_SAVE=' + SAVE, 'NFS5_LAZY=1', ...env]);
    files.background().catch((e) => { status('Error: ' + e.message); log('page: ' + (e.stack || e)); });
    running = true;
    for (const id of ['ap', 'ap-fast', 'ap-tour']) $(id).disabled = false;
    requestAnimationFrame(draw);
    canvas.focus();
  } catch (e) {
    status('Error: ' + e.message);
    log('page: ' + (e.stack || e));
  }
}

// ---- ?bench: the fps benchmark of web/bench.sh in any browser (Safari, a phone): Quick Race on
// Côte d'Azur with the autopilot from 40 s, the frame rate averaged over 55-115 s after the start
// and shown in the status line. The click script needs a player in the saves (any profile).
const BENCH = new URLSearchParams(location.search).has('bench');
const BENCH_ENV = ['NFS5_FPS=1', 'NFS5_AUTOPILOT=40',
  'NFS5_KEYS=3s:ESCAPE,7s:ESCAPE,14s:CLICK=320/400,18s:CLICK=232/55,21s:CLICK=320/262,25s:CLICK=355/467'];
let benchT0 = 0;
const benchFps = [];
function benchLine(line) {
  if (!BENCH || !line.startsWith('fps ')) return;
  if (!benchT0) benchT0 = performance.now();
  const t = (performance.now() - benchT0) / 1000 + 5;      // the first fps line comes 5 s in
  if (t >= 55 && t <= 116) benchFps.push(parseFloat(line.slice(4)));
  if (t > 116 && benchFps.length && !benchFps.done) {
    benchFps.done = true;
    const mean = benchFps.reduce((a, b) => a + b, 0) / benchFps.length;
    const scene = raceText || 'the race did not load';
    const text = `Benchmark: ${mean.toFixed(1)} fps (${benchFps.length} samples, ${scene}; ${navigator.userAgent.match(/(Version\/[\d.]+ (Mobile\/\S+ )?Safari|Chrome\/[\d.]+|Firefox\/[\d.]+)/)?.[0] || 'browser'})`;
    status(text);
    log('page: ' + text);
  }
}

// ---- the game has ended: saves written back, a button starts it again (a new page: the
// runtime does not run main twice)
function gameOver(text) {
  if (!running) return;
  running = false;
  log('page: ' + text);
  status(text);
  // the sound worklet holds the game's memory: close it so that the memory can go
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; audioGain = null; }
  $('over-text').textContent = text;
  $('over').hidden = false;
  $('fps').textContent = '';
  for (const id of ['ap', 'ap-fast', 'ap-tour']) $(id).disabled = true;
  showSaved();
  syncSaves(false).catch(() => {}).finally(() => uploadLogs().catch(() => {}));
}
// a restart is a new page; nothing of the old one should keep its memory alive
$('restart').addEventListener('click', () => {
  if (audioCtx) audioCtx.close().catch(() => {});
  mod = null;
  location.reload();
});
// leaving the page while the game runs asks first (a stray reload would end the race)
addEventListener('beforeunload', (e) => { if (running) e.preventDefault(); });

// ---- sound: an AudioWorklet plays the host's mix from the shared memory (audio-worklet.js).
// Browsers start an AudioContext only after a click or key: a start without one (?autostart)
// gets going on the first click or key on the page; until then the game runs silently.
let audioCtx = null, audioGain = null, audioStats = null;
async function startSound() {
  try {
    audioCtx = new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
    await audioCtx.audioWorklet.addModule('audio-worklet.js');
    const node = new AudioWorkletNode(audioCtx, 'nfs5-audio', {
      numberOfInputs: 0, outputChannelCount: [2],
      processorOptions: { memory: mod.HEAPU8.buffer, info: mod._web_audio_info() },
    });
    node.port.onmessage = (e) => { audioStats = e.data; };
    audioGain = new GainNode(audioCtx, { gain: soundOn ? 1 : 0 });
    node.connect(audioGain).connect(audioCtx.destination);
    log(`page: sound ${audioCtx.sampleRate} Hz (${audioCtx.state})`);
  } catch (e) {
    log('page: no sound: ' + e.message);
  }
}
for (const t of ['pointerdown', 'keydown']) {
  addEventListener(t, () => { if (audioCtx && audioCtx.state !== 'running') audioCtx.resume(); }, true);
}
// ---- graphics: original (software Voodoo) or enhanced v2 (WebGPU, web/gpu.js) -----------
// The choice is remembered in this browser (this site only) and applies when the game starts:
// switching while it runs restarts the page; the saves are the same for both. ?gpu=1 / ?gpu=0
// overrides the remembered choice for one load.
const GPU_KEY = 'nfs5-graphics', GPU_TRYING = 'nfs5-graphics-trying';
let graphicsV2 = false, gpu = null;
const gpuParam = new URLSearchParams(location.search).get('gpu');
try { graphicsV2 = localStorage.getItem(GPU_KEY) === 'v2'; } catch {}
if (gpuParam !== null) graphicsV2 = gpuParam !== '0';
function graphicsNote(text) { if ($('graphics-note')) $('graphics-note').textContent = text; }
function rememberGraphics(v2) { try { localStorage.setItem(GPU_KEY, v2 ? 'v2' : 'original'); } catch {} }
// a v2 start that never showed a picture (the tab crashed or hung on the GPU): this load is the original
try {
  if (graphicsV2 && gpuParam === null && localStorage.getItem(GPU_TRYING)) {
    graphicsV2 = false;
    rememberGraphics(false);
    graphicsNote('The enhanced graphics showed no picture last time: the original graphics are on.');
  }
  localStorage.removeItem(GPU_TRYING);
} catch {}
function showGraphics() {
  const b = $('graphics');
  if (!b) return;
  $('graphics').textContent = graphicsV2 ? 'Graphics: enhanced v2' : 'Graphics: original';   // $(...): the site translates it
  if (!navigator.gpu && !graphicsV2) { b.disabled = true; b.title = 'WebGPU is unavailable in this browser: original graphics only'; }
}
// a restart for the other graphics: what the game has written goes to IndexedDB first, the sound
// and the GPU let go of the game's memory, then the page loads again
function restartForGraphics() {
  running = false;
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  if (gpu) { try { gpu.device.destroy(); } catch {} }
  const u = new URL(location.href);
  u.searchParams.delete('gpu');
  syncSaves(false).catch(() => {}).finally(() => location.replace(u));
}
if ($('graphics')) $('graphics').addEventListener('click', () => {
  if (!running) {                     // not started yet, or ended: the choice applies at the next start
    graphicsV2 = !graphicsV2;
    rememberGraphics(graphicsV2);
    showGraphics();
    graphicsNote('');
    return;
  }
  $('switch-text').textContent = graphicsV2 ? 'Switch to the original graphics? The game will restart.' : 'Switch to the enhanced v2 graphics (WebGPU)? The game will restart.';
  $('switch').hidden = false;
  $('switch-go').focus();
});
if ($('switch')) {
  $('switch-cancel').addEventListener('click', () => { $('switch').hidden = true; canvas.focus(); });
  $('switch-export').addEventListener('click', () => exportSaves().catch((e) => status('Error: ' + e.message)));
  $('switch-go').addEventListener('click', () => {
    graphicsV2 = !graphicsV2;
    rememberGraphics(graphicsV2);
    restartForGraphics();
  });
}
showGraphics();
// the picture on the whole screen (the race widens with it in the v2 graphics); a page that brings
// its own full-screen button (the site's toolbar) hides this one
if ($('full')) {
  if (document.querySelector('.view-toolbar')) $('full').hidden = true;
  $('full').addEventListener('click', () => {
    const el = document.querySelector('.stage');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => status('Full screen is unavailable in this browser.'));
    canvas.focus();
  });
}

let soundOn = true;
try { soundOn = localStorage.getItem('nfs5-sound') !== 'off'; } catch {}
function showSound() { $('sound').textContent = soundOn ? 'Sound: on' : 'Sound: off'; }
$('sound').addEventListener('click', () => {
  soundOn = !soundOn;
  try { localStorage.setItem('nfs5-sound', soundOn ? 'on' : 'off'); } catch {}
  if (audioGain) audioGain.gain.value = soundOn ? 1 : 0;
  showSound();
});
showSound();

// ---- saves: /save is the game's save folder (SaveData, registry.txt, ...), the same layout
// as ~/Library/Application Support/NFS Porsche of the Mac build. IndexedDB keeps it; the page
// writes it back every few seconds while the game runs and when the tab is hidden or closed.
let syncing = null;
// IDBFS keeps its database connection for good (IDBFS.dbs); when the browser closes it (Safari did
// once: "The database connection is closing"), every later save would fail until a reload, so the
// connection is dropped and the save tried once more on a new one
function syncSaves(populate) {
  if (syncing) return syncing;
  const once = () => new Promise((ok, fail) => mod.FS.syncfs(populate, (err) => (err ? fail(err) : ok())));
  syncing = once().catch((err) => {
    if (err?.name !== 'InvalidStateError') throw err;
    log('page: saves: the browser closed the database connection; opening it again');
    for (const name of Object.keys(mod.IDBFS.dbs)) delete mod.IDBFS.dbs[name];
    return once();
  }).finally(() => { syncing = null; });
  return syncing;
}
// when the game last wrote a player profile (SaveData/*.sav): it does so when the next race starts
// and on Exit -> ok, not right after a race (a reload in between loses that race's progress)
let profileWritten = 0;
function showSaved() {
  let t = 0;
  try { for (const n of mod.FS.readdir(SAVE + '/SaveData')) if (/\.sav$/i.test(n) && !/^XXDef/i.test(n)) t = Math.max(t, mod.FS.stat(`${SAVE}/SaveData/${n}`).mtime.getTime()); } catch {}
  if (t && t !== profileWritten) {
    if (profileWritten) log(`page: the game wrote its player profile at ${new Date(t).toLocaleTimeString("en-US")}`);
    profileWritten = t;
    $('saved').textContent = `Profile saved by the game: ${new Date(t).toLocaleTimeString("en-US")} (stored in this browser)`;
  }
}
setInterval(() => {
  if (!running) return;
  showSaved();
  syncSaves(false).catch((e) => log('page: saving: ' + e));
  uploadLogs().catch((e) => log('page: race logs: ' + e.message));
}, 3000);

// ---- race logs: the autopilot writes them to /save/race-logs/web; serve.py takes them into a
// folder on the computer it runs on (race-logs/web next to the Mac builds' logs). What was added
// since the last upload goes out every few seconds; a file that got shorter starts over.
const LOG_DIR = SAVE + '/race-logs/web';
let logsServer = null;
const logsSent = new Map();
async function uploadLogs() {
  if (logsServer === null) {
    logsServer = await fetch('race-logs/', { method: 'HEAD' }).then((r) => r.ok, () => false);
    if (logsServer) log('page: race logs go to the computer the server runs on (serve.py --race-logs)');
  }
  if (!logsServer) return;
  let names;
  try { names = mod.FS.readdir(LOG_DIR).filter((n) => n !== '.' && n !== '..'); } catch { return; }
  for (const name of names) {
    const path = LOG_DIR + '/' + name, size = mod.FS.stat(path).size;
    let sent = logsSent.get(name) || 0;
    if (size === sent) continue;
    if (size < sent) sent = 0;
    // whole lines only: race_log.py reads the file on the computer while the race goes on
    let part = mod.FS.readFile(path).subarray(sent, size);
    const nl = part.lastIndexOf(10);
    if (nl < 0) continue;
    part = part.subarray(0, nl + 1);
    const r = await fetch(`race-logs/${encodeURIComponent(name)}?offset=${sent}`, {
      method: 'POST', body: part, headers: { 'X-NFS5': '1', 'Content-Type': 'application/octet-stream' },
    });
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    logsSent.set(name, sent + part.length);
    $('logs').textContent = `Race logs → server computer: ${logsSent.size} file(s)`;
  }
}
addEventListener('visibilitychange', () => { if (running && document.hidden) syncSaves(false).catch(() => {}); });
addEventListener('pagehide', () => { if (running) syncSaves(false).catch(() => {}); });

function saveFiles(dir = SAVE, out = []) {
  for (const name of mod.FS.readdir(dir)) {
    if (name === '.' || name === '..') continue;
    const path = dir + '/' + name, st = mod.FS.stat(path);
    if (mod.FS.isDir(st.mode)) saveFiles(path, out);
    else out.push({ name: path.slice(SAVE.length + 1), data: mod.FS.readFile(path), mtime: st.mtime });
  }
  return out;
}

async function exportSaves() {
  await syncSaves(false);
  const files = saveFiles();
  if (!files.length) { status('No saved games yet'); return; }
  const blob = zipFiles(files);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nfs-porsche-saves-${new Date().toISOString().slice(0, 10)}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  status(`Saves downloaded: ${files.length} file(s)`);
}

// a zip of the save folder (from this page or of the Mac's NFS Porsche folder, with or without
// that folder as the top level); replaces what the browser had
async function importSaves(file) {
  const entries = await unzip(new Uint8Array(await file.arrayBuffer()));
  const top = entries.length && entries.every((e) => e.name.includes('/')) &&
    new Set(entries.map((e) => e.name.split('/')[0])).size === 1 ? entries[0].name.split('/')[0] + '/' : '';
  if (!entries.some((e) => /(^|\/)(savedata\/|registry\.txt$)/i.test(e.name.slice(top.length))))
    throw new Error('The archive contains no SaveData or registry.txt; it is not a saved game archive');
  for (const f of saveFiles()) mod.FS.unlink(SAVE + '/' + f.name);
  for (const e of entries) {
    const rel = e.name.slice(top.length);
    if (!rel || rel.endsWith('/') || rel.split('/').includes('..')) continue;
    const path = SAVE + '/' + rel;
    mod.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    mod.FS.writeFile(path, e.data);
  }
  await syncSaves(false);
  status(running ? 'Saves imported. The game reads them at startup: reload this page.'
    : `Saves imported: ${entries.length} file(s)`);
}

// ---- zip: stored entries out; stored and deflated entries in ----------------------------
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(d) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function dosTime(d) {
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}
function zipFiles(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), t = dosTime(new Date(f.mtime));
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true);
    h.setUint16(10, t.time, true); h.setUint16(12, t.date, true); h.setUint32(14, crc, true);
    h.setUint32(18, f.data.length, true); h.setUint32(22, f.data.length, true); h.setUint16(26, name.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x800, true);
    c.setUint16(12, t.time, true); c.setUint16(14, t.date, true); c.setUint32(16, crc, true);
    c.setUint32(20, f.data.length, true); c.setUint32(24, f.data.length, true); c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    parts.push(h, name, f.data);
    central.push(c, name);
    offset += 30 + name.length + f.data.length;
  }
  const size = central.reduce((s, p) => s + p.byteLength, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, e], { type: 'application/zip' });
}
async function unzip(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), dec = new TextDecoder();
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a ZIP archive');
  const out = [];
  for (let n = v.getUint16(end + 10, true), p = v.getUint32(end + 16, true); n > 0; n--) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt ZIP archive');
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
    const at = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    let data = b.slice(at, at + csize);
    if (method === 8) {
      data = new Uint8Array(await new Response(new Blob([data]).stream()
        .pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    } else if (method !== 0) throw new Error(`${name}: Unsupported compression method ${method}`);
    if (!name.endsWith('/') && !/(^|\/)(__MACOSX\/|\.DS_Store$)/.test(name)) out.push({ name, data });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

// ---- frames: web_frame in frontend_web.c {seq, w, h, front, px[2], fps_x10} ------------
// Original graphics: the software Voodoo's RGBA frame copied into a 2D canvas. Enhanced v2
// (web/gpu.js): the GPU draws the game's Glide packets into a WebGPU canvas. A canvas has one
// kind of context, so the 2D one is made only for the original graphics.
let gpuShown = false, ctx = null, image = null, lastSeq = -1, frameInfo = 0, gameW = 640, gameH = 480, lastFps = -1, gpuStatsAt = 0, softShownAt = 0;
const softShown = [];
function draw() {
  requestAnimationFrame(draw);
  if (!frameInfo) frameInfo = mod._web_frame_info();
  const u32 = mod.HEAPU32, i = frameInfo >>> 2;
  if (gpu) {
    gpu.pump();
    if (!gpuShown && gpu.lastPresent) { gpuShown = true; try { localStorage.removeItem(GPU_TRYING); } catch {} }
    gameW = gpu.gw || gameW;
    gameH = gpu.gh || gameH;
    const now = performance.now();
    if (now - gpuStatsAt > 5000) {
      if (gpuStatsAt) log('page: webgpu 5 s: ' + JSON.stringify(gpu.summary()));
      else gpu.summary();
      gpuStatsAt = now;
    }
    if (u32[i + 6] === lastFps) return;
    lastFps = u32[i + 6];
  } else {
    const seq = Atomics.load(u32, i);
    if (seq === lastSeq || (seq & 1)) return;
    const w = u32[i + 1], h = u32[i + 2], front = u32[i + 3], px = u32[i + 4 + front];
    if (!w || !h || !px) return;
    if (!ctx) ctx = canvas.getContext('2d', { alpha: false });
    if (!image || image.width !== w || image.height !== h) {
      canvas.width = gameW = w;
      canvas.height = gameH = h;
      image = ctx.createImageData(w, h);
    }
    image.data.set(mod.HEAPU8.subarray(px, px + w * h * 4));
    ctx.putImageData(image, 0, 0);
    lastSeq = seq;
    // intervals between shown frames, logged every 5 s as for the WebGPU graphics (comparisons)
    const now = performance.now();
    if (softShownAt) softShown.push(now - softShownAt);
    softShownAt = now;
    if (now - gpuStatsAt > 5000) {
      if (gpuStatsAt && softShown.length) {
        const iv = softShown.sort((a, b) => a - b), pct = (q) => +iv[Math.min(iv.length - 1, Math.floor(q * iv.length))].toFixed(1);
        log('page: shown 5 s: ' + JSON.stringify({ frames: iv.length, shownMs: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), max: +iv[iv.length - 1].toFixed(1) } }));
      }
      softShown.length = 0;
      gpuStatsAt = now;
    }
  }
  // the title as the Mac app has it: race, frame rate, autopilot, speed-up, tour
  const fps = u32[i + 6] / 10;
  const fast = $('ap-fast').classList.contains('on') ? ' ' + $('ap-fast').textContent.replace('Fast mode: ', '') : '';
  const fpsText = fps && running ? `${fps.toFixed(0)} fps${fast}` : '';
  if ($('fps').textContent !== fpsText) $('fps').textContent = fpsText;
  const parts = ['NFS Porsche Web'];
  if (raceText) parts.push(raceText);
  if (fps) parts.push(`${fps.toFixed(0)} fps`);
  for (const [id, label] of [['ap', 'autopilot'], ['ap-tour', null]]) {
    if ($(id).classList.contains('on')) parts.push(label || $('ap-tour').textContent.replace('All tracks: ', ''));
  }
  if ($('ap-fast').classList.contains('on')) parts.push($('ap-fast').textContent.replace('Fast mode: ', ''));
  document.title = parts.join(' — ');
}

// ---- input: KeyboardEvent.code -> DirectInput scan code ---------------------------------
const DIK = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07,
  Digit7: 0x08, Digit8: 0x09, Digit9: 0x0A, Digit0: 0x0B, Minus: 0x0C, Equal: 0x0D, Backspace: 0x0E,
  Tab: 0x0F, KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16,
  KeyI: 0x17, KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1A, BracketRight: 0x1B, Enter: 0x1C,
  ControlLeft: 0x1D, KeyA: 0x1E, KeyS: 0x1F, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23,
  KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2A,
  Backslash: 0x2B, KeyZ: 0x2C, KeyX: 0x2D, KeyC: 0x2E, KeyV: 0x2F, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32,
  Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36, NumpadMultiply: 0x37, AltLeft: 0x38,
  Space: 0x39, CapsLock: 0x3A, F1: 0x3B, F2: 0x3C, F3: 0x3D, F4: 0x3E, F5: 0x3F, F6: 0x40, F7: 0x41,
  F8: 0x42, F9: 0x43, F10: 0x44, Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4A,
  Numpad4: 0x4B, Numpad5: 0x4C, Numpad6: 0x4D, NumpadAdd: 0x4E, Numpad1: 0x4F, Numpad2: 0x50,
  Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, F11: 0x57, F12: 0x58, NumpadEnter: 0x9C,
  ControlRight: 0x9D, NumpadDivide: 0xB5, AltRight: 0xB8, Home: 0xC7, ArrowUp: 0xC8, PageUp: 0xC9,
  ArrowLeft: 0xCB, ArrowRight: 0xCD, End: 0xCF, ArrowDown: 0xD0, PageDown: 0xD1, Insert: 0xD2, Delete: 0xD3,
};
const EV_KEY = 1, EV_MOUSE = 2, EV_CMD = 3;
const CMD_AUTOPILOT = 1, CMD_FAST = 2, CMD_TOUR = 3, CMD_RELEASE_KEYS = 4;
// Alt+T / Alt+F / Alt+G: the Mac app's ⌘T / ⌘F / ⌘G (the browser keeps ⌘ for itself)
const AP_KEYS = { KeyT: CMD_AUTOPILOT, KeyF: CMD_FAST, KeyG: CMD_TOUR };
function key(e, down) {
  if (e.altKey && AP_KEYS[e.code]) {
    e.preventDefault();
    if (down && !e.repeat) command(AP_KEYS[e.code]);
    return;
  }
  const dik = DIK[e.code];
  if (!mod || !dik || e.metaKey) return;
  e.preventDefault();
  if (!e.repeat) mod._web_push_event(EV_KEY, dik, down ? 1 : 0, 0, 0, 0);
}
canvas.addEventListener('keydown', (e) => key(e, true));
canvas.addEventListener('keyup', (e) => key(e, false));

// pointer events: the mouse, and a finger on a touch screen (a tap is a left click there)
let mx = 320, my = 240, buttons = 0;
function pointer(e) {
  if (!mod) return;
  let x, y;
  if (gpu) [x, y] = gpu.toGame(e.clientX, e.clientY);   // the picture is letterboxed (and wide in a race)
  else {
    const r = canvas.getBoundingClientRect();
    x = Math.max(0, Math.min(gameW - 1, Math.floor((e.clientX - r.left) * gameW / r.width)));
    y = Math.max(0, Math.min(gameH - 1, Math.floor((e.clientY - r.top) * gameH / r.height)));
  }
  // DirectInput button bits: left 1, right 2, middle 4 (PointerEvent.buttons: right 2, middle 4)
  buttons = e.buttons & 7;
  if (e.type === 'pointerdown') { canvas.focus(); canvas.setPointerCapture(e.pointerId); }
  e.preventDefault();
  mod._web_push_event(EV_MOUSE, x - mx, y - my, x, y, buttons);
  mx = x; my = y;
}
for (const t of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel']) canvas.addEventListener(t, pointer);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// ---- the phone's keyboard: ⌨ focuses a hidden field; what is typed goes to the game as key
// presses (the game reads letters as DirectInput keys; capitals with Shift held), Backspace and
// Enter as such. The field keeps one character ('_'): its deletion is a Backspace.
const typeEl = $('type');
function tap(dik) { mod._web_push_event(EV_KEY, dik, 1, 0, 0, 0); mod._web_push_event(EV_KEY, dik, 0, 0, 0, 0); }
function typeChar(ch) {
  if (!mod || !running) return;
  let code = null;
  if (/[a-z]/i.test(ch)) code = 'Key' + ch.toUpperCase();
  else if (/[0-9]/.test(ch)) code = 'Digit' + ch;
  else code = { ' ': 'Space', '-': 'Minus', '.': 'Period', ',': 'Comma', '\n': 'Enter' }[ch];
  if (!code || !DIK[code]) return;
  const shift = /[A-Z]/.test(ch);
  if (shift) mod._web_push_event(EV_KEY, DIK.ShiftLeft, 1, 0, 0, 0);
  tap(DIK[code]);
  if (shift) mod._web_push_event(EV_KEY, DIK.ShiftLeft, 0, 0, 0, 0);
}
function resetType() { typeEl.value = '_'; typeEl.setSelectionRange(1, 1); }
typeEl.addEventListener('input', (e) => {
  if (e.isComposing) return;
  const v = typeEl.value;
  if (!v.startsWith('_')) tap(DIK.Backspace);           // the '_' was deleted
  for (const ch of v.replace(/^_/, '')) typeChar(ch);
  resetType();
});
typeEl.addEventListener('compositionend', () => typeEl.dispatchEvent(new Event('input')));
typeEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); tap(DIK.Enter); }
  else if (e.key === 'Backspace' && typeEl.value === '_') { e.preventDefault(); tap(DIK.Backspace); }
});
function fitViewport() {
  const h = window.visualViewport ? visualViewport.height : innerHeight;
  document.documentElement.style.setProperty('--vh', h + 'px');
  window.scrollTo(0, 0);
}
if (window.visualViewport) visualViewport.addEventListener('resize', fitViewport);
typeEl.addEventListener('focus', () => { document.body.classList.add('typing'); $('kbd').classList.add('on'); resetType(); fitViewport(); });
typeEl.addEventListener('blur', () => { document.body.classList.remove('typing'); $('kbd').classList.remove('on'); });
// a tap keeps the field's focus (pointerdown would take it); a second tap closes the keyboard
$('kbd').addEventListener('pointerdown', (e) => e.preventDefault());
$('kbd').addEventListener('click', () => { if (document.activeElement === typeEl) typeEl.blur(); else typeEl.focus(); });

// on-screen keys for a touch screen: held while pressed
for (const b of document.querySelectorAll('[data-key]')) {
  const dik = DIK[b.dataset.key];
  // preventDefault on pointerdown: the keys do not take the focus (the phone's keyboard stays open)
  const send = (down) => (e) => { e.preventDefault(); if (mod && running) mod._web_push_event(EV_KEY, dik, down, 0, 0, 0); };
  b.addEventListener('pointerdown', send(1));
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(t, send(0));
}

// ---- autopilot (recon/host/autopilot.c): the commands go to the game's side through the
// event ring; web_status in frontend_web.c {seq, autopilot, fast, tour, scale_x10, race[200]}
function command(cmd) {
  if (mod && running) mod._web_push_event(EV_CMD, cmd, 0, 0, 0, 0);
  setTimeout(showStatus, 300);
}
$('ap').addEventListener('click', () => { command(CMD_AUTOPILOT); canvas.focus(); });
$('ap-fast').addEventListener('click', () => { command(CMD_FAST); canvas.focus(); });
$('ap-tour').addEventListener('click', () => { command(CMD_TOUR); canvas.focus(); });
// the keyboard went elsewhere: its key-up events will not come, the game lets every key go
addEventListener('blur', () => command(CMD_RELEASE_KEYS));

let statusInfo = 0, raceText = '';
function showStatus() {
  if (!mod || !running) return;
  if (!statusInfo) statusInfo = mod._web_status_info();
  const u = mod.HEAPU32, i = statusInfo >>> 2;
  const seq = Atomics.load(u, i);
  if (seq & 1) return;
  const ap = u[i + 1], fast = u[i + 2], tour = u[i + 3], scale = u[i + 4] / 10;
  const bytes = mod.HEAPU8.slice(statusInfo + 20, statusInfo + 220);
  raceText = new TextDecoder().decode(bytes.subarray(0, Math.max(0, bytes.indexOf(0))));
  if (Atomics.load(u, i) !== seq) return;
  $('ap').textContent = 'Autopilot: ' + (ap ? 'driving' : 'off');
  $('ap-fast').textContent = 'Fast mode: ' + (fast ? (scale > 1 ? `×${scale.toFixed(1)}` : 'on') : 'off');
  $('ap-tour').textContent = 'All tracks: ' + ['off', 'quick races', 'knockout'][tour];
  for (const [id, on] of [['ap', ap], ['ap-fast', fast], ['ap-tour', tour]]) $(id).classList.toggle('on', !!on);
  $('race').textContent = raceText;
}
setInterval(showStatus, 500);

// ---- wiring -------------------------------------------------------------------------
$('pick').addEventListener('change', (e) => {
  const files = [...e.target.files];
  if (files.length) start(async () => entriesFromFileList(files));
});
$('server').addEventListener('click', () => start(entriesFromServer));
$('export').addEventListener('click', () => exportSaves().catch((e) => status('Error: ' + e.message)));
$('import-file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) importSaves(f).catch((err) => status('Error: ' + err.message));
});
// the game starts at once from the server's game folder (serve.py --disc); a server without one
// leaves the folder button (?pick shows it anyway)
fetch('disc/manifest.json', { method: 'HEAD' }).then((r) => r.ok, () => false).then((disc) => {
  if (disc) start(entriesFromServer);
  else status('Select the game disc folder (FEData, GameData, gimme.dll, setup).');
  if (!disc || new URLSearchParams(location.search).has('pick')) $('pick-label').hidden = false;
});
