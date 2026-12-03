/*
 * The 3D view: the same painted sheet laid over its own height field and lit by a sun. The whole
 * sheet is baked once into a big texture (ink layer + the watercolour shader with the broad relief
 * switched off, because here the lights model it), then draped over a displaced plane. Render on
 * demand: a frame is drawn only when something changed or while the camera is still coasting.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Painter } from './painter.js';
import { drawInk, labelItems, stampIcon } from './ink.js';
import { PALETTES } from './palettes.js';
import { GW, GH, CELL } from './terrain.js';

const SHEET_W = 2400;
const SHEET_H = 1600;
const HEIGHT_UNITS = 70; // world units of rise for a height of 1.0, before the exaggeration slider
const FOV = 32;
const FRAME = 1.15; // a perspective view of a tilted sheet needs more room than the flat 2D one
const DEG = Math.PI / 180;
const SEGS_X = GW / 2;
const SEGS_Y = GH / 2;

// Which labels carry a stamp in 3D, and how big (css px, before the zoom scale).
const STAMPS = {
  Vesh: ['city', 21],
  Saltmere: ['town', 18],
  'Tide Guild': ['hall', 14],
  'The Gilded Eel': ['inn', 12],
  'Lamp Rock': ['lighthouse', 18],
  'The Heron, sunk': ['wreck', 14],
};
const titleCase = (t) => t.toLowerCase().replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase());
const cssRgb = (c, a = 1) => `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a})`;
const mix3 = (a, b, t) => a.map((v, i) => v * (1 - t) + b[i] * t);

const bakeKey = (s) => [s.ink, s.colour, s.pigments, s.sun].join('|');

export class View3D {
  constructor(container, terrain, world, { onChange } = {}) {
    this.container = container;
    // The host div has no size of its own; make it fill the stage so the canvas can measure it.
    container.style.position = 'absolute';
    container.style.inset = '0';
    this.terrain = terrain;
    this.world = world;
    this.onChange = onChange;
    this.exag = 1.6;
    this.sunDeg = 0;
    this.raf = 0;
    this.needs = false;
    this.anim = null;
    this.bakeToken = 0;
    this.bakeTimer = 0;
    this.baking = null;
    this.pendingBake = null;
    this.painter = null;
    this.texture = null;
    this.ready = false;
  }

  // ------------------------------------------------------------------------------- set up

  init(state) {
    const w = Math.max(2, this.container.clientWidth);
    const h = Math.max(2, this.container.clientHeight);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(renderer.domElement);
    this.renderer = renderer;
    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(w, h);
    this.labelRenderer.domElement.className = 'lbl3d-layer';
    this.container.appendChild(this.labelRenderer.domElement);

    const scene = new THREE.Scene();
    this.scene = scene;
    this.camera = new THREE.PerspectiveCamera(FOV, w / h, 20, 40000);

    // Lights. Flat ground in the sun comes out at about the colour that was painted.
    this.hemi = new THREE.HemisphereLight(0xffffff, 0xcfc6b2, 1.6);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff7ea, 2.55);
    this.sun.castShadow = true;
    const sc = this.sun.shadow.camera;
    sc.left = -1700;
    sc.right = 1700;
    sc.top = 1300;
    sc.bottom = -1300;
    sc.near = 100;
    sc.far = 7000;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 1.2;
    this.sun.shadow.radius = 4;
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.buildGround();
    this.buildLabels();

    const controls = new OrbitControls(this.camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = false;
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = 75 * DEG;
    controls.minDistance = 90;
    controls.maxDistance = 6500;
    controls.zoomSpeed = 0.9;
    controls.addEventListener('change', () => {
      this.clampTarget();
      if (this.onChange) this.onChange();
      else this.renderSoon();
    });
    this.controls = controls;
    this.maxAniso = renderer.capabilities.getMaxAnisotropy();
    this.maxTex = renderer.capabilities.maxTextureSize;
    this.applySun();
    this.applyTheme(state);
  }

  buildGround() {
    const { terrain } = this;
    const geo = new THREE.PlaneGeometry(SHEET_W, SHEET_H, SEGS_X, SEGS_Y);
    geo.rotateX(-Math.PI / 2); // local +y -> world -z, so the top of the picture is north
    const pos = geo.attributes.position;
    const nor = geo.attributes.normal;
    const e = CELL * 3;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + SHEET_W / 2;
      const y = pos.getZ(i) + SHEET_H / 2;
      // A small gaussian footprint (3x3, 3 units apart) so the ridged noise doesn't turn into spikes.
      let h = 0;
      for (let oy = -1; oy <= 1; oy++)
        for (let ox = -1; ox <= 1; ox++) h += terrain.heightAt(x + ox * 3, y + oy * 3) * (ox ? 1 : 2) * (oy ? 1 : 2);
      h /= 16;
      pos.setY(i, h * HEIGHT_UNITS);
      // Normals from the full-resolution field: smoother than the mesh's own facets.
      const dx = ((terrain.heightAt(x + e, y) - terrain.heightAt(x - e, y)) / (2 * e)) * HEIGHT_UNITS;
      const dy = ((terrain.heightAt(x, y + e) - terrain.heightAt(x, y - e)) / (2 * e)) * HEIGHT_UNITS;
      const l = Math.hypot(dx, dy, 1);
      nor.setXYZ(i, -dx / l, 1 / l, -dy / l);
    }
    pos.needsUpdate = true;
    nor.needsUpdate = true;
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    this.material = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, color: 0xffffff });
    const ground = new THREE.Mesh(geo, this.material);
    ground.castShadow = true;
    ground.receiveShadow = true;
    ground.scale.y = this.exag;
    this.ground = ground;
    this.scene.add(ground);

    // A thin slab of paper under the sheet so its edge reads as an edge.
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(SHEET_W, 14, SHEET_H),
      new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, color: 0xcdb98c }),
    );
    slab.position.y = -7.2;
    slab.receiveShadow = true;
    this.slab = slab;
    this.scene.add(slab);
  }

  // ------------------------------------------------------------------------------- place names

  /** Town, region and island names as screen-space labels sitting on the terrain (the sea names are baked). */
  buildLabels() {
    this.labels = [];
    for (const item of labelItems(this.world)) {
      if (item.kind === 'road') continue;
      if (item.curve && item.kind === 'water') continue; // lettered along a curve in the bake
      const at = item.curve ? item.curve[1] : item.at;
      if (!at) continue;
      const stamp = STAMPS[item.text];
      const el = document.createElement('div');
      el.className = `pl3d ${item.kind}`;
      let img = null;
      if (stamp) {
        img = document.createElement('img');
        img.alt = '';
        img.draggable = false;
        el.appendChild(img);
      }
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = item.kind === 'range' ? titleCase(item.text) : item.kind === 'island' ? item.text : item.text;
      el.appendChild(t);
      const obj = new CSS2DObject(el);
      this.scene.add(obj);
      const lift = stamp ? 1.5 : item.kind === 'range' ? 16 : 10;
      this.labels.push({ item, el, img, obj, at, stamp, lift, minZ: item.minZ || 0 });
    }
    this.updateLabelHeights();
  }

  updateLabelHeights() {
    if (!this.labels) return;
    for (const L of this.labels) {
      const h = this.terrain.heightAt(L.at[0], L.at[1]);
      L.obj.position.set(L.at[0] - SHEET_W / 2, h * HEIGHT_UNITS * this.exag + L.lift, L.at[1] - SHEET_H / 2);
    }
  }

  /** Colours for the lettering and fresh town stamps for the current pigments and ink. */
  refreshLabels(state) {
    if (!this.labels) return;
    const pal = PALETTES[state.pigments] || PALETTES.classic;
    const st = this.container.style;
    st.setProperty('--lbl-ink', cssRgb(pal.ink));
    st.setProperty('--lbl-rubric', cssRgb(mix3(pal.ink, pal.rubric, pal.night ? 0.3 : 0.3)));
    st.setProperty('--lbl-water', cssRgb(pal.waterInk));
    st.setProperty('--lbl-halo', cssRgb(pal.paper, 0.9));
    for (const L of this.labels) {
      if (!L.stamp) continue;
      const icon = stampIcon(L.stamp[0], L.stamp[1], pal, state.ink, state.colour);
      L.img.src = icon.url;
      L.img.style.width = `calc(${icon.w}px * var(--ls))`;
      L.img.style.height = `calc(${icon.h}px * var(--ls))`;
      L.img.style.bottom = `calc(${-(icon.h - icon.foot)}px * var(--ls))`;
      // The name goes under the foot of the stamp.
    }
  }

  /**
   * Hides the labels the terrain stands in front of (the line from the camera to the label is
   * walked over the height field), and those that belong to a closer zoom. Throttled by the caller.
   */
  updateLabelVisibility() {
    if (!this.labels) return;
    const cam = this.camera.position;
    const zoom = this.getView().zoom;
    const ex = this.exag;
    const N = 60;
    for (const L of this.labels) {
      let show = zoom >= L.minZ * 0.7;
      if (show) {
        const p = L.obj.position;
        const py = p.y + 7;
        for (let i = 1; i <= N; i++) {
          const t = (i / N) * 0.97;
          const x = cam.x + (p.x - cam.x) * t;
          const y = cam.y + (py - cam.y) * t;
          const z = cam.z + (p.z - cam.z) * t;
          if (y < this.terrain.heightAt(x + SHEET_W / 2, z + SHEET_H / 2) * HEIGHT_UNITS * ex - 0.6) {
            show = false;
            break;
          }
        }
      }
      L.shown = show;
    }
    // Where two names would sit on top of each other, the more important one keeps the place.
    const taken = [];
    const order = this.labels.slice().sort((a, b) => (b.item.prio || 0) - (a.item.prio || 0));
    for (const L of order) {
      if (!L.shown) continue;
      let x0 = 1e9;
      let y0 = 1e9;
      let x1 = -1e9;
      let y1 = -1e9;
      for (const node of L.el.children) {
        const r = node.getBoundingClientRect();
        if (!r.width) continue;
        x0 = Math.min(x0, r.left);
        y0 = Math.min(y0, r.top);
        x1 = Math.max(x1, r.right);
        y1 = Math.max(y1, r.bottom);
      }
      if (x1 < x0) continue;
      const box = [x0 - 3, y0 - 2, x1 + 3, y1 + 2];
      if (taken.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1])) L.shown = false;
      else taken.push(box);
    }
    for (const L of this.labels) L.el.classList.toggle('gone', !L.shown);
  }

  /** Drawn every frame (cheap): the labels follow the camera; the hidden-by-terrain test runs a few times a second. */
  renderLabels() {
    if (!this.labelRenderer) return;
    const zoom = this.getView().zoom;
    const ls = Math.min(1.5, Math.max(0.85, 0.8 + 0.32 * Math.log2(1 + zoom * 1.2)));
    const key = ls.toFixed(2);
    if (key !== this.lsKey) {
      this.lsKey = key;
      this.container.style.setProperty('--ls', key);
    }
    this.labelRenderer.render(this.scene, this.camera);
    const now = performance.now();
    if (now - (this.occAt || 0) > 140) {
      this.occAt = now;
      this.updateLabelVisibility();
    } else if (!this.occTimer) {
      this.occTimer = setTimeout(() => {
        this.occTimer = 0;
        this.occAt = performance.now();
        this.updateLabelVisibility();
      }, 150);
    }
  }

  applyTheme(state) {
    const pal = PALETTES[state.pigments] || PALETTES.classic;
    const css = getComputedStyle(document.body).getPropertyValue('--paper').trim();
    const bg = new THREE.Color();
    if (pal.night) bg.setRGB(pal.paper[0], pal.paper[1], pal.paper[2], THREE.SRGBColorSpace);
    else bg.set(css || '#f1ead8');
    this.scene.background = bg;
    this.scene.fog = new THREE.Fog(bg, 3200, 9000);
    const edge = new THREE.Color().setRGB(pal.paperEdge[0], pal.paperEdge[1], pal.paperEdge[2], THREE.SRGBColorSpace);
    this.slab.material.color.copy(edge).multiplyScalar(pal.night ? 0.8 : 0.95);
    if (pal.night) {
      this.hemi.color.set(0xdfe6ff);
      this.hemi.groundColor.set(0x8d95b0);
      this.sun.color.set(0xeef0ff);
    } else {
      this.hemi.color.set(0xffffff);
      this.hemi.groundColor.set(0xcfc6b2);
      this.sun.color.set(0xfff7ea);
    }
  }

  applySun() {
    // Matches the painter: (-0.56, -0.56, 0.62) in map coordinates (x east, y south), turned by sunAz.
    const a = this.sunDeg * DEG;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const lx = -0.56 * ca + 0.56 * sa;
    const ly = -0.56 * sa - 0.56 * ca;
    const lz = 0.62;
    const dir = new THREE.Vector3(lx, lz, ly).normalize();
    this.sun.position.copy(dir).multiplyScalar(3600);
    this.sun.target.position.set(0, 0, 0);
  }

  // ------------------------------------------------------------------------------- the bake

  async bake(state) {
    const token = ++this.bakeToken;
    this.bakeKey = bakeKey(state);
    const width = Math.min(4096, this.maxTex);
    const height = Math.round((width * SHEET_H) / SHEET_W);
    const scale = width / SHEET_W;
    const pal = PALETTES[state.pigments] || PALETTES.classic;

    if (!this.inkCanvas) {
      this.inkCanvas = document.createElement('canvas');
      this.washCanvas = document.createElement('canvas');
    }
    if (this.inkCanvas.width !== width) {
      this.inkCanvas.width = this.washCanvas.width = width;
      this.inkCanvas.height = this.washCanvas.height = height;
    }
    const ctx = this.inkCanvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    // Lines and lettering are drawn heavier than on screen: the sheet is minified in 3D.
    const view = { width, height, cx: SHEET_W / 2, cy: SHEET_H / 2, zoom: scale, s: 1.9 };
    drawInk(ctx, view, { terrain: this.terrain, world: this.world, pal, ink: state.ink, colour: state.colour, bake: true });

    if (!this.painter) this.painter = new Painter(this.washCanvas, this.terrain, { preserve: true });
    const p = this.painter;
    p.setPalette(pal);
    p.uploadInk(this.inkCanvas);
    p.setView({
      width,
      height,
      cx: SHEET_W / 2,
      cy: SHEET_H / 2,
      zoom: scale,
      ink: state.ink,
      colour: state.colour,
      detail: 0.4,
      relief: 0.85,
      baseRelief: 0,
      sunAz: (state.sun * Math.PI) / 180,
    });
    await p.drawTiled(1024);
    if (token !== this.bakeToken) return;
    // Copy into a plain 2D canvas: three re-uploads a WebGL canvas as stale content on later bakes.
    if (!this.texCanvas) this.texCanvas = document.createElement('canvas');
    this.texCanvas.width = width;
    this.texCanvas.height = height;
    this.texCanvas.getContext('2d').drawImage(this.washCanvas, 0, 0);

    if (!this.texture) {
      const tex = new THREE.CanvasTexture(this.texCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.maxAniso;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      this.texture = tex;
      this.material.map = tex;
      this.material.needsUpdate = true;
    }
    this.texture.needsUpdate = true;
    this.refreshLabels(state);
  }

  /** Bake, and if another change came in while it was running, bake again with the latest state. */
  async rebake(state) {
    if (this.baking) {
      this.pendingBake = state;
      return this.baking;
    }
    this.baking = (async () => {
      let next = state;
      while (next) {
        this.pendingBake = null;
        await this.bake(next);
        this.applyTheme(next);
        this.renderNow();
        next = this.pendingBake;
      }
    })();
    try {
      await this.baking;
    } finally {
      this.baking = null;
    }
  }

  queueRebake(state) {
    clearTimeout(this.bakeTimer);
    this.bakeTimer = setTimeout(() => this.rebake(state), 150);
  }

  // ------------------------------------------------------------------------------- camera

  frameDistance(zoom) {
    const h = Math.max(2, this.container.clientHeight);
    return (h * FRAME) / (2 * Math.max(0.05, zoom) * Math.tan((FOV * DEG) / 2));
  }

  clampTarget() {
    const t = this.controls.target;
    t.x = Math.min(SHEET_W / 2, Math.max(-SHEET_W / 2, t.x));
    t.z = Math.min(SHEET_H / 2, Math.max(-SHEET_H / 2, t.z));
    t.y = 0;
  }

  /** Put the camera at the given angles (degrees from vertical / around), distance and target. */
  place(target, dist, polar, azimuth) {
    const p = polar * DEG;
    const a = azimuth * DEG;
    this.controls.target.copy(target);
    this.camera.position.set(
      target.x + dist * Math.sin(p) * Math.sin(a),
      target.y + dist * Math.cos(p),
      target.z + dist * Math.sin(p) * Math.cos(a),
    );
    this.camera.lookAt(target);
    this.controls.update();
  }

  getView() {
    if (!this.controls) return { cx: SHEET_W / 2, cy: SHEET_H / 2, zoom: 0.6 };
    const t = this.controls.target;
    const dist = this.camera.position.distanceTo(t);
    const h = Math.max(2, this.container.clientHeight);
    return {
      cx: t.x + SHEET_W / 2,
      cy: t.z + SHEET_H / 2,
      zoom: (h * FRAME) / (2 * dist * Math.tan((FOV * DEG) / 2)),
    };
  }

  /** Move the camera to look at state's centre from state's zoom, keeping the current angles. */
  setView(state, animate) {
    const target = new THREE.Vector3(state.cx - SHEET_W / 2, 0, state.cy - SHEET_H / 2);
    const dist = Math.min(this.controls.maxDistance, Math.max(this.controls.minDistance, this.frameDistance(state.zoom)));
    if (!animate) {
      this.anim = null;
      const off = this.camera.position.clone().sub(this.controls.target).normalize().multiplyScalar(dist);
      this.controls.target.copy(target);
      this.camera.position.copy(target).add(off);
      this.controls.update();
      this.renderSoon();
      return;
    }
    const from = {
      target: this.controls.target.clone(),
      dist: this.camera.position.distanceTo(this.controls.target),
      dir: this.camera.position.clone().sub(this.controls.target).normalize(),
      t0: performance.now(),
    };
    this.anim = { from, target, dist };
    const step = () => {
      const a = this.anim;
      if (!a) return;
      const k = Math.min(1, (performance.now() - a.from.t0) / 700);
      const e = k * k * (3 - 2 * k);
      const tg = a.from.target.clone().lerp(a.target, e);
      // Interpolate the distance in log space so a long zoom feels even.
      const d = Math.exp(Math.log(a.from.dist) * (1 - e) + Math.log(a.dist) * e);
      this.controls.target.copy(tg);
      this.camera.position.copy(tg).addScaledVector(a.from.dir, d);
      this.controls.update();
      this.renderSoon();
      if (k < 1) requestAnimationFrame(step);
      else this.anim = null;
    };
    requestAnimationFrame(step);
  }

  setExaggeration(x) {
    this.exag = x;
    if (this.ground) this.ground.scale.y = x;
    this.updateLabelHeights();
    this.renderSoon();
  }

  setSun(deg) {
    this.sunDeg = deg;
    if (this.sun) {
      this.applySun();
      this.renderSoon();
    }
  }

  // ------------------------------------------------------------------------------- frames

  renderNow() {
    if (!this.renderer) return;
    this.renderer.render(this.scene, this.camera);
    this.renderLabels();
  }

  renderSoon() {
    this.needs = true;
    if (this.raf || !this.renderer) return;
    this.raf = requestAnimationFrame(() => this.tick());
  }

  tick() {
    this.raf = 0;
    const moved = this.controls.update();
    if (moved || this.needs) {
      this.needs = false;
      this.renderNow();
    }
    if (moved) this.renderSoon();
  }

  resize() {
    if (!this.renderer) return;
    const w = Math.max(2, this.container.clientWidth);
    const h = Math.max(2, this.container.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    if (this.labelRenderer) this.labelRenderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderSoon();
  }

  // ------------------------------------------------------------------------------- interface

  async show(state) {
    if (!this.renderer) {
      this.init(state);
      this.sunDeg = state.sun;
      this.exag = state.exag;
      this.ground.scale.y = this.exag;
      this.updateLabelHeights();
      this.applySun();
      const target = new THREE.Vector3(state.cx - SHEET_W / 2, 0, state.cy - SHEET_H / 2);
      const dist = Math.min(this.controls.maxDistance, Math.max(this.controls.minDistance, this.frameDistance(state.zoom)));
      this.place(target, dist, state.tilt, state.rot);
      await this.rebake(state);
    } else {
      this.resize();
      this.setView(state, false);
      this.setExaggeration(state.exag);
      this.setSun(state.sun);
      if (this.bakeKey !== bakeKey(state)) await this.rebake(state);
      await this.refresh(state);
    }
    this.ready = true;
    this.renderNow();
    // Let the frame reach the screen before the caller reports ready.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  /** Called when something changed that needs a frame (main.js awaits it). */
  async refresh(state) {
    if (!this.renderer) return this.show(state);
    this.applyTheme(state);
    this.renderNow();
  }
}
