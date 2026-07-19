// Field — WebGL2 port, boot + main loop.
//
// p2pwm.frag runs in a ping-pong substep loop; a throwaway seed pass writes the
// initial field; display.frag tone-maps it; pointer drag injects phi; the
// keyboard reseeds and tunes the aesthetics; and the full look (params + seed)
// round-trips through the URL hash (genome.js), so a link restores a look — 'c'
// copies it.
// MOBILE: touch drags stir the field (Pointer Events); on coarse-pointer devices
// an on-screen button bar mirrors the keyboard controls (shared `actions`).
//
// Also wired early: the adaptive-quality governor — field (re)allocation flows
// through one reallocField path (mirrors ofApp::allocField), reseeding on resize.

import {
  makeProgram, makeFloatTarget, drawFullscreen, bindEmptyVAO, loadText,
} from './gl.js';
import { createGovernor } from './governor.js';
import { writeHash, readHash } from './genome.js';

const canvas = document.getElementById('field');
const banner = document.getElementById('banner');

/** Show a fatal message over the canvas and stop. */
function fail(html) {
  banner.innerHTML = html;
  banner.classList.add('show');
  throw new Error(banner.textContent);
}

// --- Context ---------------------------------------------------------------
const gl = canvas.getContext('webgl2', { antialias: false, depth: false, alpha: false });
if (!gl) {
  fail('This piece needs <b>WebGL2</b>, which this browser or device doesn’t provide.');
}
if (!gl.getExtension('EXT_color_buffer_float')) {
  fail('This device can’t render to <b>32-bit float</b> textures ' +
       '(<code>EXT_color_buffer_float</code> unavailable), which the field requires.');
}
const hasLinearFloat = !!gl.getExtension('OES_texture_float_linear');

// --- Sim resolution vs. canvas resolution ----------------------------------
const MAX_TEX = gl.getParameter(gl.MAX_TEXTURE_SIZE);
const isMobile = matchMedia('(pointer: coarse)').matches;

// Field aspect + resolution are derived from the ACTUAL viewport (below), not
// assumed square — otherwise a square field mismaps onto a portrait phone
// (field shows as a thin border with a black centre). aspect = W/H of the canvas
// drawing buffer; quality (long-edge cells) scales with screen size, capped by
// the device ceiling. The governor refines quality from there for frame rate.
function viewportPx() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || innerWidth;
  const cssH = canvas.clientHeight || innerHeight;
  return { w: Math.max(1, Math.round(cssW * dpr)), h: Math.max(1, Math.round(cssH * dpr)) };
}
function viewportAspect() { const v = viewportPx(); return v.w / v.h; }

let aspect = viewportAspect();
// Initial quality (long edge in cells) from the actual pixel size of the long
// edge, so the field is neither over- nor under-resolved for the screen. Mobile
// gets a lower ceiling to stay smooth; the governor adjusts live either way.
let quality = (() => {
  const v = viewportPx();
  const longPx = Math.max(v.w, v.h);
  const ceil = Math.min(isMobile ? 1280 : 3072, MAX_TEX);
  // round to a sensible step; clamp to [512, ceil]
  return Math.max(512, Math.min(ceil, Math.round(longPx / 256) * 256));
})();

// --- Live tunables (defaults baked from the desktop dialed-in look, ofApp.h) ---
// Web default tuning: nudged from the desktop baseline —
// pulse 1.05 (a touch livelier), hueShift 0.08 (warmer), exposure 2.2 (a hair
// brighter). The seed is NOT pinned: every fresh visit gets THIS look but a NEW
// field, which is the point ("every run grows differently"). A shared URL still
// overrides all of this (params + seed) exactly.
const P = {
  // sim dynamics
  ambAmp: 0.232, ambSpeed: 0.15, ambBias: 0.35, gLim: 0.03,
  uWave: 4.66, uDamp: 0.52, uFlow: 130.8, pulse: 1.05,
  mouseStr: 0.6, uFractal: 0.6, uMemAniso: 0.5,
  // display (baked from the desktop dialed-in look, ofApp.h). phiBright=0 =>
  // memory-glow only. zoom=1 => the WHOLE field fills the frame (no crop,
  // no magnify-blur). Interactive zoom was removed — the zoomed-out view IS the
  // intended composition (always fully zoomed out). The uniform stays at
  // 1.0 (a no-op passthrough) so the shader remains identical to the desktop's.
  zoom: 1.0, hueShift: 0.08, phiBright: 0.0, exposure: 2.2, whitePoint: 4.0,
};
let seedOff = [1234.5, 6789.0]; // seed offset — shifts the noise so reseeds differ

