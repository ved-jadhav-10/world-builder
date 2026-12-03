import L from 'leaflet';
import { hillshade, type CellRect, type HeightRaster, type Relief } from '@atlas/shared';
import { growRect, shadeRegion } from '@/lib/height-shade';
import { shadeTable, tintAt, tintTables, type TintTables } from '@/lib/height-colors';

/*
 * Relief on the 2D map: a shadow layer (hillshade, multiplied over the picture) and an optional
 * colour tint of the heights, both drawn on canvases the size of the height raster and stretched
 * over the map by Leaflet. Painting only redraws what it touched, once per animation frame.
 */

/** What the overlay shows. */
export interface HeightOverlayState {
  raster: HeightRaster | null;
  /** Sun, strength, exaggeration and sea level. */
  relief: Pick<Relief, 'sunAzimuth' | 'shading' | 'exaggeration' | 'seaLevel'>;
  shadingOn: boolean;
  tintOn: boolean;
  /** Bump to redraw everything, as after an undo changed the raster in place. */
  rev: number;
}

interface ImageOverlayInternals {
  _image: HTMLCanvasElement;
  _zoomAnimated: boolean;
  options: L.ImageOverlayOptions;
  _updateZIndex(): void;
}

/** Leaflet's image overlay, drawing a canvas we own instead of loading a picture. */
class CanvasOverlay extends L.ImageOverlay {
  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement, bounds: L.LatLngBounds, options: L.ImageOverlayOptions) {
    super('', bounds, options);
    this.canvas = canvas;
  }

  // Replaces the picture loading with the canvas itself.
  _initImage() {
    const self = this as unknown as ImageOverlayInternals;
    const canvas = this.canvas;
    self._image = canvas;
    canvas.classList.add('leaflet-image-layer');
    if (self._zoomAnimated) canvas.classList.add('leaflet-zoom-animated');
    if (this.options.className) canvas.classList.add(...this.options.className.split(' '));
    canvas.onselectstart = () => false;
    canvas.onmousemove = () => false;
    if (this.options.zIndex !== undefined) self._updateZIndex();
  }
}

const SHADE_Z = 2;
const TINT_Z = 3;

function layerCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

const union = (a: CellRect | null, b: CellRect): CellRect => {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};

export class HeightOverlay {
  private readonly bounds: L.LatLngBounds;
  private state: HeightOverlayState | null = null;
  private cells = { width: 0, height: 0 };
  private shadeCanvas: HTMLCanvasElement | null = null;
  private tintCanvas: HTMLCanvasElement | null = null;
  private shadeLayer: CanvasOverlay | null = null;
  private tintLayer: CanvasOverlay | null = null;
  private shadeImage: ImageData | null = null;
  private tintImage: ImageData | null = null;
  private readonly shadeColors = shadeTable();
  private tints: TintTables | null = null;
  private tintSea = -1;

  private frame = 0;
  private shadeStale = true;
  private tintStale = true;
  private tintDirty: CellRect | null = null;
  private shadeDirty: CellRect | null = null;
  private lastKey = '';

  constructor(
    private readonly map: L.Map,
    size: { width: number; height: number },
  ) {
    this.bounds = L.latLngBounds([-size.height, 0], [0, size.width]);
  }

  /** Shows this state, redrawing only what changed since the last one. */
  set(next: HeightOverlayState): void {
    const previous = this.state;
    this.state = next;
    const raster = next.raster;
    if (!raster) {
      this.removeLayers();
      return;
    }
    this.ensureLayers(raster);

    const r = next.relief;
    const shadeKey = `${r.sunAzimuth}|${r.exaggeration}|${r.seaLevel}`;
    const rasterChanged = previous?.raster !== raster || previous?.rev !== next.rev;
    // Strokes made while the shadows were hidden were not shaded, so showing them shades it all.
    const shadeShown = next.shadingOn && !previous?.shadingOn;
    if (rasterChanged || shadeShown || shadeKey !== this.lastKey) {
      this.shadeStale = true;
      this.shadeDirty = null;
    }
    // Strokes made while the tint was hidden were not drawn on it, so showing it redraws it all.
    const tintShown = next.tintOn && !previous?.tintOn;
    if (rasterChanged || tintShown || r.seaLevel !== previous?.relief.seaLevel) {
      this.tintStale = true;
      this.tintDirty = null;
    }
    this.lastKey = shadeKey;

    this.syncLayer(this.shadeLayer, next.shadingOn);
    this.syncLayer(this.tintLayer, next.tintOn);
    this.shadeLayer?.setOpacity(this.shadeOpacity(r.shading));
    this.tintLayer?.setOpacity(1);
    this.schedule();
  }

