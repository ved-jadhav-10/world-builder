import { cp, mkdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

export const pathExists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** Copies a folder of stored files (a map's tiles, a picture's sizes) to where the copy keeps them. */
export async function copyTree(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await cp(from, to, { recursive: true, errorOnExist: true, force: false });
}
