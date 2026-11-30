// "Enhanced v2" graphics of the browser build: the Glide batches the game records are drawn
// with WebGPU here, on the page's main thread, instead of by the software Voodoo in wasm.
// The packets come from recon/host/glide_webgpu.c through a few slots of the shared wasm
// memory; the layout constants below mirror that file (GPU_ABI). The fragment shader is the
// Voodoo pixel pipeline of glide.c / glide_metal.m (combine units, alpha test, fog table);
// blending, the depth test and the clip window are the GPU's fixed function.
'use strict';

const NFS5GPU = (() => {
  const GPU_MAGIC = 0x4E465347, GPU_ABI = 3;
  // control block words
  const C_MAGIC = 0, C_ABI = 1, C_NSLOTS = 2, C_HEAD = 3, C_TAIL = 4, C_DROPS = 5, C_PAGE = 6,
    C_GAME_W = 7, C_GAME_H = 8, C_PACKETS = 9, C_VIEW_W = 10, C_VIEW_H = 11, C_SLOT_PTR = 16, C_SLOT_CAP = 24;
  const PAGE_DRAWING = 1, PAGE_HIDDEN = 2, PAGE_FAILED = 3;
  // packet header words
  const H_MAGIC = 0, H_SERIAL = 1, H_GAME_W = 2, H_GAME_H = 3, H_BYTES = 4, H_NCMD = 5, H_CMD = 6,
    H_NVTX = 7, H_VTX = 8, H_NUB = 9, H_UB = 10, H_NTEX = 11, H_TEX = 12, H_NFORGET = 13, H_FORGET = 14, H_WIDE_K = 15;
  const OP_TRIS = 1, OP_CLEAR = 2, OP_PRESENT = 3, OP_UPLOAD = 4;
  const K_WORDS = 16, VTX_BYTES = 48, UB_BYTES = 512, U_SIZE = 400, TEX_WORDS = 6;
  const KIND_TRI = 0, KIND_TRI_W = 1, KIND_CLEAR = 2;
  const DEPTH_CMP = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'];

  const WGSL = /* wgsl */ `
struct U {
  mode: i32, cc_fn: i32, cc_fac: i32, cc_oth: i32,
  cc_inv: i32, ac_fn: i32, ac_fac: i32, ac_oth: i32,
  ac_inv: i32, tc_rfn: i32, tc_rfac: i32, tc_afn: i32,
  tc_afac: i32, tc_rinv: i32, tc_ainv: i32, at_fn: i32,
  at_ref: f32, fog_mode: i32, chroma_on: i32, has_tex: i32,
  depth_w: i32, depth_bias: f32, zbias: f32, gw: f32,
  gh: f32, p0: f32, p1: f32, p2: f32,
  fog_color: vec4f, chroma: vec4f, fog_table: array<vec4f, 16>,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(linear) col: vec4f,
  @location(2) @interpolate(linear) oow: f32,
  @location(3) @interpolate(linear) fog: f32,
  @location(4) @interpolate(linear) z: f32,
};
// vertices in the game's screen coordinates: a = x y z 1/w, b = u v r g, c = b a fog -
@vertex fn vmain(@location(0) a: vec4f, @location(1) b: vec4f, @location(2) c: vec4f) -> VOut {
  let oow = a.w;
  let w = 1.0 / oow;
  let nx = a.x / u.gw * 2.0 - 1.0;
  let ny = 1.0 - a.y / u.gh * 2.0;
  var nz = clamp((a.z + u.zbias) / 65535.0, 0.0, 1.0);
  if (u.depth_w != 0) { nz = 0.5; }          // the W-buffer's depth comes from the fragment shader
  var o: VOut;
  o.pos = vec4f(nx * w, ny * w, nz * w, w);
  o.uv = b.xy;
  o.col = vec4f(b.z, b.w, c.x, c.y);
  o.oow = oow; o.fog = c.z; o.z = a.z;
  return o;
}
fn comb(fnc: i32, f: f32, l: f32, la: f32, o: f32) -> f32 {
  switch (fnc) {
    case 0: { return 0.0; }
    case 1: { return l; }
    case 2: { return la; }
    case 3: { return f * o; }
    case 4: { return f * o + l; }
    case 5: { return f * o + la; }
    case 6: { return f * (o - l); }
    case 7: { return f * (o - l) + l; }
    case 8: { return f * (o - l) + la; }
    case 9: { return f * -l + l; }
    case 16: { return f * -l + la; }
    default: { return l; }
  }
}
fn fac(fc: i32, l: f32, la: f32, oa: f32, ta: f32) -> f32 {
  var v = 0.0;
  switch (fc & 7) {
    case 1: { v = l / 255.0; }
    case 2: { v = oa / 255.0; }
    case 3: { v = la / 255.0; }
    case 4: { v = ta / 255.0; }
    default: { v = 0.0; }
  }
  if ((fc & 8) != 0) { return 1.0 - v; }
  return v;
}
fn cmpf(fnc: i32, a: f32, b: f32) -> bool {
  switch (fnc) {
    case 0: { return false; }
    case 1: { return a < b; }
    case 2: { return a == b; }
    case 3: { return a <= b; }
    case 4: { return a > b; }
    case 5: { return a != b; }
    case 6: { return a >= b; }
    default: { return true; }
  }
}
fn fogw(i: i32) -> f32 { return exp2(3.0 + f32(i >> 2u)) / f32(8 - (i & 3)); }
fn ftab(i: i32) -> f32 { return u.fog_table[i >> 2u][i & 3]; }
fn fog_from_w(w: f32) -> f32 {
  if (w <= fogw(0)) { return ftab(0); }
  if (w >= fogw(63)) { return ftab(63); }
  var lo = clamp(4 * i32(floor(log2(w))), 0, 62);
  loop { if (lo <= 0 || fogw(lo) <= w) { break; } lo = lo - 1; }
  loop { if (lo >= 62 || fogw(lo + 1) > w) { break; } lo = lo + 1; }
  let a = ftab(lo);
  let b = ftab(lo + 1);
  return a + (b - a) * (w - fogw(lo)) / (fogw(lo + 1) - fogw(lo));
}
// as glide.c: the colour truncated to whole steps against the key
fn chroma_hit(c: vec3f) -> bool { return u.chroma_on != 0 && all(floor(c) == u.chroma.rgb); }
fn pipe(i: VOut) -> vec4f {
  // sampled once, before any branch on the picture (implicit derivatives need uniform flow)
  let tl = textureSample(tex, smp, i.uv) * 255.0;
  let w = select(0.0, 1.0 / i.oow, i.oow != 0.0);
  let it = i.col;
  var r: f32; var g: f32; var b: f32; var al: f32;
  var dead = false;
  if (u.mode == 2) { r = it.r; g = it.g; b = it.b; al = it.a; }
  else if (u.mode == 1) {
    dead = chroma_hit(tl.rgb);
    r = it.r * tl.r / 255.0; g = it.g * tl.g / 255.0; b = it.b * tl.b / 255.0; al = it.a * tl.a / 255.0;
  } else {
    var t = vec4f(0.0);
    if (u.has_tex != 0) {
      t.r = comb(u.tc_rfn, fac(u.tc_rfac, tl.r, tl.a, 0.0, tl.a), tl.r, tl.a, 0.0);
      t.g = comb(u.tc_rfn, fac(u.tc_rfac, tl.g, tl.a, 0.0, tl.a), tl.g, tl.a, 0.0);
      t.b = comb(u.tc_rfn, fac(u.tc_rfac, tl.b, tl.a, 0.0, tl.a), tl.b, tl.a, 0.0);
      t.a = comb(u.tc_afn, fac(u.tc_afac, tl.a, tl.a, 0.0, tl.a), tl.a, tl.a, 0.0);
      if (u.tc_rinv != 0) { t = vec4f(255.0 - t.rgb, t.a); }
      if (u.tc_ainv != 0) { t.a = 255.0 - t.a; }
    }
    let co = select(it, t, u.cc_oth == 1);
    let la = it.a;
    dead = chroma_hit(co.rgb);
    r = comb(u.cc_fn, fac(u.cc_fac, it.r, la, co.a, t.a), it.r, la, co.r);
    g = comb(u.cc_fn, fac(u.cc_fac, it.g, la, co.a, t.a), it.g, la, co.g);
    b = comb(u.cc_fn, fac(u.cc_fac, it.b, la, co.a, t.a), it.b, la, co.b);
    let ao = select(it.a, t.a, u.ac_oth == 1);
    al = comb(u.ac_fn, fac(u.ac_fac, la, la, ao, t.a), la, la, ao);
    if (u.cc_inv != 0) { r = 255.0 - r; g = 255.0 - g; b = 255.0 - b; }
    if (u.ac_inv != 0) { al = 255.0 - al; }
  }
  if (dead) { discard; }
  r = clamp(r, 0.0, 255.0); g = clamp(g, 0.0, 255.0); b = clamp(b, 0.0, 255.0); al = clamp(al, 0.0, 255.0);
  if (u.at_fn != 7 && !cmpf(u.at_fn, al, u.at_ref)) { discard; }
  if (u.fog_mode != 0) {
    var f: f32;
    if (u.fog_mode == 1) { f = fog_from_w(i.fog); }
    else if (u.fog_mode == 3) { f = clamp(i.z / 256.0, 0.0, 255.0); }
    else if (u.fog_mode == 4) { f = it.a; }
    else { f = fog_from_w(w); }
    f = f / 255.0;
    r += (u.fog_color.r - r) * f; g += (u.fog_color.g - g) * f; b += (u.fog_color.b - b) * f;
  }
  return vec4f(r, g, b, al) / 255.0;
}
@fragment fn fmain(i: VOut) -> @location(0) vec4f { return pipe(i); }
// the Voodoo W-buffer: 1/w as 16.32 fixed point in a 4.12 float (glide.c wfloat), unrounded
struct FOutW { @location(0) c: vec4f, @builtin(frag_depth) d: f32, };
@fragment fn fmain_w(i: VOut) -> FOutW {
  var o: FOutW;
  o.c = pipe(i);
  let oow = i.oow;
  var v: f32;
  if (!(oow > 0.0)) { v = 65535.0; }
  else if (oow >= 1.0) { v = 0.0; }
  else {
    let t = oow * 4294967296.0;
    let e = 31.0 - floor(log2(t));
    let m = t / exp2(31.0 - e) - 1.0;
    v = e * 4096.0 + (1.0 - m) * 4096.0;
  }
  o.d = clamp((v + u.depth_bias) / 65535.0, 0.0, 1.0);
  return o;
}
// clears: a quad over the whole target, cut by the scissor (colour, depth in the block)
struct CU { color: vec4f, depth: f32, };
@group(0) @binding(0) var<uniform> cu: CU;
@vertex fn vclear(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
  let p = vec2f(select(-1.0, 1.0, (vid & 1u) != 0u), select(-1.0, 1.0, (vid & 2u) != 0u));
  return vec4f(p, cu.depth, 1.0);
}
@fragment fn fclear() -> @location(0) vec4f { return cu.color; }
`;

  // full-screen quads into a rectangle of the target: present (gamma, flip, letterbox), upload (the
  // pixels the game changed), download (a box filter down to the game's pixels), blit and mipmaps
  const QUAD_WGSL = /* wgsl */ `
struct Q { gamma: vec4f, rect: vec4f, sub: vec4f, flip: f32, taps: f32, p0: f32, p1: f32, };
@group(0) @binding(0) var<uniform> q: Q;
@group(0) @binding(1) var t: texture_2d<f32>;
@group(0) @binding(2) var s: sampler;
@group(0) @binding(3) var sn: sampler;
struct QOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, };
@vertex fn vquad(@builtin(vertex_index) vid: u32) -> QOut {
  let c = vec2f(select(0.0, 1.0, (vid & 1u) != 0u), select(0.0, 1.0, (vid & 2u) != 0u));
  let xy = q.rect.xy + c * q.rect.zw;
  var o: QOut;
  o.pos = vec4f(xy.x * 2.0 - 1.0, 1.0 - xy.y * 2.0, 0.0, 1.0);
  o.uv = vec2f(c.x, select(c.y, 1.0 - c.y, q.flip > 0.5));
  return o;
}
@fragment fn fpresent(i: QOut) -> @location(0) vec4f {
  let c = textureSample(t, s, i.uv).rgb;
  return vec4f(pow(c, 1.0 / q.gamma.rgb), 1.0);
}
@fragment fn fup(i: QOut) -> @location(0) vec4f {
  let c = textureSample(t, s, i.uv);
  let m = textureSample(t, sn, i.uv);
  if (m.a < 0.5) { discard; }
  return vec4f(c.rgb, 1.0);
}
// sub: x offset and width of the source part (widescreen: the middle 4:3), one game pixel in uv
@fragment fn fdown(i: QOut) -> @location(0) vec4f {
  let uv = vec2f(q.sub.x + i.uv.x * q.sub.y, i.uv.y);
  let n = max(i32(q.taps), 1);
  var a = vec4f(0.0);
  for (var j = 0; j < n; j++) {
    for (var k = 0; k < n; k++) {
      a += textureSampleLevel(t, s, uv + (vec2f(f32(k), f32(j)) - f32(n - 1) * 0.5) * q.sub.zw / f32(n), 0.0);
    }
  }
  return a / f32(n * n);
}
@fragment fn fblit(i: QOut) -> @location(0) vec4f { return textureSampleLevel(t, s, i.uv, 0.0); }
`;

  // opt: msaa (1 or 4), res (0: the screen's pixels, else a multiple of the game's), filter
  // ('glide': the game's own filters, no mipmaps), budget (most pixels of a render target)
  async function create(canvas, log, opt = {}) {
    if (!navigator.gpu) throw new Error('no WebGPU in this browser');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no WebGPU adapter');
    const features = [];
    if (adapter.features.has('depth-clip-control')) features.push('depth-clip-control');
    const device = await adapter.requestDevice({ requiredFeatures: features });
    const info = adapter.info || {};
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('the canvas gives no webgpu context');
    canvas.dataset.webgpu = '1';          // this canvas can no longer give a 2D context (the page reloads for the original)
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const phone = matchMedia('(pointer: coarse)').matches;
    opt = { msaa: 4, res: 0, filter: 'best', budget: phone ? 1.3e6 : 3.7e6, ...opt };
    if (opt.msaa !== 1) opt.msaa = 4;
    log(`page: webgpu: ${info.vendor || '?'} ${info.architecture || ''} ${info.description || ''}`.trim() +
      `, features ${features.join(',') || '-'}, maxTextureDimension2D ${device.limits.maxTextureDimension2D}` +
      `; msaa ${opt.msaa}, resolution ${opt.res || 'screen'}, filter ${opt.filter}, budget ${(opt.budget / 1e6).toFixed(1)} Mpx`);
    return new Renderer(device, context, format, canvas, features, log, opt);
  }

  class Renderer {
    constructor(device, context, format, canvas, features, log, opt) {
      Object.assign(this, { device, context, format, canvas, log, opt });
      this.unclipped = features.includes('depth-clip-control');
      this.msaa = opt.msaa;
      this.mips = opt.filter !== 'glide';
      this.failed = false;
      this.errors = 0;
      this.intervals = [];                    // between shown frames, ms (summary: p50/p95/p99)
      this.lastPresent = 0;
      this.stats = { packets: 0, tris: 0, uploads: 0, texBytes: 0, cpuMs: 0, frames: 0, downloads: 0, downloadMs: 0 };
      const mod = device.createShaderModule({ code: WGSL });
      const qmod = device.createShaderModule({ code: QUAD_WGSL });
      this.mod = mod;
      this.qmod = qmod;
      this.bgl = device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: U_SIZE } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ] });
      this.layout = device.createPipelineLayout({ bindGroupLayouts: [this.bgl] });
      this.qbgl = device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ] });
      this.qlayout = device.createPipelineLayout({ bindGroupLayouts: [this.qbgl] });
      this.pipes = new Map();
      this.samplers = new Map();
      this.textures = new Map();            // tex id -> { tex, hash, groups: Map(sampler key -> bind group) }
      this.pack = null;                     // the AI texture pack (loadPack)
      this.packets = 0;
      this.dummy = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      device.queue.writeTexture({ texture: this.dummy }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
      this.dummyGroups = new Map();
      this.vbuf = null; this.vcap = 0;
      this.ubuf = null; this.ucap = 0;
      // the quads' uniforms, one buffer per use (written before the pass that reads it)
      this.qbufs = {};
      for (const k of ['present', 'up', 'down', 'blit']) this.qbufs[k] = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.gw = 0; this.gh = 0; this.k = 1; this.rtW = 0; this.rtH = 0;
      this.colors = [null, null, null]; this.msaaTex = [null, null, null]; this.depth = null;
      this.small = null; this.upTex = null;
      this.viewW = 0; this.viewH = 0;         // the canvas in device pixels
      this.picture = [0, 0, 1, 1];            // where the picture is in the canvas (fractions)
      this.nearest = device.createSampler({});
      this.linear = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      const quad = (entry, format, extra = {}) => device.createRenderPipeline({ layout: this.qlayout,
        vertex: { module: qmod, entryPoint: 'vquad' },
        fragment: { module: qmod, entryPoint: entry, targets: [{ format, ...(extra.mask ? { writeMask: extra.mask } : {}) }] },
        primitive: { topology: 'triangle-strip' },
        ...(extra.depth ? { depthStencil: { format: 'depth32float', depthCompare: 'always', depthWriteEnabled: false } } : {}),
        ...(extra.samples ? { multisample: { count: extra.samples } } : {}) });
      const rgb = GPUColorWrite.RED | GPUColorWrite.GREEN | GPUColorWrite.BLUE;
      this.presentPipe = quad('fpresent', format);
      this.upPipe = quad('fup', 'rgba8unorm', { mask: rgb, depth: true, samples: this.msaa });
      this.downPipe = quad('fdown', 'rgba8unorm');
      this.blitPipe = quad('fblit', 'rgba8unorm', { samples: this.msaa });
      this.mipPipe = quad('fblit', 'rgba8unorm');
      device.lost.then((i) => {
        this.failed = true;
        if (this.ctrl) Atomics.store(this.ctrl, C_PAGE, PAGE_FAILED);
        this.log(`page: webgpu: device lost (${i.reason}): ${i.message}`);
        if (this.onfail) this.onfail(i.message);
      });
      device.addEventListener('uncapturederror', (e) => {
        if (this.errors++ < 10) this.log('page: webgpu error: ' + e.error.message);
      });
      // the canvas follows its box on the page in device pixels; the game hears its shape
      const measure = (w, h) => {
        w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
        if (w === this.viewW && h === this.viewH) return;
        this.viewW = w; this.viewH = h;
        canvas.width = w; canvas.height = h;
        if (this.ctrl) { Atomics.store(this.ctrl, C_VIEW_W, w); Atomics.store(this.ctrl, C_VIEW_H, h); }
      };
      const ro = new ResizeObserver((es) => {
        const e = es[es.length - 1], d = e.devicePixelContentBoxSize && e.devicePixelContentBoxSize[0];
        if (d) measure(d.inlineSize, d.blockSize);
        else measure(e.contentRect.width * devicePixelRatio, e.contentRect.height * devicePixelRatio);
      });
      try { ro.observe(canvas, { box: 'device-pixel-content-box' }); } catch { ro.observe(canvas); }
      const r = canvas.getBoundingClientRect();
      measure(r.width * devicePixelRatio, r.height * devicePixelRatio);
    }

    // the wasm module: shared memory views, the control block, the read-back hook
    attach(mod) {
      this.wasm = mod;
      this.ctrl = new Int32Array(mod.HEAPU8.buffer, mod._web_gpu_info(), 32);
      Atomics.store(this.ctrl, C_VIEW_W, this.viewW);
      Atomics.store(this.ctrl, C_VIEW_H, this.viewH);
      mod.nfs5GpuDownload = (buf, dst, stride, y0, y1, rgba, ctx) => this.download(buf, dst, stride, y0, y1, rgba, ctx);
      const vis = () => Atomics.store(this.ctrl, C_PAGE, this.failed ? PAGE_FAILED : document.hidden ? PAGE_HIDDEN : PAGE_DRAWING);
      document.addEventListener('visibilitychange', vis);
      vis();
    }

    // a point of the page as game coordinates (the 4:3 frame; in a wide race, its middle part)
    toGame(clientX, clientY) {
      const r = this.canvas.getBoundingClientRect(), p = this.picture;
      let u = ((clientX - r.left) / r.width - p[0]) / p[2], v = ((clientY - r.top) / r.height - p[1]) / p[3];
      if (this.k > 1) u = (u - (this.k - 1) / 2 / this.k) * this.k;
      const gw = this.gw || 640, gh = this.gh || 480;
      return [Math.max(0, Math.min(gw - 1, Math.floor(u * gw))), Math.max(0, Math.min(gh - 1, Math.floor(v * gh)))];
    }

    // render targets for a game resolution and widening: the picture's size on the screen in
    // device pixels (never under the game's own), within the pixel budget and the GPU's limits;
    // what the old targets held is drawn into the new ones, so a resize shows no black frame
    ensureTargets(gw, gh, k) {
      if (!(gw > 0 && gh > 0 && gw <= 4096 && gh <= 4096)) return;
      if (!(k >= 1 && k <= 4)) k = 1;
      const pw = gw * k;
      let sc = this.opt.res > 0 ? this.opt.res : Math.min(this.viewW / pw, this.viewH / gh) || 1;
      if (pw * gh * sc * sc > this.opt.budget) sc = Math.sqrt(this.opt.budget / (pw * gh));
      sc = Math.max(1, sc);
      const max = this.device.limits.maxTextureDimension2D;
      let w = Math.min(max, Math.round(pw * sc)), h = Math.min(max, Math.round(gh * sc));
      if (w === this.rtW && h === this.rtH && gw === this.gw && gh === this.gh && k === this.k && this.depth) return;
      const old = this.colors, oldMsaa = this.msaaTex, oldDepth = this.depth, sameGame = gw === this.gw && gh === this.gh;
      this.gw = gw; this.gh = gh; this.k = k; this.rtW = w; this.rtH = h;
      this.colors = [null, null, null]; this.msaaTex = [null, null, null];
      this.depth = this.device.createTexture({ size: [w, h], format: 'depth32float', sampleCount: this.msaa, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      this.depthView = this.depth.createView();
      if (!this.small || this.small.width !== gw || this.small.height !== gh) {
        if (this.small) { this.small.destroy(); this.upTex.destroy(); }
        this.small = this.device.createTexture({ size: [gw, gh], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        this.upTex = this.device.createTexture({ size: [gw, gh], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      }
      // grSstWinOpen (a new game resolution) clears the buffers: new textures are zeros (black)
      if (sameGame) {
        const enc = this.device.createCommandEncoder();
        for (let i = 0; i < 3; i++) {
          if (!old[i]) continue;
          this.ensureBuffer(i);
          const pass = enc.beginRenderPass({ colorAttachments: [this.attachment(i, 'clear')] });
          pass.setPipeline(this.blitPipe);
          pass.setBindGroup(0, this.quadGroup('blit', old[i], [1, 1, 1], 0, [0, 0, 1, 1], [0, 1, 0, 0], 0, this.linear));
          pass.draw(4);
          pass.end();
        }
        this.device.queue.submit([enc.finish()]);
      }
      for (const t of [...old, ...oldMsaa, oldDepth]) if (t) t.destroy();
      this.log(`page: webgpu: render targets ${w}x${h} for the game's ${gw}x${gh}${k > 1 ? ` widened x${k.toFixed(3)}` : ''}`);
    }

    // Glide colour buffer i: a texture at the render size (and its multisampled twin), made when first used
    ensureBuffer(i) {
      if (this.colors[i]) return;
      const size = [this.rtW, this.rtH];
      this.colors[i] = this.device.createTexture({ size, format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
      if (this.msaa > 1)
        this.msaaTex[i] = this.device.createTexture({ size, format: 'rgba8unorm', sampleCount: this.msaa, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    }
    attachment(i, loadOp = 'load') {
      this.ensureBuffer(i);
      return this.msaa > 1
        ? { view: this.msaaTex[i].createView(), resolveTarget: this.colors[i].createView(), loadOp, clearValue: [0, 0, 0, 1], storeOp: 'store' }
        : { view: this.colors[i].createView(), loadOp, clearValue: [0, 0, 0, 1], storeOp: 'store' };
    }

    pipeline(key) {
      let p = this.pipes.get(key);
      if (p) return p;
      const kind = key & 3, rs = key >> 2 & 31, rd = key >> 7 & 31, mask = key >> 12 & 1, dfn = key >> 13 & 7, dw = key >> 16 & 1;
      const factor = (f, src) => {
        switch (f) {
          case 0: return 'zero';
          case 1: return 'src-alpha';
          case 2: return src ? 'dst' : 'src';
          case 3: return 'dst-alpha';
          case 4: return 'one';
          case 5: return 'one-minus-src-alpha';
          case 6: return src ? 'one-minus-dst' : 'one-minus-src';
          case 7: return 'one-minus-dst-alpha';
          case 15: return src ? 'src-alpha-saturated' : 'one';
          default: return src ? 'one' : 'zero';
        }
      };
      // the alpha channel is kept (the Voodoo has no destination alpha in this mode)
      const target = { format: 'rgba8unorm', writeMask: mask ? GPUColorWrite.RED | GPUColorWrite.GREEN | GPUColorWrite.BLUE : 0 };
      if (kind !== KIND_CLEAR && !(rs === 4 && rd === 0))
        target.blend = { color: { srcFactor: factor(rs, 1), dstFactor: factor(rd, 0), operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } };
      const clear = kind === KIND_CLEAR;
      p = this.device.createRenderPipeline({
        layout: this.layout,
        vertex: clear ? { module: this.mod, entryPoint: 'vclear' } : { module: this.mod, entryPoint: 'vmain', buffers: [{
          arrayStride: VTX_BYTES, attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x4' },
            { shaderLocation: 1, offset: 16, format: 'float32x4' },
            { shaderLocation: 2, offset: 32, format: 'float32x4' }] }] },
        fragment: { module: this.mod, entryPoint: clear ? 'fclear' : kind === KIND_TRI_W ? 'fmain_w' : 'fmain', targets: [target] },
        primitive: { topology: clear ? 'triangle-strip' : 'triangle-list', cullMode: 'none', unclippedDepth: this.unclipped && !clear ? true : undefined },
        depthStencil: { format: 'depth32float', depthCompare: DEPTH_CMP[clear ? 7 : dfn], depthWriteEnabled: !!dw },
        multisample: { count: this.msaa },
      });
      this.pipes.set(key, p);
      return p;
    }

    // key: 1 the game's point filter, 2 clamp s, 4 clamp t. With mipmaps: trilinear, and 16x
    // anisotropic where the game filters (WebGPU allows anisotropy only with every filter linear)
    sampler(key) {
      let s = this.samplers.get(key);
      if (!s) {
        const point = key & 1, address = { addressModeU: key & 2 ? 'clamp-to-edge' : 'repeat', addressModeV: key & 4 ? 'clamp-to-edge' : 'repeat' };
        if (!this.mips) s = this.device.createSampler({ magFilter: point ? 'nearest' : 'linear', minFilter: point ? 'nearest' : 'linear', ...address });
        else if (point) s = this.device.createSampler({ magFilter: 'nearest', minFilter: 'linear', mipmapFilter: 'linear', ...address });
        else s = this.device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 16, ...address });
        this.samplers.set(key, s);
      }
      return s;
    }

    // packable: the run is drawn with perspective and without a colour key (glide_webgpu.c), so
    // the pack's image of its texture, once loaded, stands in for the game's
    group(texId, skey, packable) {
      const t = texId ? this.textures.get(texId) : null;
      const hi = packable && t && t.hash ? this.packImage(t.hash) : null;
      const groups = hi ? hi.groups : t ? t.groups : this.dummyGroups;
      let g = groups.get(skey);
      if (!g) {
        g = this.device.createBindGroup({ layout: this.bgl, entries: [
          { binding: 0, resource: { buffer: this.ubuf, size: U_SIZE } },
          { binding: 1, resource: (hi ? hi.tex : t ? t.tex : this.dummy).createView() },
          { binding: 2, resource: this.sampler(skey) }] });
        groups.set(skey, g);
      }
      return g;
    }

    // ---- the AI texture pack (as the Mac build's NFS5_TEXPACK, recon/tools/texpack.py) ----------
    // Hi-res replacements of the 3D textures, known by the 64-bit hash of the game's image (the
    // hash travels with the image in the packet): <base>index.json lists the hashes, <base><hash>.nfp
    // is "NFP1", width, height (u32 LE) and the zlib of the RGBA. An image is fetched when a run
    // first wants it and used, mipmapped, from the next frame; until then and if it fails the game's
    // own is drawn. The images are kept by hash (a texture the game loads again finds its image),
    // within a budget of GPU bytes: the ones unused longest go first.
    async loadPack(base, budget) {
      const r = await fetch(base + 'index.json');
      if (!r.ok) throw new Error(`texture pack: HTTP ${r.status}`);
      const list = await r.json();
      this.pack = { base, budget, have: new Set(list), cache: new Map(), bytes: 0, queue: [], loading: 0, loaded: 0, failed: 0, fetchedMB: 0 };
      this.log(`page: webgpu: texture pack, ${list.length} images, budget ${(budget / 1048576).toFixed(0)} MB`);
    }
    packImage(hash) {
      const p = this.pack;
      if (!p || !p.have.has(hash)) return null;
      let e = p.cache.get(hash);
      if (!e) {
        e = { tex: null, groups: new Map(), bytes: 0, used: this.packets, failed: false };
        p.cache.set(hash, e);
        p.queue.push(hash);
        this.packPump();
      }
      e.used = this.packets;
      return e.tex ? e : null;
    }
    packPump() {
      const p = this.pack;
      while (p.loading < 4 && p.queue.length) {
        const hash = p.queue.shift();
        p.loading++;
        this.packFetch(hash).catch((err) => {
          const e = p.cache.get(hash);
          if (e) e.failed = true;
          if (p.failed++ < 5) this.log(`page: webgpu: texture pack ${hash}: ${err.message || err}`);
        }).finally(() => { p.loading--; this.packPump(); });
      }
    }
    async packFetch(hash) {
      const p = this.pack, r = await fetch(p.base + hash + '.nfp');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const b = new Uint8Array(await r.arrayBuffer());
      const head = new DataView(b.buffer, b.byteOffset, 12), w = head.getUint32(4, true), h = head.getUint32(8, true);
      if (b.length < 12 || String.fromCharCode(...b.subarray(0, 4)) !== 'NFP1' || !(w > 0 && h > 0 && w <= 4096 && h <= 4096)) throw new Error('not an NFP1 image');
      const px = new Uint8Array(await new Response(new Blob([b.subarray(12)]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
      if (px.length !== w * h * 4) throw new Error(`${px.length} bytes for ${w}x${h}`);
      const e = p.cache.get(hash);
      if (!e || this.failed) return;
      e.tex = this.texture(px, 0, w, h);
      e.bytes = w * h * 4 * (this.mips ? 4 / 3 : 1);
      p.bytes += e.bytes;
      p.loaded++;
      p.fetchedMB += b.length / 1048576;
      this.packEvict();
    }
    // over the budget: the images unused longest out (not the ones this packet draws)
    packEvict() {
      const p = this.pack;
      if (p.bytes <= p.budget) return;
      const old = [...p.cache].filter(([, e]) => e.tex && e.used < this.packets).sort((a, b) => a[1].used - b[1].used);
      for (const [hash, e] of old) {
        if (p.bytes <= p.budget * 0.9) break;
        e.tex.destroy();
        p.bytes -= e.bytes;
        p.cache.delete(hash);
      }
    }

    ensureBuffers(vbytes, ubytes) {
      if (vbytes > this.vcap) {
        if (this.vbuf) this.vbuf.destroy();
        this.vcap = Math.max(vbytes * 1.5 | 0, 1 << 20) + 255 & ~255;
        this.vbuf = this.device.createBuffer({ size: this.vcap, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      }
      if (ubytes > this.ucap || !this.ubuf) {
        if (this.ubuf) this.ubuf.destroy();
        this.ucap = Math.max(ubytes * 1.5 | 0, 1 << 20) + 255 & ~255;
        this.ubuf = this.device.createBuffer({ size: this.ucap, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        // the bind groups name the old buffer
        this.dummyGroups.clear();
        for (const t of this.textures.values()) t.groups.clear();
        if (this.pack) for (const e of this.pack.cache.values()) e.groups.clear();
      }
    }

    // a texture image of the game, with its mipmaps (each level a box filter of the one above)
    texture(heap, at, w, h) {
      const levels = this.mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
      const tex = this.device.createTexture({ size: [w, h], format: 'rgba8unorm', mipLevelCount: levels,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | (levels > 1 ? GPUTextureUsage.RENDER_ATTACHMENT : 0) });
      this.device.queue.writeTexture({ texture: tex }, heap, { offset: at, bytesPerRow: w * 4, rowsPerImage: h }, [w, h]);
      if (levels > 1) {
        const enc = this.device.createCommandEncoder();
        for (let l = 1; l < levels; l++) {
          const pass = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView({ baseMipLevel: l, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store' }] });
          pass.setPipeline(this.mipPipe);
          pass.setBindGroup(0, this.device.createBindGroup({ layout: this.qbgl, entries: [
            { binding: 0, resource: { buffer: this.qbufs.blit } },
            { binding: 1, resource: tex.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }) },
            { binding: 2, resource: this.linear },
            { binding: 3, resource: this.nearest }] }));
          pass.draw(4);
          pass.end();
        }
        this.device.queue.writeBuffer(this.qbufs.blit, 0, new Float32Array([1, 1, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 0, 0, 0, 0]));
        this.device.queue.submit([enc.finish()]);
      }
      return tex;
    }

    // draw every packet the game has published; show the last presented buffer
    pump() {
      if (!this.ctrl || this.failed) return;
      const t0 = performance.now();
      let present = null;
      for (;;) {
        const head = Atomics.load(this.ctrl, C_HEAD), tail = Atomics.load(this.ctrl, C_TAIL);
        if (head === tail) break;
        const slot = (tail >>> 0) % this.ctrl[C_NSLOTS];
        try {
          const p = this.packet(Atomics.load(this.ctrl, C_SLOT_PTR + slot) >>> 0, Atomics.load(this.ctrl, C_SLOT_CAP + slot) >>> 0);
          if (p) present = p;
        } catch (e) {
          if (this.errors++ < 10) this.log('page: webgpu: packet: ' + (e.stack || e));
        }
        Atomics.store(this.ctrl, C_TAIL, tail + 1);
        Atomics.notify(this.ctrl, C_TAIL);
      }
      if (present) this.present(present);
      this.stats.cpuMs += performance.now() - t0;
    }

    // one packet; returns the present it asks for, if any
    packet(ptr, cap) {
      const heap = this.wasm.HEAPU8, buf = heap.buffer;
      if (!ptr || ptr & 3 || ptr + 256 > heap.length) throw new Error(`packet at ${ptr}`);
      const h = new Int32Array(buf, ptr, 64);
      const bytes = h[H_BYTES] >>> 0;
      if (h[H_MAGIC] !== GPU_MAGIC || bytes > cap || ptr + bytes > heap.length) throw new Error(`bad packet header at ${ptr}`);
      const within = (off, n, size) => {
        if (off < 0 || n < 0 || off + n * size > bytes) throw new Error(`packet section ${off}+${n}x${size} > ${bytes}`);
        return ptr + off;
      };
      this.stats.packets++;
      this.packets++;
      const k = new Float32Array(buf, ptr, 64)[H_WIDE_K];
      this.ensureTargets(h[H_GAME_W], h[H_GAME_H], k);
      const dev = this.device, q = dev.queue;
      // new texture images
      const ntex = h[H_NTEX];
      if (ntex) {
        const tab = new Int32Array(buf, within(h[H_TEX], ntex, TEX_WORDS * 4), ntex * TEX_WORDS);
        for (let i = 0; i < ntex; i++) {
          const r = i * TEX_WORDS, id = tab[r] >>> 0, w = tab[r + 1], th = tab[r + 2], off = tab[r + 3];
          const hash = (tab[r + 5] >>> 0).toString(16).padStart(8, '0') + (tab[r + 4] >>> 0).toString(16).padStart(8, '0');
          if (!(w > 0 && th > 0 && w <= 4096 && th <= 4096)) continue;
          const at = within(off, w * th, 4);
          const old = this.textures.get(id);
          if (old) old.tex.destroy();
          this.textures.set(id, { tex: this.texture(heap, at, w, th), hash, groups: new Map() });
          this.stats.texBytes += w * th * 4;
        }
      }
      const ncmd = h[H_NCMD], nv = h[H_NVTX], nub = h[H_NUB];
      const cmds = new Int32Array(buf, within(h[H_CMD], ncmd, K_WORDS * 4), ncmd * K_WORDS);
      const fl = new Float32Array(buf, ptr + h[H_CMD], ncmd * K_WORDS);
      this.ensureBuffers(nv * VTX_BYTES, nub * UB_BYTES);
      if (nv) q.writeBuffer(this.vbuf, 0, heap, within(h[H_VTX], nv, VTX_BYTES), nv * VTX_BYTES);
      if (nub) q.writeBuffer(this.ubuf, 0, heap, within(h[H_UB], nub, UB_BYTES), nub * UB_BYTES);
      const enc = dev.createCommandEncoder();
      let pass = null, passBuf = -1, present = null;
      const end = () => { if (pass) { pass.end(); pass = null; passBuf = -1; } };
      const begin = (b) => {
        if (pass && passBuf === b) return;
        end();
        pass = enc.beginRenderPass({ colorAttachments: [this.attachment(b)],
          depthStencilAttachment: { view: this.depthView, depthLoadOp: 'load', depthStoreOp: 'store' } });
        passBuf = b;
      };
      // the clip window: game units of the (widened) frame -> target pixels
      const sx = this.rtW / (this.gw * this.k), sy = this.rtH / this.gh;
      const scissor = (o) => {
        const x0 = Math.max(0, Math.round(cmds[o + 8] * sx)), y0 = Math.max(0, Math.round(cmds[o + 9] * sy));
        const x1 = Math.min(this.rtW, Math.round(cmds[o + 10] * sx)), y1 = Math.min(this.rtH, Math.round(cmds[o + 11] * sy));
        if (x1 <= x0 || y1 <= y0) return false;
        pass.setScissorRect(x0, y0, x1 - x0, y1 - y0);
        return true;
      };
      for (let i = 0; i < ncmd; i++) {
        const o = i * K_WORDS, op = cmds[o], b = cmds[o + 1];
        if (op === OP_PRESENT) {
          present = { buf: b & 3, gamma: [fl[o + 12], fl[o + 13], fl[o + 14]], flip: cmds[o + 15] };
          continue;
        }
        if (!(b >= 0 && b <= 2)) continue;
        if (op === OP_TRIS || op === OP_CLEAR) {
          const ub = cmds[o + 2];
          if (ub < 0 || ub >= nub) continue;
          begin(b);
          if (!scissor(o)) continue;
          pass.setPipeline(this.pipeline(cmds[o + 5]));
          pass.setBindGroup(0, this.group(op === OP_TRIS ? cmds[o + 6] >>> 0 : 0, cmds[o + 7] & 7, op === OP_TRIS && cmds[o + 7] & 8), [ub * UB_BYTES]);
          if (op === OP_CLEAR) { pass.draw(4); continue; }
          const first = cmds[o + 3], count = cmds[o + 4];
          if (first < 0 || count <= 0 || first + count > nv) continue;
          pass.setVertexBuffer(0, this.vbuf);
          pass.draw(count, 1, first);
          this.stats.tris += count / 3;
        } else if (op === OP_UPLOAD) {
          // the game's pixels (its resolution) into the target: the middle 4:3 of a wide frame
          const w = cmds[o + 13], uh = cmds[o + 14];
          if (w !== this.gw || uh !== this.gh) continue;
          end();
          q.writeTexture({ texture: this.upTex }, heap, { offset: within(cmds[o + 12], w * uh, 4), bytesPerRow: w * 4, rowsPerImage: uh }, [w, uh]);
          begin(b);
          pass.setScissorRect(0, 0, this.rtW, this.rtH);
          pass.setPipeline(this.upPipe);
          const kk = this.k, rect = kk > 1 ? [(kk - 1) / 2 / kk, 0, 1 / kk, 1] : [0, 0, 1, 1];
          const scaled = this.rtW !== this.gw * kk || this.rtH !== this.gh;
          pass.setBindGroup(0, this.quadGroup('up', this.upTex, [1, 1, 1], 0, rect, [0, 1, 0, 0], 0, scaled ? this.linear : this.nearest));
          pass.draw(4);
          end();
          this.stats.uploads++;
        }
      }
      end();
      q.submit([enc.finish()]);
      // images nothing draws any more
      const nf = h[H_NFORGET];
      if (nf) {
        const ids = new Uint32Array(buf, within(h[H_FORGET], nf, 4), nf);
        for (const id of ids) {
          const t = this.textures.get(id);
          if (t) { t.tex.destroy(); this.textures.delete(id); }
        }
      }
      return present;
    }

    quadGroup(which, texture, gamma, flip, rect, sub, taps, sampler) {
      const ub = this.qbufs[which];
      this.device.queue.writeBuffer(ub, 0, new Float32Array([gamma[0] || 1, gamma[1] || 1, gamma[2] || 1, 1, ...rect, ...sub, flip ? 1 : 0, taps, 0, 0]));
      return this.device.createBindGroup({ layout: this.qbgl, entries: [
        { binding: 0, resource: { buffer: ub } },
        { binding: 1, resource: texture.createView() },
        { binding: 2, resource: sampler },
        { binding: 3, resource: this.nearest }] });
    }

    // the buffer into the canvas, as large as fits with the picture's shape (letterbox)
    present(p) {
      if (!this.rtW) return;
      this.ensureBuffer(p.buf);
      const cw = this.canvas.width, ch = this.canvas.height, pw = this.gw * this.k, ph = this.gh;
      const s = Math.min(cw / pw, ch / ph), w = pw * s / cw, h = ph * s / ch;
      this.picture = [(1 - w) / 2, (1 - h) / 2, w, h];
      const enc = this.device.createCommandEncoder();
      const pass = enc.beginRenderPass({ colorAttachments: [{
        view: this.context.getCurrentTexture().createView(), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }] });
      pass.setPipeline(this.presentPipe);
      const exact = Math.round(pw * s) === this.rtW && Math.round(ph * s) === this.rtH;
      pass.setBindGroup(0, this.quadGroup('present', this.colors[p.buf], p.gamma, p.flip, this.picture, [0, 1, 0, 0], 0, exact ? this.nearest : this.linear));
      pass.draw(4);
      pass.end();
      this.device.queue.submit([enc.finish()]);
      this.stats.frames++;
      const now = performance.now();
      if (this.lastPresent) this.intervals.push(now - this.lastPresent);
      this.lastPresent = now;
    }

    // grLfbLock / grLfbReadRegion: draw everything published so far, bring the buffer down to the
    // game's pixels (a box filter over each game pixel; the middle 4:3 of a wide frame), read it
    // back as RGB565 into the game's memory (rgba: RGBA8, NFS5_COMPARE), let the game's thread go on
    async download(b, dst, stride, y0, y1, rgba, ctx) {
      const t0 = performance.now();
      try {
        this.pump();
        if (this.failed || !this.rtW || !(b >= 0 && b <= 2)) return;
        y0 = Math.max(0, y0); y1 = Math.min(this.gh, y1);
        if (y1 <= y0) return;
        this.ensureBuffer(b);
        const w = this.gw, rows = y1 - y0, bpr = (w * 4 + 255) & ~255, kk = this.k;
        const enc = this.device.createCommandEncoder();
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: this.small.createView(), loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(this.downPipe);
        const exact = this.rtW === w * kk && this.rtH === this.gh;
        const taps = Math.ceil(this.rtW / (w * kk));
        pass.setBindGroup(0, this.quadGroup('down', this.colors[b], [1, 1, 1], 0, [0, 0, 1, 1],
          [(kk - 1) / 2 / kk, 1 / kk, 1 / (w * kk), 1 / this.gh], taps, exact ? this.nearest : this.linear));
        pass.draw(4);
        pass.end();
        const rb = this.device.createBuffer({ size: bpr * rows, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        enc.copyTextureToBuffer({ texture: this.small, origin: [0, y0] }, { buffer: rb, bytesPerRow: bpr }, [w, rows]);
        this.device.queue.submit([enc.finish()]);
        await rb.mapAsync(GPUMapMode.READ);
        const src = new Uint8Array(rb.getMappedRange());
        if (rgba) {
          const heap = this.wasm.HEAPU8;
          for (let y = 0; y < rows; y++) heap.set(src.subarray(y * bpr, y * bpr + w * 4), dst + (y0 + y) * stride * 4);
        } else {
          const heap16 = new Uint16Array(this.wasm.HEAPU8.buffer), base = dst >>> 1;
          for (let y = 0; y < rows; y++) {
            const row = base + (y0 + y) * stride, s = y * bpr;
            for (let x = 0; x < w; x++) {
              const i = s + x * 4;
              heap16[row + x] = (src[i] >> 3) << 11 | (src[i + 1] >> 2) << 5 | src[i + 2] >> 3;
            }
          }
        }
        rb.unmap();
        rb.destroy();
      } catch (e) {
        if (this.errors++ < 10) this.log('page: webgpu: read back: ' + (e.stack || e));
      } finally {
        this.stats.downloads++;
        this.stats.downloadMs += performance.now() - t0;
        this.wasm._web_gpu_done(ctx);
      }
    }

    // what the page shows under the picture: packets, drops and the main thread's time
    summary() {
      const s = this.stats, c = this.ctrl;
      const r = { packets: s.packets, frames: s.frames, tris: Math.round(s.tris), drops: c ? Atomics.load(c, C_DROPS) : 0,
        cpuMs: +s.cpuMs.toFixed(1), uploads: s.uploads, texMB: +(s.texBytes / 1048576).toFixed(1), textures: this.textures.size,
        downloads: s.downloads, downloadMs: +s.downloadMs.toFixed(1), target: `${this.rtW}x${this.rtH}`, k: +this.k.toFixed(3) };
      if (this.pack) { const p = this.pack; r.pack = { images: p.cache.size, loaded: p.loaded, gpuMB: +(p.bytes / 1048576).toFixed(0), fetchedMB: +p.fetchedMB.toFixed(1), failed: p.failed, queued: p.queue.length }; }
      const iv = this.intervals.sort((a, b) => a - b), pct = (p) => iv.length ? +iv[Math.min(iv.length - 1, Math.floor(p * iv.length))].toFixed(1) : 0;
      r.shownMs = { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), max: iv.length ? +iv[iv.length - 1].toFixed(1) : 0 };
      this.intervals = [];
      this.stats = { packets: 0, tris: 0, uploads: 0, texBytes: 0, cpuMs: 0, frames: 0, downloads: 0, downloadMs: 0 };
      return r;
    }
  }

  return { create, GPU_ABI, C_MAGIC, C_ABI };
})();
