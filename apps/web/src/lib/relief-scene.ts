import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import type { EntityType, HeightRaster, MapFeature } from '@atlas/shared';
import {
  linePositions,
  planFeatures,
  type PlannedAnchor,
  type PlannedLine,
} from './relief-features';
import {
  buildTerrain,
  isOccluded,
  mapExtent,
  sunDirection,
  type TerrainGrid,
} from './relief-geometry';
import { LINE_WEIGHT, pinElement, resolveStyle, textLabelElement } from './map-style';

/*
 * The three.js side of the 3D relief view: a sheet of the map's picture draped over its height
 * field, lit by a sun, with the map's pins and lines on it. It draws a frame only when something
 * changed or the camera is still coasting. Built from the look prototype's 3D view.
 */

const DEG = Math.PI / 180;
const FOV = 32;
const MAX_TILT = 75 * DEG;
/** How far above the ground lines and markers sit, in scene units. */
const LINE_LIFT = 1.4;
const PIN_LIFT = 3.5;
const STOP_LIFT = 2;
const LIGHT_DISTANCE = 2400;
/** How much of the canvas the sheet fills, across or down, in the starting view. */
const FIT_FILL = 0.9;

export interface ViewSettings {
  typeById: Map<string, EntityType>;
  selectedId: string | null;
}

interface LineRecord {
  planned: PlannedLine;
  line: Line2;
  halo: Line2 | null;
  buffer: Float32Array;
}

interface MarkerRecord {
  planned: PlannedAnchor;
  object: CSS2DObject;
  outer: HTMLElement;
  lift: number;
  hidden: boolean;
}

export interface SceneCallbacks {
  onSelect: (featureId: string) => void;
  /** Fired once, after the first frame with the terrain is on screen. */
  onFirstFrame?: (ms: number) => void;
}

/** Can this browser make a WebGL context at all? */
export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    const ok = !!context;
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    return ok;
  } catch {
    return false;
  }
}

function lineDash(style: MapFeature['lineStyle'], weight: number) {
  if (style === 'dashed') return { dashSize: weight * 2.5 + 4, gapSize: weight * 2 + 3 };
  if (style === 'dotted') return { dashSize: weight * 0.7 + 0.3, gapSize: weight * 2 + 3 };
  return null;
}

