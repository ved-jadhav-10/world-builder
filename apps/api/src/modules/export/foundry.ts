import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import sharp from 'sharp';
import {
  FOUNDRY_PACKS,
  MAX_MAP_PIXELS,
  VTT_MAX_IMAGE_SIDE,
  buildFoundryModule,
  type Audience,
  type FoundryAssets,
  type FoundryBuild,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { originalPath, thumbnailPath } from '../atlas/files';
import { fullPath } from '../gallery/files';
import { exportWorld } from './service';

/** Pictures are left out above this total, like the Markdown export, to keep the download sane. */
export const MAX_FOUNDRY_ASSET_BYTES = 150 * 1024 * 1024;

export interface FoundryExport {
  filename: string;
  /** The module as a zip, produced as it is read; the work folder is removed when it ends. */
  stream: Readable;
  /** What could not be brought across. */
  notes: string[];
}

interface ZipEntry {
  /** Path inside the zip. */
  name: string;
  /** A file on disk to read from. */
  file: string;
  /** Pictures are already compressed, so they are stored as they are. */
  store: boolean;
}

const exists = (path: string) =>
  stat(path).then(
    (info) => info,
    () => null,
  );

/** Every file under a folder, as zip entries below `prefix`. */
async function walk(dir: string, prefix: string): Promise<ZipEntry[]> {
  const out: ZipEntry[] = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) out.push(...(await walk(path, `${prefix}/${item.name}`)));
    else out.push({ name: `${prefix}/${item.name}`, file: path, store: false });
  }
  return out;
}

/** A zip written one file at a time, so a big world never sits in memory whole. */
async function* zipChunks(entries: ZipEntry[], cleanup: () => Promise<void>) {
  const queue: Uint8Array[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else queue.push(chunk);
  });
  try {
    for (const entry of entries) {
      const file = entry.store
        ? new ZipPassThrough(entry.name)
        : new ZipDeflate(entry.name, { level: 6 });
      zip.add(file);
      for await (const chunk of createReadStream(entry.file)) {
        file.push(chunk as Uint8Array, false);
        while (queue.length) yield queue.shift()!;
      }
      file.push(new Uint8Array(0), true);
      while (queue.length) yield queue.shift()!;
    }
    zip.end();
    if (failure) throw failure;
    while (queue.length) yield queue.shift()!;
  } finally {
    await cleanup();
  }
}

/**
 * Picks the pictures that go into the module and puts them where they will be zipped from. Maps
 * are re-saved at a sensible size; gallery pictures and handouts are used as they are. Once the
 * total passes the limit, the rest are left out.
 */
async function gatherAssets(
  worldId: string,
  data: Awaited<ReturnType<typeof exportWorld>>,
  audience: Audience,
  work: string,
  notes: string[],
  limit: number,
): Promise<{ assets: FoundryAssets; files: ZipEntry[] }> {
  const assets = {
    images: new Map<string, string>(),
    handouts: new Map<string, string>(),
    maps: new Map<string, { path: string; width: number; height: number; thumb?: string }>(),
  } satisfies FoundryAssets;
  const files: ZipEntry[] = [];
  let total = 0;
  let overBudget = 0;
  const take = (bytes: number) => {
    if (total + bytes > limit) {
      overBudget++;
      return false;
    }
    total += bytes;
    return true;
  };
  await mkdir(join(work, 'maps'), { recursive: true });

  for (const map of data.atlas.maps) {
    // A map under fog of war would show what players have not uncovered.
    if (map.status !== 'ready' || (audience !== 'gm' && map.fogEnabled)) continue;
    const path = `assets/maps/${map.id}.webp`;
    const out = join(work, 'maps', `${map.id}.webp`);
    try {
      const info = await sharp(originalPath(worldId, map.id), { limitInputPixels: MAX_MAP_PIXELS })
        .rotate()
        .resize({
          width: VTT_MAX_IMAGE_SIDE,
          height: VTT_MAX_IMAGE_SIDE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 90 })
        .toFile(out);
      if (!take(info.size)) continue;
      files.push({ name: path, file: out, store: true });
      let thumb: string | undefined;
      const thumbSource = thumbnailPath(worldId, map.id);
      const thumbInfo = await exists(thumbSource);
      if (thumbInfo && take(thumbInfo.size)) {
        thumb = `assets/maps/${map.id}-thumb.webp`;
        files.push({ name: thumb, file: thumbSource, store: true });
      }
      assets.maps.set(map.id, { path, width: info.width, height: info.height, thumb });
    } catch {
      // A picture that cannot be read leaves its map out; the builder says so in the notes.
    }
  }

  const pictures: [Map<string, string>, string, string, string][] = [
    ...data.handouts
      .filter((handout) => handout.hasImage)
      .map((handout): [Map<string, string>, string, string, string] => [
        assets.handouts,
        handout.id,
        `assets/handouts/${handout.id}.webp`,
        fullPath(worldId, handout.id),
      ]),
    ...data.gallery.map((image): [Map<string, string>, string, string, string] => [
      assets.images,
      image.id,
      `assets/images/${image.id}.webp`,
      fullPath(worldId, image.id),
    ]),
  ];
  for (const [target, id, path, source] of pictures) {
    const info = await exists(source);
    if (!info || !take(info.size)) continue;
    target.set(id, path);
    files.push({ name: path, file: source, store: true });
  }
  if (overBudget) {
    notes.push(
      `${overBudget} ${overBudget === 1 ? 'picture was' : 'pictures were'} left out because the module would pass ${Math.max(1, Math.round(limit / 1024 / 1024))} MB.`,
    );
  }
  return { assets, files };
}

