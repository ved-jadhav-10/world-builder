import { buildWorld } from './world.js';
import { generateTerrain } from './terrain.js';
import { PALETTES } from './palettes.js';
import { Painter } from './painter.js';
import { drawInk, zoomBalance } from './ink.js';

const params = new URLSearchParams(location.search);
const num = (name, fallback) => {
  const v = parseFloat(params.get(name));
  return Number.isFinite(v) ? v : fallback;
};

const SHEET = { w: 2400, h: 1600 };
const SPOT = [1450, 880];
const PRESETS = {
  far: { zoom: null, cx: 1200, cy: 800 },
  middle: { zoom: 1.35, cx: SPOT[0], cy: SPOT[1] },
  near: { zoom: 2.8, cx: SPOT[0], cy: SPOT[1] },
};

const state = {
  cx: 1200,
  cy: 800,
  zoom: 0.6,
  ink: num('ink', 0.55),
  colour: num('colour', 0.72),
  pigments: PALETTES[params.get('pigments')] ? params.get('pigments') : 'classic',
  view: params.get('view') === '3d' ? '3d' : '2d',
  exag: num('exag', 1.6),
  sun: num('sun', 0),
  tilt: num('tilt', 58),
  rot: num('rot', 0),
};

const stage = document.getElementById('stage');
const glCanvas = document.getElementById('gl');
const ui = document.getElementById('ui');
const statusEl = document.getElementById('status');
if (params.get('ui') === '0') ui.hidden = true;

function fitZoom() {
  return Math.min(stage.clientWidth / SHEET.w, stage.clientHeight / SHEET.h) * 0.97;
}

function applyZoomParam() {
  const raw = params.get('zoom');
  const preset = PRESETS[raw];
  if (preset) {
    state.zoom = preset.zoom ?? fitZoom();
    state.cx = preset.cx;
    state.cy = preset.cy;
  } else {
    state.zoom = Number.isFinite(parseFloat(raw)) ? parseFloat(raw) : fitZoom();
    state.cx = 1200;
    state.cy = 800;
  }
  state.cx = num('cx', state.cx);
  state.cy = num('cy', state.cy);
}

let world;
let terrain;
let painter;
let view3d = null;
let rendering = false;
let dirty = true;
const overlay = document.createElement('canvas');
const octx = overlay.getContext('2d');

function setStatus(text) {
  statusEl.textContent = text;
}

async function loadFonts() {
  const faces = ["500 20px 'EB Garamond'", "600 20px 'EB Garamond'", "400 20px 'EB Garamond'", "italic 400 20px 'EB Garamond'", "italic 500 20px 'EB Garamond'"];
  await Promise.all(faces.map((f) => document.fonts.load(f, 'AaVeshKaldor')));
}

function size2d() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(2, Math.round(stage.clientWidth * dpr));
  const h = Math.max(2, Math.round(stage.clientHeight * dpr));
  return { dpr, w, h };
}

function render2d() {
  const { dpr, w, h } = size2d();
  if (glCanvas.width !== w || glCanvas.height !== h) {
    glCanvas.width = w;
    glCanvas.height = h;
    overlay.width = w;
    overlay.height = h;
  }
  const palette = PALETTES[state.pigments];
  painter.setPalette(palette);
  const z = state.zoom * dpr;
  const balance = zoomBalance(state.zoom);
  const v = { width: w, height: h, cx: state.cx, cy: state.cy, zoom: z, s: dpr };
  drawInk(octx, v, { terrain, world, pal: palette, ink: state.ink, colour: state.colour, bake: false });
  painter.uploadInk(overlay);
  painter.setView({
    width: w,
    height: h,
    cx: state.cx,
    cy: state.cy,
    zoom: z,
    ink: state.ink,
    colour: state.colour,
    detail: balance.detail,
    relief: balance.relief,
    baseRelief: 1,
    sunAz: (state.sun * Math.PI) / 180,
  });
  painter.draw();
}

async function frame() {
  if (rendering) return;
  rendering = true;
  while (dirty) {
    dirty = false;
    if (state.view === '2d') render2d();
    else if (view3d) await view3d.refresh(state);
  }
  rendering = false;
  window.__ready = true;
}

function invalidate() {
  window.__ready = false;
  dirty = true;
  requestAnimationFrame(frame);
}

function clampView() {
  state.zoom = Math.min(8, Math.max(0.3, state.zoom));
  state.cx = Math.min(SHEET.w, Math.max(0, state.cx));
  state.cy = Math.min(SHEET.h, Math.max(0, state.cy));
}