// --- Pointer / mouse injection state (fed to the sim each substep) ----------
// The sim shader dabs phi under `mouse` (field-pixel coords, bottom-left origin,
// matching vUV) while mouseDown. We track the pointer in field space here.
const mouseField = [-1e4, -1e4];
let mouseDown = false;

// --- Field ping-pong pair + programs ---------------------------------------
let ping = null, pong = null, simW = 0, simH = 0;
let simPass = null, seedPass = null, displayPass = null;

function sizeFor(q, asp) {
  q = Math.max(256, q | 0);
  let w, h;
  if (asp >= 1.0) { w = q; h = Math.round(q / asp); }
  else            { h = q; w = Math.round(q * asp); }
  return { w: Math.max(64, w), h: Math.max(64, h) };
}

// Run the throwaway seed pass into a target's FBO (writes initial phi field).
function seedInto(target) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  gl.viewport(0, 0, target.w, target.h);
  gl.useProgram(seedPass.program);
  gl.uniform2f(seedPass.uniform('resolution'), target.w, target.h);
  gl.uniform2f(seedPass.uniform('uSeedOff'), seedOff[0], seedOff[1]);
  drawFullscreen(gl);
}

// Single allocation path (mirrors ofApp::allocField): free old, allocate new,
// reseed. The governor calls this to resize the field live.
function reallocField(q, asp) {
  quality = Math.max(256, q | 0);
  aspect = asp;
  ({ w: simW, h: simH } = sizeFor(quality, aspect));
  if (ping) { gl.deleteTexture(ping.tex); gl.deleteFramebuffer(ping.fbo); }
  if (pong) { gl.deleteTexture(pong.tex); gl.deleteFramebuffer(pong.fbo); }
  ping = makeFloatTarget(gl, simW, simH, hasLinearFloat);
  pong = makeFloatTarget(gl, simW, simH, hasLinearFloat);
  if (seedPass) { seedInto(ping); seedInto(pong); }
}

// Reseed with a fresh field (SPACE). Picks a new throwaway seed offset and
// re-runs the seed pass into both buffers, so the field regrows from scratch.
// (When the curated seed-library lands, this cycles named seeds instead.)
function reseed() {
  seedOff = [Math.random() * 10000, Math.random() * 10000];
  seedInto(ping); seedInto(pong);
  persist();
}

// Mirror the current look into the URL hash so it's always shareable (a link IS
// the look). replaceState-based, so it doesn't spam browser history.
function persist() { writeHash(P, seedOff); }

// Res invariance + substep count, mirroring ofApp::update. NOTE: each substep
// advances a FIXED dt = DT*pulse (see p2pwm.frag) — more substeps = more total
// time per frame, NOT a smaller per-step dt. So substep count does NOT affect
// per-step CFL stability; that is governed by dt (=DT*pulse) and uWave*D. Any
// stability fix must act on dt/uWave, not the substep count.
function simScaleFor(q) { return q / 2048.0; }
function substepsFor(q) { return Math.max(1, Math.round(4.0 * simScaleFor(q))); }