export class ReliefScene {
  readonly maxTextureSize: number;
  private readonly stage: HTMLElement;
  private readonly callbacks: SceneCallbacks;
  private readonly mapWidth: number;
  private readonly mapHeight: number;
  private readonly extent: { width: number; depth: number; long: number };
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labels: CSS2DRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 5, 12000);
  private readonly controls: OrbitControls;
  private readonly hemisphere = new THREE.HemisphereLight(0xffffff, 0xcfc6b2, 1.6);
  private readonly sun = new THREE.DirectionalLight(0xfff7ea, 2.55);
  private readonly slab: THREE.Mesh;
  private readonly featureGroup = new THREE.Group();
  private readonly startedAt = performance.now();
  private readonly resolution = new THREE.Vector2(1, 1);

  private ground: THREE.Mesh | null = null;
  private grid: TerrainGrid | null = null;
  /** The highest ground at exaggeration 1. */
  private tallest = 0;
  private texture: THREE.CanvasTexture | null = null;
  private exaggeration = 1;
  private lines: LineRecord[] = [];
  private markers: MarkerRecord[] = [];
  private features: readonly MapFeature[] = [];
  private byId = new Map<string, MapFeature>();
  private view: ViewSettings = { typeById: new Map(), selectedId: null };
  private frame = 0;
  /** How far the camera is when the whole sheet fits; items "show from" a zoom count from it. */
  private homeDistance = 1;
  /** True while the camera is still where resetView put it, so a resize may frame it again. */
  private atHome = false;
  private needsRender = false;
  private animation: { stop: () => void } | null = null;
  private occlusionTimer = 0;
  private lastOcclusion = 0;
  private reportedFirstFrame = false;
  private disposed = false;
  private pointerStart: { x: number; y: number; target: EventTarget | null; at: number } | null =
    null;

  constructor(
    stage: HTMLElement,
    map: { width: number; height: number },
    callbacks: SceneCallbacks,
  ) {
    this.stage = stage;
    this.callbacks = callbacks;
    this.mapWidth = map.width;
    this.mapHeight = map.height;
    this.extent = mapExtent(map.width, map.height);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
    stage.appendChild(renderer.domElement);
    this.renderer = renderer;
    this.maxTextureSize = renderer.capabilities.maxTextureSize;

    this.labels = new CSS2DRenderer();
    const labelLayer = this.labels.domElement;
    labelLayer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;';
    stage.appendChild(labelLayer);

    this.scene.add(this.hemisphere);
    this.sun.castShadow = true;
    const half = Math.hypot(this.extent.width, this.extent.depth) / 2 + 20;
    const shadowCamera = this.sun.shadow.camera;
    shadowCamera.left = -half;
    shadowCamera.right = half;
    shadowCamera.top = half;
    shadowCamera.bottom = -half;
    shadowCamera.near = 100;
    shadowCamera.far = LIGHT_DISTANCE * 2;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.7;
    this.sun.shadow.radius = 4;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(this.featureGroup);

    // A thin slab of paper under the sheet, so its edge reads as an edge.
    this.slab = new THREE.Mesh(
      new THREE.BoxGeometry(this.extent.width, 6, this.extent.depth),
      new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }),
    );
    this.slab.position.y = -4;
    this.slab.receiveShadow = true;
    this.scene.add(this.slab);
    this.setTheme();
    this.setSun(0);

    const controls = new OrbitControls(this.camera, stage);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = false;
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = MAX_TILT;
    controls.minDistance = 40;
    controls.maxDistance = this.extent.long * 2.6;
    controls.zoomSpeed = 0.9;
    controls.addEventListener('start', () => {
      this.atHome = false;
    });
    controls.addEventListener('change', () => {
      this.clampTarget();
      this.requestRender();
    });
    this.controls = controls;

    stage.addEventListener('pointerdown', this.onPointerDown);
    stage.addEventListener('pointerup', this.onPointerUp);
    this.resize();
    this.resetView(false);
  }

  // ---------------------------------------------------------------- the ground

  /** Builds (or rebuilds) the ground from a height field. */
  setTerrain(raster: HeightRaster, seaLevel: number): void {
    const grid = buildTerrain(raster, {
      width: this.extent.width,
      depth: this.extent.depth,
      seaLevel,
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(grid.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(grid.normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(grid.uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(grid.indices, 1));
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();

    const first = !this.ground;
    if (this.ground) {
      this.ground.geometry.dispose();
      this.ground.geometry = geometry;
    } else {
      const material = new THREE.MeshStandardMaterial({
        roughness: 1,
        metalness: 0,
        // Until the picture arrives the land is plain paper.
        color: 0xe6dcc3,
      });
      const ground = new THREE.Mesh(geometry, material);
      ground.castShadow = true;
      ground.receiveShadow = true;
      this.ground = ground;
      this.scene.add(ground);
    }
    this.ground.scale.y = this.exaggeration;
    this.grid = grid;
    this.tallest = 0;
    for (const h of grid.heights) if (h > this.tallest) this.tallest = h;
    // The first time, frame the sheet again now that its tallest point is known.
    if (first) this.resetView(false);
    this.rebuildFeatures();
    this.requestRender();
  }

  /** Lays the map's picture over the ground. */
  setPicture(canvas: HTMLCanvasElement): void {
    if (!this.ground) return;
    this.texture?.dispose();
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture = texture;
    const material = this.ground.material as THREE.MeshStandardMaterial;
    material.map = texture;
    material.color.set(0xffffff);
    material.needsUpdate = true;
    this.requestRender();
  }

  setExaggeration(value: number): void {
    this.exaggeration = value;
    if (this.ground) this.ground.scale.y = value;
    for (const record of this.lines) this.writeLine(record);
    for (const marker of this.markers) this.placeMarker(marker);
    this.scheduleOcclusion();
    this.requestRender();
  }

  /** `azimuth` as in the relief settings: 0 is the north-west, turning clockwise. */
  setSun(azimuth: number): void {
    const [x, y, z] = sunDirection(azimuth);
    this.sun.position.set(x * LIGHT_DISTANCE, y * LIGHT_DISTANCE, z * LIGHT_DISTANCE);
    this.sun.target.position.set(0, 0, 0);
    this.requestRender();
  }

  /** The background is the page itself (the canvas is clear); only the slab follows the theme. */
  setTheme(): void {
    const dark = document.documentElement.dataset.theme === 'dark';
    const material = this.slab.material as THREE.MeshStandardMaterial;
    material.color.set(dark ? 0x7a6d56 : 0xcdb98c);
    this.requestRender();
  }

  // ---------------------------------------------------------------- items

  setFeatures(features: readonly MapFeature[], view: ViewSettings): void {
    this.features = features;
    this.byId = new Map(features.map((f) => [f.id, f]));
    this.view = view;
    this.rebuildFeatures();
    this.requestRender();
  }

  private clearFeatures() {
    for (const record of this.lines) {
      for (const line of [record.line, record.halo]) {
        if (!line) continue;
        line.geometry.dispose();
        (line.material as LineMaterial).dispose();
      }
    }
    for (const marker of this.markers) marker.outer.remove();
    this.featureGroup.clear();
    this.lines = [];
    this.markers = [];
  }

  private rebuildFeatures() {
    this.clearFeatures();
    const grid = this.grid;
    if (!grid) return;
    const plan = planFeatures(this.features, {
      grid,
      mapWidth: this.mapWidth,
      mapHeight: this.mapHeight,
    });
    const byId = this.byId;

    for (const planned of plan.lines) {
      const feature = byId.get(planned.featureId);
      if (!feature) continue;
      const style = resolveStyle(feature, this.view.typeById);
      const selected = feature.id === this.view.selectedId;
      const closed = feature.kind === 'region' || feature.kind === 'circle';
      const base = closed ? Math.max(2, LINE_WEIGHT[feature.size] - 1) : LINE_WEIGHT[feature.size];
      const weight = selected ? base + 1 : base;
      const buffer = linePositions(planned.points, this.exaggeration, LINE_LIFT);

      const make = (color: string, width: number, opacity: number, dashed: boolean) => {
        const geometry = new LineGeometry();
        geometry.setPositions(buffer);
        const dash = dashed ? lineDash(planned.lineStyle, base) : null;
        const material = new LineMaterial({
          color: new THREE.Color(color).getHex(),
          linewidth: width,
          // All lines share one pass, so renderOrder puts a selection's halo under its line.
          transparent: true,
          opacity,
          depthWrite: false,
          dashed: !!dash,
          dashSize: dash?.dashSize ?? 1,
          gapSize: dash?.gapSize ?? 1,
          resolution: this.resolution,
        });
        const line = new Line2(geometry, material);
        line.computeLineDistances();
        line.frustumCulled = false;
        return line;
      };
      const line = make(style.color, weight, 1, true);
      line.renderOrder = 2;
      let halo: Line2 | null = null;
      if (selected) {
        halo = make('#ffffff', weight + 6, 0.9, false);
        halo.renderOrder = 1;
        this.featureGroup.add(halo);
      }
      this.featureGroup.add(line);
      this.lines.push({ planned, line, halo, buffer });
    }

    for (const planned of plan.anchors) {
      const feature = byId.get(planned.featureId);
      if (!feature) continue;
      const marker = this.makeMarker(planned, feature);
      if (marker) this.markers.push(marker);
    }
    this.scheduleOcclusion();
  }

  private makeMarker(planned: PlannedAnchor, feature: MapFeature): MarkerRecord | null {
    const style = resolveStyle(feature, this.view.typeById);
    const selected = feature.id === this.view.selectedId;
    const outer = document.createElement('div');
    outer.dataset.featureId = feature.id;
    outer.style.cssText =
      'pointer-events:auto;cursor:pointer;transition:opacity .15s ease;width:max-content;';
    let lift = PIN_LIFT;

    if (planned.role === 'pin') {
      const { element, px } = pinElement({
        name: style.name,
        color: style.color,
        icon: style.icon,
        size: feature.size,
        selected,
      });
      outer.style.width = `${px}px`;
      outer.style.height = `${px}px`;
      outer.append(element);
    } else if (planned.role === 'text') {
      outer.append(
        textLabelElement({
          text: style.name,
          color: style.color,
          size: feature.size,
          selected,
        }),
      );
    } else if (planned.role === 'name') {
      if (!style.name) return null;
      outer.append(
        textLabelElement({ text: style.name, color: '#1f2937', size: 'sm', selected: false }),
      );
    } else {
      const dot = document.createElement('div');
      const dated = planned.stop?.dated ?? false;
      const size = planned.stop?.index === 0 ? 13 : 10;
      dot.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;box-sizing:border-box;border:2px solid ${style.color};background:${dated ? style.color : '#fff'};box-shadow:0 1px 2px rgb(0 0 0 / .4);`;
      outer.append(dot);
      lift = STOP_LIFT;
    }
    const object = new CSS2DObject(outer);
    this.featureGroup.add(object);
    const marker: MarkerRecord = { planned, object, outer, lift, hidden: false };
    this.placeMarker(marker);
    return marker;
  }

  private placeMarker(marker: MarkerRecord) {
    const [x, h, z] = marker.planned.point;
    marker.object.position.set(x, h * this.exaggeration + marker.lift, z);
  }

  private writeLine(record: LineRecord) {
    linePositions(record.planned.points, this.exaggeration, LINE_LIFT, record.buffer);
    for (const line of [record.line, record.halo]) {
      if (!line) continue;
      const start = line.geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute;
      const data = start.data;
      const array = data.array as Float32Array;
      const count = record.planned.points.length - 1;
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) {
          array[i * 6 + k] = record.buffer[i * 3 + k]!;
          array[i * 6 + 3 + k] = record.buffer[(i + 1) * 3 + k]!;
        }
      }
      data.needsUpdate = true;
    }
  }

  /** Hides markers that stand behind a ridge, as seen from the camera. Throttled while moving. */
  private scheduleOcclusion() {
    if (this.occlusionTimer) return;
    const wait = Math.max(0, 90 - (performance.now() - this.lastOcclusion));
    this.occlusionTimer = window.setTimeout(() => {
      this.occlusionTimer = 0;
      this.updateOcclusion();
    }, wait);
  }

  private updateOcclusion() {
    if (this.disposed || !this.grid) return;
    this.lastOcclusion = performance.now();
    const eye = this.camera.position;
    const from: [number, number, number] = [eye.x, eye.y, eye.z];
    // Items marked "show from" a zoom appear once the camera has come in that far, as in 2D.
    const zoom = Math.log2(this.homeDistance / eye.distanceTo(this.controls.target));
    const early = (featureId: string) => {
      const feature = this.byId.get(featureId);
      return !!feature && featureId !== this.view.selectedId && zoom < feature.minZoom - 0.01;
    };
    for (const record of this.lines) {
      const visible = !early(record.planned.featureId);
      record.line.visible = visible;
      if (record.halo) record.halo.visible = visible;
    }
    for (const marker of this.markers) {
      const p = marker.object.position;
      const hidden =
        early(marker.planned.featureId) ||
        isOccluded(this.grid, this.exaggeration, from, [p.x, p.y, p.z]);
      if (hidden === marker.hidden) continue;
      marker.hidden = hidden;
      marker.outer.style.opacity = hidden ? '0' : '1';
      marker.outer.style.pointerEvents = hidden ? 'none' : 'auto';
    }
  }

  // ---------------------------------------------------------------- picking

  private onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    this.pointerStart = {
      x: event.clientX,
      y: event.clientY,
      target: event.target,
      at: Date.now(),
    };
  };

  private onPointerUp = (event: PointerEvent) => {
    const start = this.pointerStart;
    this.pointerStart = null;
    if (!start || event.button !== 0) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;
    if (Date.now() - start.at > 700) return;
    const marker = (start.target as HTMLElement | null)?.closest?.<HTMLElement>(
      '[data-feature-id]',
    );
    const id = marker?.dataset.featureId ?? this.pickLine(event.clientX, event.clientY);
    if (id) this.callbacks.onSelect(id);
  };

  /** The line nearest the pointer on screen, if one is within reach. */
  private pickLine(clientX: number, clientY: number): string | null {
    const rect = this.stage.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const reach = 10;
    let best: { id: string; distance: number } | null = null;
    const a = new THREE.Vector3();
    const toScreen = (v: THREE.Vector3) => {
      v.project(this.camera);
      return v.z > 1
        ? null
        : ([(v.x + 1) * 0.5 * rect.width, (1 - v.y) * 0.5 * rect.height] as const);
    };
    for (const record of this.lines) {
      if (record.planned.role !== 'line') continue;
      const points = record.planned.points;
      let previous: readonly [number, number] | null = null;
      for (let i = 0; i < points.length; i++) {
        const p = points[i]!;
        a.set(p[0], p[1] * this.exaggeration + LINE_LIFT, p[2]);
        const current = toScreen(a);
        if (current && previous) {
          const distance = distanceToSegment(px, py, previous, current);
          if (distance < reach && (!best || distance < best.distance)) {
            best = { id: record.planned.featureId, distance };
          }
        }
        previous = current;
      }
    }
    return best?.id ?? null;
  }

  // ---------------------------------------------------------------- the camera

  private clampTarget() {
    const t = this.controls.target;
    t.x = Math.min(this.extent.width / 2, Math.max(-this.extent.width / 2, t.x));
    t.z = Math.min(this.extent.depth / 2, Math.max(-this.extent.depth / 2, t.z));
    t.y = 0;
  }

  private place(target: THREE.Vector3, distance: number, polar: number, azimuth: number) {
    this.controls.target.copy(target);
    this.camera.position.set(
      target.x + distance * Math.sin(polar) * Math.sin(azimuth),
      target.y + distance * Math.cos(polar),
      target.z + distance * Math.sin(polar) * Math.cos(azimuth),
    );
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();
    this.controls.update();
  }

  /**
   * The distance at which the whole sheet just fits the screen, from the given angles: its
   * corners within 90% of the canvas, and the high ground (which stands above the sheet and so
   * can poke out of the top) within 96% of its height.
   */
  private fitDistance(polar: number, azimuth: number): number {
    const { width, depth } = this.extent;
    const corners = [
      new THREE.Vector3(-width / 2, 0, -depth / 2),
      new THREE.Vector3(width / 2, 0, -depth / 2),
      new THREE.Vector3(-width / 2, 0, depth / 2),
      new THREE.Vector3(width / 2, 0, depth / 2),
    ];
    // The summits themselves, not the sheet's edge at the height of the tallest of them.
    const summits: THREE.Vector3[] = [];
    if (this.grid && this.tallest > 0) {
      const { positions, heights } = this.grid;
      const stride = Math.max(1, Math.floor(heights.length / 3000));
      for (let k = 0; k < heights.length; k += stride) {
        if (heights[k]! < this.tallest * 0.5) continue;
        summits.push(
          new THREE.Vector3(
            positions[k * 3]!,
            heights[k]! * this.exaggeration,
            positions[k * 3 + 2]!,
          ),
        );
      }
    }
    const saved = this.camera.position.clone();
    const target = new THREE.Vector3();
    const point = new THREE.Vector3();
    let low = 40;
    let high = this.extent.long * 8;
    for (let i = 0; i < 26; i++) {
      const mid = (low + high) / 2;
      this.camera.position.set(
        mid * Math.sin(polar) * Math.sin(azimuth),
        mid * Math.cos(polar),
        mid * Math.sin(polar) * Math.cos(azimuth),
      );
      this.camera.lookAt(target);
      this.camera.updateMatrixWorld();
      const fits =
        corners.every((p) => {
          const v = point.copy(p).project(this.camera);
          return Math.abs(v.x) <= FIT_FILL && Math.abs(v.y) <= FIT_FILL;
        }) &&
        summits.every((p) => {
          const v = point.copy(p).project(this.camera);
          return Math.abs(v.x) <= 0.97 && Math.abs(v.y) <= 0.96;
        });
      if (fits) high = mid;
      else low = mid;
    }
    this.camera.position.copy(saved);
    return high;
  }

  /** Back to the starting view: the whole sheet in frame, tilted, north up. */
  resetView(animate = true): void {
    const polar = 48 * DEG;
    const azimuth = 0;
    const distance = Math.min(this.controls.maxDistance, this.fitDistance(polar, azimuth));
    this.homeDistance = distance;
    this.atHome = true;
    const target = new THREE.Vector3(0, 0, 0);
    if (!animate) {
      this.stopAnimation();
      this.place(target, distance, polar, azimuth);
      this.requestRender();
      return;
    }
    this.animateTo(target, distance, polar, azimuth);
  }

  private spherical() {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    return { distance: spherical.radius, polar: spherical.phi, azimuth: spherical.theta };
  }

  private animateTo(target: THREE.Vector3, distance: number, polar: number, azimuth: number) {
    this.stopAnimation();
    const from = this.spherical();
    const fromTarget = this.controls.target.clone();
    // Take the short way round.
    let turn = azimuth - from.azimuth;
    turn = ((((turn + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
    const t0 = performance.now();
    let handle = 0;
    let stopped = false;
    const step = () => {
      if (stopped || this.disposed) return;
      const k = Math.min(1, (performance.now() - t0) / 650);
      const e = k * k * (3 - 2 * k);
      const d = Math.exp(Math.log(from.distance) * (1 - e) + Math.log(distance) * e);
      this.place(
        fromTarget.clone().lerp(target, e),
        d,
        from.polar + (polar - from.polar) * e,
        from.azimuth + turn * e,
      );
      this.requestRender();
      if (k < 1) handle = requestAnimationFrame(step);
      else this.animation = null;
    };
    this.animation = {
      stop: () => {
        stopped = true;
        cancelAnimationFrame(handle);
      },
    };
    handle = requestAnimationFrame(step);
  }

  private stopAnimation() {
    this.animation?.stop();
    this.animation = null;
  }

  /** Keyboard steps: turn the sheet, tilt it, or move in and out. */
  nudge(turn: number, tilt: number, zoom: number): void {
    this.stopAnimation();
    this.atHome = false;
    const now = this.spherical();
    const polar = Math.min(MAX_TILT, Math.max(0.0001, now.polar + tilt * DEG));
    const distance = Math.min(
      this.controls.maxDistance,
      Math.max(this.controls.minDistance, now.distance * zoom),
    );
    this.place(this.controls.target.clone(), distance, polar, now.azimuth + turn * DEG);
    this.requestRender();
  }

  // ---------------------------------------------------------------- frames

  requestRender(): void {
    this.needsRender = true;
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = () => {
    this.frame = 0;
    if (this.disposed) return;
    const moved = this.controls.update();
    if (moved || this.needsRender) {
      this.needsRender = false;
      this.renderNow();
    }
    if (moved) {
      this.scheduleOcclusion();
      this.requestRender();
    }
  };

  /** Keeps the clipping planes close around the sheet, so the depth buffer can tell layers apart. */
  private fitClipping() {
    const distance = this.camera.position.distanceTo(this.controls.target);
    const near = Math.min(150, Math.max(3, distance * 0.05));
    const far = distance * 2 + 3000;
    if (Math.abs(near - this.camera.near) / near > 0.05 || far !== this.camera.far) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
  }

  private renderNow() {
    this.fitClipping();
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
    if (!this.reportedFirstFrame && this.ground) {
      this.reportedFirstFrame = true;
      this.callbacks.onFirstFrame?.(performance.now() - this.startedAt);
    }
  }

  resize(): void {
    const width = Math.max(2, this.stage.clientWidth);
    const height = Math.max(2, this.stage.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.labels.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.resolution.set(width, height);
    // A new shape of canvas changes what fits, so a view nobody has moved is framed again.
    if (this.atHome && this.ground) this.resetView(false);
    this.requestRender();
  }

  dispose(): void {
    this.disposed = true;
    this.stopAnimation();
    cancelAnimationFrame(this.frame);
    clearTimeout(this.occlusionTimer);
    this.stage.removeEventListener('pointerdown', this.onPointerDown);
    this.stage.removeEventListener('pointerup', this.onPointerUp);
    this.controls.dispose();
    this.clearFeatures();
    this.ground?.geometry.dispose();
    (this.ground?.material as THREE.Material | undefined)?.dispose();
    this.texture?.dispose();
    this.slab.geometry.dispose();
    (this.slab.material as THREE.Material).dispose();
    this.sun.shadow.map?.dispose();
    this.renderer.dispose();
    // Browsers allow only a handful of live contexts; hand this one back at once.
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.labels.domElement.remove();
  }
}

function distanceToSegment(
  px: number,
  py: number,
  a: readonly [number, number],
  b: readonly [number, number],
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / lengthSquared));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}