function syncUi() {
  for (const b of document.querySelectorAll('[data-view]')) b.classList.toggle('on', b.dataset.view === state.view);
  document.getElementById('ink').value = state.ink;
  document.getElementById('colour').value = state.colour;
  document.getElementById('pigments').value = state.pigments;
  document.getElementById('exag').value = state.exag;
  document.getElementById('sun').value = state.sun;
  document.getElementById('row3d').hidden = state.view !== '3d';
  document.body.dataset.pal = state.pigments;
  document.body.classList.toggle('night', PALETTES[state.pigments].night);
}

async function setView(mode) {
  state.view = mode;
  syncUi();
  if (mode === '3d') {
    glCanvas.hidden = true;
    setStatus('Painting the terrain for 3D...');
    if (!view3d) {
      const { View3D } = await import('./view3d.js');
      view3d = new View3D(document.getElementById('three'), terrain, world, {
        onChange: () => invalidate3d(),
      });
    }
    document.getElementById('three').hidden = false;
    await view3d.show(state);
    setStatus('');
    window.__ready = true;
  } else {
    if (view3d) {
      const t = view3d.getView();
      state.cx = t.cx;
      state.cy = t.cy;
      state.zoom = t.zoom;
      document.getElementById('three').hidden = true;
    }
    glCanvas.hidden = false;
    invalidate();
  }
}

function invalidate3d() {
  if (view3d) view3d.renderSoon();
}

function wire() {
  for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => setView(b.dataset.view));
  for (const b of document.querySelectorAll('[data-zoom]')) {
    b.addEventListener('click', () => {
      const p = PRESETS[b.dataset.zoom];
      state.zoom = p.zoom ?? fitZoom();
      state.cx = p.cx;
      state.cy = p.cy;
      if (state.view === '3d' && view3d) view3d.setView(state, true);
      else invalidate();
    });
  }
  const onInk = (e) => {
    state[e.target.id] = parseFloat(e.target.value);
    if (state.view === '3d' && view3d) view3d.queueRebake(state);
    else invalidate();
  };
  document.getElementById('ink').addEventListener('input', onInk);
  document.getElementById('colour').addEventListener('input', onInk);
  document.getElementById('pigments').addEventListener('change', (e) => {
    state.pigments = e.target.value;
    syncUi();
    if (state.view === '3d' && view3d) view3d.queueRebake(state);
    else invalidate();
  });
  document.getElementById('exag').addEventListener('input', (e) => {
    state.exag = parseFloat(e.target.value);
    if (view3d) view3d.setExaggeration(state.exag);
  });
  document.getElementById('sun').addEventListener('input', (e) => {
    state.sun = parseFloat(e.target.value);
    if (view3d) view3d.setSun(state.sun);
    if (state.view === '2d') invalidate();
  });

  // Free pan and zoom in 2D.
  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    if (state.view !== '2d' || e.target.closest('#ui')) return;
    drag = { x: e.clientX, y: e.clientY, cx: state.cx, cy: state.cy };
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    state.cx = drag.cx - (e.clientX - drag.x) / state.zoom;
    state.cy = drag.cy - (e.clientY - drag.y) / state.zoom;
    clampView();
    invalidate();
  });
  stage.addEventListener('pointerup', () => (drag = null));
  stage.addEventListener(
    'wheel',
    (e) => {
      if (state.view !== '2d') return;
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const mx = e.clientX - rect.left - rect.width / 2;
      const my = e.clientY - rect.top - rect.height / 2;
      const before = [state.cx + mx / state.zoom, state.cy + my / state.zoom];
      state.zoom *= Math.exp(-e.deltaY * 0.0016);
      clampView();
      state.cx = before[0] - mx / state.zoom;
      state.cy = before[1] - my / state.zoom;
      clampView();
      invalidate();
    },
    { passive: false },
  );
  window.addEventListener('resize', () => {
    if (state.view === '2d') invalidate();
    else if (view3d) view3d.resize();
  });
}

async function main() {
  setStatus('Laying out the world...');
  await loadFonts();
  world = buildWorld();
  const t0 = performance.now();
  terrain = generateTerrain(world);
  window.__terrainMs = Math.round(performance.now() - t0);
  painter = new Painter(glCanvas, terrain);
  applyZoomParam();
  clampView();
  syncUi();
  wire();
  window.__state = state;
  window.__map = { terrain, world };
  setStatus('');
  if (state.view === '3d') await setView('3d');
  else {
    invalidate();
  }
}

main().catch((e) => {
  console.error(e);
  setStatus(`Failed: ${e.message}`);
  window.__error = String(e.stack || e);
});