// One simulation substep: read ping -> write pong -> swap.
function simStep(time) {
  const simScale = simScaleFor(quality);
  gl.bindFramebuffer(gl.FRAMEBUFFER, pong.fbo);
  gl.viewport(0, 0, simW, simH);
  gl.useProgram(simPass.program);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, ping.tex);
  gl.uniform1i(simPass.uniform('fieldTex'), 0);
  gl.uniform2f(simPass.uniform('resolution'), simW, simH);
  gl.uniform1f(simPass.uniform('time'), time);
  gl.uniform1f(simPass.uniform('ambAmp'), P.ambAmp);
  gl.uniform1f(simPass.uniform('ambSpeed'), P.ambSpeed);
  gl.uniform1f(simPass.uniform('ambBias'), P.ambBias);
  gl.uniform1f(simPass.uniform('gLim'), P.gLim);
  gl.uniform1f(simPass.uniform('uWave'), P.uWave);
  gl.uniform1f(simPass.uniform('uDamp'), P.uDamp);
  gl.uniform1f(simPass.uniform('uFlow'), P.uFlow);
  gl.uniform1f(simPass.uniform('pulse'), P.pulse);
  gl.uniform2f(simPass.uniform('mouse'), mouseField[0], mouseField[1]);
  gl.uniform1f(simPass.uniform('mouseDown'), mouseDown ? 1.0 : 0.0);
  gl.uniform1f(simPass.uniform('mouseR'), 60.0 * quality / 800.0);
  gl.uniform1f(simPass.uniform('mouseStr'), P.mouseStr);
  gl.uniform1f(simPass.uniform('uFractal'), P.uFractal);
  gl.uniform1f(simPass.uniform('uMemAniso'), P.uMemAniso);
  gl.uniform1f(simPass.uniform('uSimScale'), simScale);
  gl.uniform2f(simPass.uniform('uSeedOff'), seedOff[0], seedOff[1]);
  drawFullscreen(gl);
  const t = ping; ping = pong; pong = t;   // swap
}

// Diagnostic (used by the ?debug panel): read a downsampled block of the live
// float field and report phi/vel/mem ranges + how many pixels are pinned at the
// ±4 clamp. Any clamped pixels = the wave integration has gone unstable. Reads
// the ping FBO directly (float, authoritative — not the display backbuffer).
const _dbgBuf = new Float32Array(64 * 64 * 4);
function sampleField() {
  const S = 64;
  gl.bindFramebuffer(gl.FRAMEBUFFER, ping.fbo);
  // read a centred SxS block (or the whole field if smaller)
  const rw = Math.min(S, simW), rh = Math.min(S, simH);
  const ox = Math.max(0, (simW - rw) >> 1), oy = Math.max(0, (simH - rh) >> 1);
  gl.readPixels(ox, oy, rw, rh, gl.RGBA, gl.FLOAT, _dbgBuf);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  let phiMin = 1e9, phiMax = -1e9, velMin = 1e9, velMax = -1e9, memMax = 0, clamped = 0;
  const n = rw * rh;
  for (let i = 0; i < n; i++) {
    const phi = _dbgBuf[i*4], vel = _dbgBuf[i*4+1];
    const cx = _dbgBuf[i*4+2], cy = _dbgBuf[i*4+3];
    if (phi < phiMin) phiMin = phi; if (phi > phiMax) phiMax = phi;
    if (vel < velMin) velMin = vel; if (vel > velMax) velMax = vel;
    const m = Math.hypot(cx, cy); if (m > memMax) memMax = m;
    if (Math.abs(phi) > 3.99 || Math.abs(vel) > 3.99) clamped++;
  }
  return { phiMin, phiMax, velMin, velMax, memMax, clampPct: 100 * clamped / n };
}