  /** The cells of the raster a brush has just changed. */
  markDirty(rect: CellRect): void {
    // The shade at a cell reads its neighbours, so a touched cell changes the ring around it too.
    const ring = growRect(rect, 1, this.cells.width, this.cells.height);
    this.shadeDirty = union(this.shadeDirty, ring);
    this.tintDirty = union(this.tintDirty, rect);
    this.schedule();
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.removeLayers();
    this.state = null;
  }

  private shadeOpacity(shading: number) {
    return Math.min(1, Math.max(0, shading));
  }

  private syncLayer(layer: CanvasOverlay | null, on: boolean) {
    if (!layer) return;
    if (on && !this.map.hasLayer(layer)) layer.addTo(this.map);
    else if (!on && this.map.hasLayer(layer)) layer.remove();
  }

  private removeLayers() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.shadeLayer?.remove();
    this.tintLayer?.remove();
    this.shadeLayer = this.tintLayer = null;
    this.shadeCanvas = this.tintCanvas = null;
    this.shadeImage = this.tintImage = null;
    this.cells = { width: 0, height: 0 };
  }

  private ensureLayers(raster: HeightRaster) {
    if (
      this.shadeLayer &&
      this.cells.width === raster.width &&
      this.cells.height === raster.height
    ) {
      return;
    }
    this.removeLayers();
    this.cells = { width: raster.width, height: raster.height };
    this.shadeCanvas = layerCanvas(raster.width, raster.height);
    this.tintCanvas = layerCanvas(raster.width, raster.height);
    this.shadeImage = new ImageData(raster.width, raster.height);
    this.tintImage = new ImageData(raster.width, raster.height);
    // Both sit in the tile pane, so the shadow can multiply against the picture itself.
    this.shadeLayer = new CanvasOverlay(this.shadeCanvas, this.bounds, {
      pane: 'tilePane',
      zIndex: SHADE_Z,
      interactive: false,
      className: 'atlas-relief-shade',
    });
    this.tintLayer = new CanvasOverlay(this.tintCanvas, this.bounds, {
      pane: 'tilePane',
      zIndex: TINT_Z,
      interactive: false,
      className: 'atlas-relief-tint',
    });
    this.shadeStale = true;
    this.tintStale = true;
    this.tintDirty = null;
  }

  private schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.flush();
    });
  }

  private flush() {
    const state = this.state;
    const raster = state?.raster;
    if (!state || !raster) return;

    // Only the layers that are showing are worth drawing; the rest wait until they are switched on.
    if (state.shadingOn && this.shadeCanvas && this.shadeImage) {
      const { sunAzimuth, exaggeration, seaLevel } = state.relief;
      const pixels = new Uint32Array(this.shadeImage.data.buffer);
      const colors = this.shadeColors;
      const context = this.shadeCanvas.getContext('2d')!;
      // Drawn at full strength: the layer's opacity is the strength, so its slider costs nothing.
      if (this.shadeStale) {
        const shade = hillshade(raster, sunAzimuth, 1, exaggeration, seaLevel);
        for (let i = 0; i < shade.length; i++) pixels[i] = colors[shade[i]!]!;
        context.putImageData(this.shadeImage, 0, 0);
        this.shadeStale = false;
        this.shadeDirty = null;
      } else if (this.shadeDirty) {
        // Painting: only what the brush touched is shaded again.
        const rect = this.shadeDirty;
        const shade = shadeRegion(raster, rect, sunAzimuth, 1, exaggeration, seaLevel);
        for (let y = 0; y < rect.height; y++) {
          for (let x = 0; x < rect.width; x++) {
            pixels[(rect.y + y) * raster.width + rect.x + x] = colors[shade[y * rect.width + x]!]!;
          }
        }
        context.putImageData(this.shadeImage, 0, 0, rect.x, rect.y, rect.width, rect.height);
        this.shadeDirty = null;
      }
    }

    if (state.tintOn && this.tintCanvas && this.tintImage) {
      const sea = state.relief.seaLevel;
      if (!this.tints || this.tintSea !== sea) {
        this.tints = tintTables(sea);
        this.tintSea = sea;
        this.tintStale = true;
      }
      const rect: CellRect | null = this.tintStale
        ? { x: 0, y: 0, width: raster.width, height: raster.height }
        : this.tintDirty;
      if (rect) {
        const pixels = new Uint32Array(this.tintImage.data.buffer);
        for (let y = rect.y; y < rect.y + rect.height; y++) {
          for (let x = rect.x; x < rect.x + rect.width; x++) {
            const index = y * raster.width + x;
            pixels[index] = tintAt(this.tints, raster.data[index]!);
          }
        }
        this.tintCanvas
          .getContext('2d')!
          .putImageData(this.tintImage, 0, 0, rect.x, rect.y, rect.width, rect.height);
      }
      this.tintStale = false;
      this.tintDirty = null;
    }
  }
}