/** Writes every document as its own source file and compiles each pack with Foundry's own tool. */
async function compilePacks(build: FoundryBuild, work: string, moduleDir: string) {
  // Loaded when first needed: it brings in the LevelDB binding, which nothing else uses.
  const { compilePack } = await import('@foundryvtt/foundryvtt-cli');
  for (const name of FOUNDRY_PACKS) {
    const docs = build.packs[name];
    if (docs.length === 0) continue;
    const src = join(work, 'src', name);
    await mkdir(src, { recursive: true });
    for (const doc of docs) await writeFile(join(src, `${doc._id}.json`), JSON.stringify(doc));
    await compilePack(src, join(moduleDir, 'packs', name));
  }
}

/**
 * The world as a Foundry VTT module (a zip to unzip into Foundry's modules folder): entries and
 * handouts as journal entries, maps as scenes with their pins as notes, and rollable tables, as
 * compendium packs compiled by Foundry's own pack tool, with the pictures inside. For an audience
 * other than the GM it is built from the same redacted copy of the world as the other exports.
 */
export async function buildFoundryExport(
  db: DbOrTx,
  worldId: string,
  audience: Audience = 'gm',
  options: { maxAssetBytes?: number } = {},
): Promise<FoundryExport> {
  const data = await exportWorld(db, worldId, audience);
  const work = await mkdtemp(join(tmpdir(), 'atlas-foundry-'));
  const cleanup = () => rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  try {
    const notes: string[] = [];
    const { assets, files: assetFiles } = await gatherAssets(
      worldId,
      data,
      audience,
      join(work, 'assets'),
      notes,
      options.maxAssetBytes ?? MAX_FOUNDRY_ASSET_BYTES,
    );
    const build = buildFoundryModule(data, { audience, assets, notes });
    const root = build.moduleId;

    const moduleDir = join(work, 'module');
    await mkdir(moduleDir, { recursive: true });
    await writeFile(join(moduleDir, 'module.json'), JSON.stringify(build.manifest, null, 2));
    await writeFile(join(moduleDir, 'README.md'), build.readme);
    await compilePacks(build, work, moduleDir);

    const entries: ZipEntry[] = [
      { name: `${root}/module.json`, file: join(moduleDir, 'module.json'), store: false },
      { name: `${root}/README.md`, file: join(moduleDir, 'README.md'), store: false },
      ...(await walk(join(moduleDir, 'packs'), `${root}/packs`).catch(() => [])),
      ...assetFiles.map((entry) => ({ ...entry, name: `${root}/${entry.name}` })),
    ];
    const stream = Readable.from(zipChunks(entries, cleanup));
    stream.on('close', () => void cleanup());
    return {
      filename: `${root}-${data.exportedAt.slice(0, 10)}.zip`,
      stream,
      notes: build.notes,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