// --- Boot ------------------------------------------------------------------
async function boot() {
  maybeCreateDebug();   // before persist() can rewrite the hash
  bindEmptyVAO(gl);

  // Propagate the ?v= cache-buster from this module's own URL to the shader fetches
  // so a single bump in index.html busts the shaders too (iOS Safari caches them
  // hard, which is how a stale build kept showing the old detonating physics).
  const v = new URL(import.meta.url).searchParams.get('v');
  const q = v ? `?v=${v}` : '';
  const [vertSrc, simSrc, seedSrc, displaySrc] = await Promise.all([
    loadText(`./shaders/fullscreen.vert${q}`),
    loadText(`./shaders/p2pwm.frag${q}`),
    loadText(`./shaders/seed.frag${q}`),
    loadText(`./shaders/display.frag${q}`),
  ]);
  simPass     = makeProgram(gl, vertSrc, simSrc,     'sim');
  seedPass    = makeProgram(gl, vertSrc, seedSrc,    'seed');
  displayPass = makeProgram(gl, vertSrc, displaySrc, 'display');

  // Shared link? Apply the incoming genome BEFORE the first seed/alloc so the
  // exact look (params) and field (seedOff) are reproduced. Missing/newer fields
  // keep their defaults. If no hash, pick a random seed and write our own.
  const incoming = readHash();
  if (incoming) {
    Object.assign(P, incoming.params);
    if (incoming.seedOff) seedOff = incoming.seedOff;
    console.info('[field] loaded look from URL');
  } else {
    seedOff = [Math.random() * 10000, Math.random() * 10000];
  }

  // Size the canvas and derive aspect/quality from the REAL (settled) viewport
  // BEFORE allocating the field — otherwise the first alloc uses a stale aspect
  // (read at module load, before layout) and the first frames render as a
  // border with a black centre until something forces a correct realloc.
  sizeCanvas();
  aspect = canvas.width / canvas.height;

  reallocField(quality, aspect);   // allocates + seeds (uses seedOff above)
  persist();                        // ensure the URL reflects the running look

  const governor = createGovernor({
    initialQuality: quality,
    maxQuality: MAX_TEX,
    targetFps: 45,              // a touch lower so a steady phone doesn't hunt
    // Wide dead-band + long settle so the governor SETTLES instead of oscillating
    // between two rungs (which showed as "switching through resolutions"). Only
    // step up with lots of headroom; wait longer before any change.
    upHeadroom: 0.5,
    breachFrames: 75,          // ~1.7s sustained before acting
    cooldownFrames: 180,       // ~4s lockout after a change
    onChange: (q) => {
      // Resolution change must PRESERVE the field (not reseed) — reseeding on
      // every governor step caused the field to flash black and regrow every
      // few seconds on devices where the governor oscillates.
      resizeField(q, aspect);
      console.info(`[field] governor → quality=${q}, sim=${simW}x${simH} ` +
                   `(ema=${governor.emaMs.toFixed(1)}ms)`);
    },
  });

  addEventListener('resize', onResize);

  const start = performance.now();
  let last = start, hudT = 0, dbgT = 0;
  function frame(now) {
    const dtMs = now - last; last = now;
    const time = (now - start) / 1000;

    governor.sample(dtMs);

    // --- Simulation: N substeps of ping-pong ---
    const N = substepsFor(quality);
    for (let s = 0; s < N; s++) simStep(time);

    // --- Display pass: ported display.frag (exposure, tone-map, hue, blend) ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(displayPass.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, ping.tex);
    gl.uniform1i(displayPass.uniform('fieldTex'), 0);
    // Display resolution must be the CANVAS size, not the field size: the vertex
    // shader builds vUV = 0.5*(pos+1)*resolution across the whole viewport, and
    // the fragment normalizes uvPix/resolution to sample the field. Both must use
    // the canvas dims so the field maps across the FULL canvas. Passing simW/simH
    // (≠ canvas when aspect/quality differ, e.g. on a phone) mapped the field into
    // a sub-region and left the rest black — the "border with black centre" bug.
    gl.uniform2f(displayPass.uniform('resolution'), canvas.width, canvas.height);
    gl.uniform1f(displayPass.uniform('zoom'), P.zoom);
    gl.uniform1f(displayPass.uniform('hueShift'), P.hueShift);
    gl.uniform1f(displayPass.uniform('phiBright'), P.phiBright);
    gl.uniform1f(displayPass.uniform('exposure'), P.exposure);
    gl.uniform1f(displayPass.uniform('whitePoint'), P.whitePoint);
    drawFullscreen(gl);

    // Debug panel (add ?debug to the URL) — prints device-specific numbers on
    // screen so issues can be read off the device directly (esp. mobile).
    if (dbg && now - dbgT > 300) {
      dbgT = now;
      const glErr = gl.getError();
      const f = sampleField();   // live field stats (instability detector)
      dbg.textContent = [
        `dpr=${(devicePixelRatio||1).toFixed(2)} q=${quality} N=${N} pulse=${P.pulse.toFixed(2)}`,
        `canvas=${canvas.width}x${canvas.height}`,
        `field=${simW}x${simH} linFloat=${hasLinearFloat}`,
        `glError=0x${glErr.toString(16)}`,
        `phi  min/max=${f.phiMin.toFixed(2)}/${f.phiMax.toFixed(2)}`,
        `vel  min/max=${f.velMin.toFixed(2)}/${f.velMax.toFixed(2)}`,
        `|C|  max=${f.memMax.toFixed(2)}`,
        `CLAMPED=${f.clampPct.toFixed(1)}%  <-- >0 = UNSTABLE`,
      ].join('\n');
    }

    if (showHud && now - hudT > 250) {
      hudT = now;
      const fps = governor.emaMs > 0 ? (1000 / governor.emaMs) : 0;
      hud.textContent =
        `${simW}×${simH}  ·  q${governor.quality}  ·  ${fps.toFixed(0)} fps ` +
        `·  ${N} substeps  (${governor.emaMs.toFixed(1)}ms / ${governor.targetMs.toFixed(1)}ms)`;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  console.info(
    `[field] step3 booted — sim + display running, linearFloat=${hasLinearFloat}, ` +
    `maxTex=${MAX_TEX}, sim=${simW}x${simH}, substeps=${substepsFor(quality)}`
  );
}

// Minimal HUD (top-left, stats) + a discoverable controls hint (bottom-left).
const hud = document.createElement('div');
hud.id = 'hud';
hud.style.cssText =
  'position:fixed;left:10px;top:10px;z-index:5;color:#8ef;' +
  'font:12px/1.4 ui-monospace,monospace;background:rgba(0,0,0,.45);' +
  'padding:4px 8px;border-radius:4px;pointer-events:none;white-space:nowrap;';
document.body.appendChild(hud);

// Opt-in debug panel — created (from boot) when the URL contains "debug" in its
// hash OR query. Prints device-specific numbers on screen (dpr, grid size, GL
// errors, live field ranges, and a CLAMPED% instability readout) so issues are
// readable off-device, esp. on mobile. Invisible without the ?debug flag.
// Created in boot() so the check runs after navigation settles (a module-load
// check saw the hash unset in some cases).
let dbg = null;
function maybeCreateDebug() {
  if (dbg) return;
  if (!/debug/.test(location.hash) && !/debug/.test(location.search)) return;
  dbg = document.createElement('pre');
  dbg.id = 'dbg';
  dbg.style.cssText =
    'position:fixed;left:10px;top:44px;z-index:8;color:#ffd;margin:0;' +
    'font:11px/1.35 ui-monospace,monospace;background:rgba(0,0,0,.75);' +
    'padding:6px 9px;border-radius:5px;pointer-events:none;white-space:pre;';
  document.body.appendChild(dbg);
}

const hint = document.createElement('div');
hint.id = 'hint';
hint.style.cssText =
  'position:fixed;left:10px;bottom:10px;z-index:5;color:#9ab;' +
  'font:12px/1.5 ui-monospace,monospace;background:rgba(0,0,0,.4);' +
  'padding:5px 9px;border-radius:4px;pointer-events:none;white-space:nowrap;';
hint.innerHTML =
  'drag&nbsp;stir&nbsp;·&nbsp;<b>space</b>&nbsp;reseed&nbsp;·&nbsp;' +
  '<b>[ ]</b>&nbsp;hue&nbsp;·&nbsp;<b>e/E</b>&nbsp;brightness&nbsp;·&nbsp;' +
  '<b>o/p</b>&nbsp;speed&nbsp;·&nbsp;<b>c</b>&nbsp;copy&nbsp;link&nbsp;·&nbsp;' +
  '<b>h</b>&nbsp;hide';
document.body.appendChild(hint);

// Persistent source link (bottom-right). Clickable on every device — it's not
// tied to the H toggle or hidden on touch, so anyone who finds the live demo can
// reach the code + desktop build.
const srcLink = document.createElement('a');
srcLink.id = 'src-link';
srcLink.href = 'https://github.com/cbeffd/p2pwm-field';
srcLink.target = '_blank';
srcLink.rel = 'noopener';
srcLink.textContent = 'source ↗';
srcLink.style.cssText =
  'position:fixed;right:10px;bottom:10px;z-index:5;color:#9ab;text-decoration:none;' +
  'font:12px/1.5 ui-monospace,monospace;background:rgba(0,0,0,.4);' +
  'padding:5px 9px;border-radius:4px;pointer-events:auto;';
document.body.appendChild(srcLink);

// Transient toast (e.g. "link copied"). Fades itself out.
const toastEl = document.createElement('div');
toastEl.style.cssText =
  'position:fixed;left:50%;bottom:48px;transform:translateX(-50%);z-index:6;' +
  'color:#dff;font:13px/1 ui-monospace,monospace;background:rgba(0,0,0,.7);' +
  'padding:8px 14px;border-radius:5px;pointer-events:none;opacity:0;' +
  'transition:opacity .25s;';
document.body.appendChild(toastEl);
let toastTimer = 0;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 1400);
}

