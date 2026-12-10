import { readFile } from 'node:fs/promises';
import { strToU8, zip, type Zippable } from 'fflate';
import { safeName, worldToMarkdown, type Audience } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { fullPath } from '../gallery/files';
import { exportWorld } from './service';

/** Pictures are left out of the zip above this total size, to keep the download reasonable. */
export const MAX_IMAGE_BYTES_IN_ZIP = 150 * 1024 * 1024;

/**
 * The whole world as a zip of Markdown notes (see `worldToMarkdown`), with the gallery's pictures
 * and the JSON export alongside. It includes everything, GM-only content too, unless an audience
 * is given, which keeps only what that audience can see.
 */
export async function buildMarkdownZip(
  db: DbOrTx,
  worldId: string,
  audience: Audience = 'gm',
): Promise<{ filename: string; data: Uint8Array }> {
  const data = await exportWorld(db, worldId, audience);
  const root = safeName(data.world.slug, 'world');
  const files: Zippable = {};

  // Pictures go in as they are (they are already compressed); one that can't be read is skipped.
  const total = data.gallery.reduce((sum, image) => sum + image.bytes, 0);
  const includeImages = total <= MAX_IMAGE_BYTES_IN_ZIP;
  const imagePaths = new Map<string, string>();
  if (includeImages) {
    for (const image of data.gallery) {
      try {
        const bytes = await readFile(fullPath(worldId, image.id));
        imagePaths.set(image.id, `Gallery/${image.id}.webp`);
        files[`${root}/Gallery/${image.id}.webp`] = [bytes, { level: 0 }];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }

  for (const file of worldToMarkdown(data, { imagePaths, audience })) {
    const note =
      !includeImages && file.path === `${root}/README.md`
        ? `${file.content}\nPictures were left out because they add up to more than ${Math.round(MAX_IMAGE_BYTES_IN_ZIP / 1024 / 1024)} MB. Download them from the gallery.\n`
        : file.content;
    files[file.path] = strToU8(note);
  }
  // The big file is compressed lightly: it is most of the world's size and most of the time.
  files[`${root}/world.json`] = [strToU8(JSON.stringify(data, null, 2)), { level: 1 }];

  return {
    filename: `${root}-markdown${audience === 'gm' ? '' : `-${audience}`}-${data.exportedAt.slice(0, 10)}.zip`,
    // Compressed on worker threads, so a big world does not stop the server answering others.
    data: await new Promise<Uint8Array>((resolve, reject) =>
      zip(files, { level: 6 }, (error, result) => (error ? reject(error) : resolve(result))),
    ),
  };
}
