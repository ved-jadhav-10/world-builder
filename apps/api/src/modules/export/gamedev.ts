import { strToU8, zip, type Zippable } from 'fflate';
import { buildGameDevExport, safeName, type Audience, type GameDevManifest } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { exportWorld } from './service';

/**
 * The world as a zip for game engines (see `buildGameDevExport`): a JSON file and a JSON Schema for
 * each entry type, the relationships and calendar, a manifest, and helpers for Unity, Godot and
 * Unreal. It is built from the same redacted copy of the world as the other exports, so an
 * audience copy never holds a hidden entry, a GM-only field or a secret block.
 */
export async function buildGameDevZip(
  db: DbOrTx,
  worldId: string,
  audience: Audience = 'gm',
): Promise<{ filename: string; data: Uint8Array; manifest: GameDevManifest }> {
  const world = await exportWorld(db, worldId, audience);
  const build = buildGameDevExport(world, { audience });
  const root = `${safeName(world.world.slug, 'world')}-gamedev`;
  const files: Zippable = {};
  for (const file of build.files) files[`${root}/${file.path}`] = strToU8(file.content);
  return {
    filename: `${root}${audience === 'gm' ? '' : `-${audience}`}-${world.exportedAt.slice(0, 10)}.zip`,
    // Compressed on worker threads, so a big world does not stop the server answering others.
    data: await new Promise<Uint8Array>((resolve, reject) =>
      zip(files, { level: 6 }, (error, result) => (error ? reject(error) : resolve(result))),
    ),
    manifest: build.manifest,
  };
}