// --- Touch control bar (touch / no-keyboard devices) ------------------------
// Phones/tablets have no keyboard, so mirror the curated controls as on-screen
// buttons. Detect touch robustly — coarse pointer OR a touch-capable device OR a
// narrow screen — since `pointer: coarse` alone misses some tablets/touch
// laptops. Desktop (mouse, wide) keeps the keyboard + hint line and no bar.
const isTouch =
  matchMedia('(pointer: coarse)').matches ||
  (navigator.maxTouchPoints || 0) > 0 ||
  'ontouchstart' in window ||
  matchMedia('(max-width: 768px)').matches;
// Built later (buildTouchBar), AFTER `actions` is defined — this block runs at
// module-eval time, before `actions`, so referencing it here would throw
// "Cannot access 'actions' before initialization".
let touchBar = null;
let chromeToggle = null;   // persistent show/hide button on touch (built with the bar)

// Construct the on-screen control bar. Hoisted (function decl) and called from
// boot once `actions` exists.
function buildTouchBar() {
  if (!isTouch || touchBar) return;
  // Drag-to-stir already works via touch; hide the keyboard hint line on touch
  // (its bindings don't apply) and show buttons instead. Also hide the corner
  // "source" link — the touch bar overlaps that corner, and it's mirrored as a
  // properly sized "source ↗" button below.
  hint.style.display = 'none';
  srcLink.style.display = 'none';

  touchBar = document.createElement('div');
  touchBar.id = 'touchbar';
  // Column: the res/fps HUD sits as its own row directly ABOVE the button row,
  // so on mobile the stats read just above the controls (no top-notch clip).
  touchBar.style.cssText =
    'position:fixed;left:0;right:0;bottom:0;z-index:7;display:flex;' +
    'flex-direction:column;align-items:center;gap:8px;' +
    'padding:10px 10px calc(10px + env(safe-area-inset-bottom));' +
    'background:linear-gradient(to top,rgba(0,0,0,.55),rgba(0,0,0,0));' +
    'font:14px/1 ui-monospace,monospace;';

  // Relocate the HUD into the bar (top row). Drop its fixed positioning; it now
  // flows as the first column item. Kept above the button row via DOM order.
  hud.style.position = 'static';
  hud.style.background = 'transparent';
  hud.style.padding = '0';
  touchBar.appendChild(hud);

  // Button row (the wrapping flex of controls lives in its own container so the
  // HUD row stays on its own line above it).
  const btnRow = document.createElement('div');
  btnRow.style.cssText =
    'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;align-items:center;';

  const buttons = [
    ['↻ new', actions.reseed],
    ['hue −', actions.hueDown], ['hue +', actions.hueUp],
    ['dim',   actions.brightDown], ['bright', actions.brightUp],
    ['slow',  actions.speedDown], ['fast',  actions.speedUp],
    ['⧉ link', actions.copyLink],
    ['source ↗', () => window.open('https://github.com/cbeffd/p2pwm-field', '_blank', 'noopener')],
  ];
  // Shared button factory — same look + tap sizing + no-fallthrough handling for
  // every on-screen control.
  const makeBtn = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText =
      'min-width:56px;min-height:44px;padding:0 12px;color:#cfe;' +
      'background:rgba(20,24,34,.85);border:1px solid rgba(140,170,200,.35);' +
      'border-radius:8px;font:inherit;-webkit-tap-highlight-color:transparent;' +
      'touch-action:manipulation;cursor:pointer;';
    // pointerdown + stopPropagation so tapping a control does NOT fall through to
    // the canvas and inject phi. preventDefault avoids the 300ms click delay.
    b.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      fn();
    });
    return b;
  };

  for (const [label, fn] of buttons) btnRow.appendChild(makeBtn(label, fn));
  touchBar.appendChild(btnRow);
  document.body.appendChild(touchBar);

  // Persistent show/hide toggle (bottom-right). Touch has no `h` key, so without
  // this the control bar can't be collapsed to see the whole field — and once
  // hidden the bar takes its own reveal control with it. This button lives
  // OUTSIDE the bar so it always stays tappable.
  chromeToggle = makeBtn('⚙', actions.toggleChrome);
  chromeToggle.setAttribute('aria-label', 'show/hide controls');
  chromeToggle.style.position = 'fixed';
  chromeToggle.style.right = 'calc(10px + env(safe-area-inset-right))';
  chromeToggle.style.top = 'calc(10px + env(safe-area-inset-top))';
  chromeToggle.style.zIndex = '8';   // above the bar (7)
  document.body.appendChild(chromeToggle);
}

// Show/hide chrome together (H key on desktop / ⚙ button on touch). The ⚙ toggle
// itself stays visible when hidden — it's the only way to bring the bar back on
// touch — and swaps its glyph to hint the current state.
function updateChrome() {
  hud.style.display = showHud ? '' : 'none';
  hint.style.display = (showHud && !isTouch) ? '' : 'none';
  if (touchBar) touchBar.style.display = showHud ? '' : 'none';
  if (chromeToggle) chromeToggle.textContent = showHud ? '⚙' : '☰';
}

// Just set the canvas drawing-buffer size to the current viewport. Safe to call
// anytime (no field dependency).
function sizeCanvas() {
  const v = viewportPx();
  canvas.width = v.w;
  canvas.height = v.h;
}

// Resize the FIELD to a new quality/aspect while PRESERVING its current state —
// blit the existing ping into the new-size buffer (GPU rescales; the sim is
// resolution-invariant so the look carries over) instead of reseeding. Used by
// the governor and by aspect changes, so neither flashes the field black.
function resizeField(q, asp) {
  if (!ping) { reallocField(q, asp); return; }   // nothing to preserve yet
  const oldPing = ping, oldPong = pong;
  const newQ = Math.max(256, q | 0);
  const { w: nw, h: nh } = sizeFor(newQ, asp);
  quality = newQ; aspect = asp; simW = nw; simH = nh;

  const np = makeFloatTarget(gl, nw, nh, hasLinearFloat);
  const ng = makeFloatTarget(gl, nw, nh, hasLinearFloat);
  // Blit old field -> new ping. NEAREST: blitting a float (RGBA32F) color buffer
  // with LINEAR is invalid on WebGL2 / raises INVALID_OPERATION on many drivers.
  // NEAREST is a fine rescale here — the sim smooths it out within a frame.
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, oldPing.fbo);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, np.fbo);
  gl.blitFramebuffer(0, 0, oldPing.w, oldPing.h, 0, 0, nw, nh,
                     gl.COLOR_BUFFER_BIT, gl.NEAREST);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);

  ping = np; pong = ng;
  gl.deleteTexture(oldPing.tex); gl.deleteFramebuffer(oldPing.fbo);
  gl.deleteTexture(oldPong.tex); gl.deleteFramebuffer(oldPong.fbo);
}

// Window/orientation resize: size the canvas; if the viewport aspect changed
// materially (rotation), resize the field to match — PRESERVING it (no reseed).
function onResize() {
  sizeCanvas();
  const a = canvas.width / canvas.height;
  if (Math.abs(a - aspect) / Math.max(a, aspect) > 0.02) {
    resizeField(quality, a);
  }
}

// --- Pointer -> field-space transform (mirrors ofApp::toField) ---------------
// Browser pointer events are top-left origin; the field (vUV) is bottom-left, so
// flip Y. Map the canvas 0..1 position onto the field grid, then undo the display
// zoom-crop about the field centre (zoom=1 => identity, but kept general).
function pointerToField(ev) {
  const r = canvas.getBoundingClientRect();
  const nx = (ev.clientX - r.left) / Math.max(1, r.width);   // 0..1 across
  const ny = (ev.clientY - r.top)  / Math.max(1, r.height);  // 0..1 down
  let fx = nx * simW;
  let fy = (1.0 - ny) * simH;                                 // flip Y
  const cx = 0.5 * simW, cy = 0.5 * simH;
  fx = cx + (fx - cx) / P.zoom;
  fy = cy + (fy - cy) / P.zoom;
  mouseField[0] = fx; mouseField[1] = fy;
}

// Pointer Events cover mouse + touch + pen uniformly. Capture so a drag that
// leaves the canvas keeps injecting until release.
canvas.addEventListener('pointerdown', (ev) => {
  canvas.setPointerCapture(ev.pointerId);
  mouseDown = true;
  pointerToField(ev);
});
canvas.addEventListener('pointermove', (ev) => {
  if (mouseDown || ev.pressure > 0 || ev.buttons) pointerToField(ev);
});
function endPointer() { mouseDown = false; mouseField[0] = mouseField[1] = -1e4; }
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

// --- Keyboard: reseed + a curated set of aesthetic tuners --------------------
// Web visitors won't discover hidden bindings, so a hint line lists them (H
// toggles both HUD and hint). Ranges keep the look in sane territory.
let showHud = true;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Shared control actions — keys AND the touch button bar call these, so the two
// input paths can never drift. Tuners persist() to keep the shareable URL live.
const actions = {
  reseed,                                                    // new field
  toggleChrome() { showHud = !showHud; updateChrome(); },
  copyLink,                                                  // copy shareable link
  hueDown()  { P.hueShift = (P.hueShift - 0.03 + 1) % 1; persist(); },
  hueUp()    { P.hueShift = (P.hueShift + 0.03) % 1;     persist(); },
  brightDown() { P.exposure = clamp(P.exposure - 0.1, 0.2, 6.0); persist(); },
  brightUp()   { P.exposure = clamp(P.exposure + 0.1, 0.2, 6.0); persist(); },
  speedDown()  { P.pulse = clamp(P.pulse - 0.05, 0.1, 2.0); persist(); },
  speedUp()    { P.pulse = clamp(P.pulse + 0.05, 0.1, 2.0); persist(); },
};

// Now that `actions` exists, build the touch control bar (no-op on desktop).
buildTouchBar();

addEventListener('keydown', (ev) => {
  switch (ev.key) {
    case ' ':  actions.reseed(); ev.preventDefault(); break;
    case 'h': case 'H': actions.toggleChrome(); break;
    case 'c': case 'C': actions.copyLink(); break;
    case '[': actions.hueDown(); break;
    case ']': actions.hueUp(); break;
    case 'e': actions.brightDown(); break;
    case 'E': actions.brightUp(); break;
    case 'o': actions.speedDown(); break;
    case 'p': actions.speedUp(); break;
    default: return;
  }
});

// Copy the current look's URL to the clipboard, with a brief toast.
async function copyLink() {
  persist();
  const url = location.href;
  try {
    await navigator.clipboard.writeText(url);
    toast('link copied');
  } catch {
    toast('copy failed — select the URL bar'); // clipboard blocked (insecure ctx)
  }
}

boot().catch((e) => {
  if (!banner.classList.contains('show')) {
    fail(`Startup failed: <code>${String(e.message || e)}</code>`);
  }
});
