import type * as Fflate from 'fflate';
import type { ScrivenerFile } from '@atlas/shared';

/*
 * Reading a Scrivener project the person picked: a .scriv folder (the browser lists its files) or
 * a zip of one. Only the files the importer reads are opened; pictures, PDFs, snapshots, search
 * indexes and the rest are never decompressed or read. A zip is untrusted input, so it is held to
 * limits that are checked before anything is unpacked.
 */

/** No single document, notes or synopsis file larger than this is read. */
export const MAX_SCRIVENER_FILE_BYTES = 20_000_000;
/** The most all the files read may come to, once unpacked. */
export const MAX_SCRIVENER_TOTAL_BYTES = 120_000_000;
/** The most files that are read (a project of 6,000 documents has up to three each). */
export const MAX_SCRIVENER_FILES = 20_000;
/** A zip with more entries than this, of any kind, is refused before it is read. */
export const MAX_ZIP_ENTRIES = 60_000;
/** The biggest zip that is opened. */
export const MAX_ZIP_BYTES = 600_000_000;

/** A reason a project could not be read, in words a person can act on. */
export class ScrivenerFilesError extends Error {}

const WANTED = [
  // The binder.
  /\.scrivx$/i,
  // A Scrivener 1 binder, kept only so the reader can say that version is not supported.
  /(^|\/)binder\.scrivproj$/i,
  // Scrivener 3: the text, its notes and synopsis, and the styles it uses.
  /(^|\/)files\/data\/[^/]+\/(content\.rtf|notes\.rtf|synopsis\.txt|content\.styles)$/i,
  /(^|\/)files\/styles\.xml$/i,
  // Scrivener 2.
  /(^|\/)files\/docs\/[^/]+?(_notes\.rtf|_synopsis\.txt|\.rtf)$/i,
];

/** A path made safe: forward slashes, or null when it is hidden, absolute or climbs out. */
export function safeScrivenerPath(raw: string): string | null {
  const path = raw.replace(/\\/g, '/');
  if (!path || path.includes('\0') || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return null;
  const parts = path.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.some((part) => part === '..' || part === '__MACOSX')) return null;
  // A name starting with a dot is hidden (.DS_Store, ._file), though a resource fork is not text.
  if (parts.some((part) => part.startsWith('.'))) return null;
  return parts.join('/');
}

/** Is this one of the few files of a project the importer reads? */
export function isScrivenerFile(path: string): boolean {
  return WANTED.some((pattern) => pattern.test(path));
}

export interface ScrivenerRead {
  files: ScrivenerFile[];
  /** Files that were too large to read, for the report. */
  tooLarge: string[];
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function unzipScrivener(fflate: typeof Fflate, bytes: Uint8Array): ScrivenerRead {
  const tooLarge: string[] = [];
  let entries = 0;
  let kept = 0;
  let declared = 0;
  const unpacked = fflate.unzipSync(bytes, {
    filter: (entry) => {
      if (++entries > MAX_ZIP_ENTRIES) {
        throw new ScrivenerFilesError('That zip holds too many files to be a Scrivener project.');
      }
      if (entry.name.endsWith('/')) return false;
      const path = safeScrivenerPath(entry.name);
      if (!path || !isScrivenerFile(path)) return false;
      // The size is the zip's own claim; the unpacking below cannot go past it (it is given a
      // buffer of exactly that size), so counting the claims bounds the memory used.
      if (entry.originalSize > MAX_SCRIVENER_FILE_BYTES) {
        tooLarge.push(path);
        return false;
      }
      declared += entry.originalSize;
      if (++kept > MAX_SCRIVENER_FILES || declared > MAX_SCRIVENER_TOTAL_BYTES) {
        throw new ScrivenerFilesError(
          'That project is too large to import in one go. Export the manuscript, or part of the project, as a smaller copy.',
        );
      }
      return true;
    },
  });
  const files: ScrivenerFile[] = [];
  for (const [name, data] of Object.entries(unpacked)) {
    const path = safeScrivenerPath(name);
    if (path) files.push({ path, text: fflate.strFromU8(data) });
  }
  return { files, tooLarge };
}

/**
 * Reads what was picked: one zip, or the files of a project folder. Files that are not part of a
 * Scrivener project's text are ignored; whether it is a project at all is for the reader to say.
 */
export async function readScrivenerFiles(picked: readonly File[]): Promise<ScrivenerRead> {
  const zips = picked.filter((file) => /\.zip$/i.test(file.name));
  if (zips.length > 1 || (zips.length === 1 && picked.length > 1)) {
    throw new ScrivenerFilesError('Choose one zip, or one .scriv folder, at a time.');
  }
  if (zips.length === 1) {
    const zip = zips[0]!;
    if (zip.size > MAX_ZIP_BYTES) {
      throw new ScrivenerFilesError('That zip is too large to import. Send a smaller copy.');
    }
    const fflate = await import('fflate');
    try {
      return unzipScrivener(fflate, new Uint8Array(await zip.arrayBuffer()));
    } catch (error) {
      if (error instanceof ScrivenerFilesError) throw error;
      throw new ScrivenerFilesError('That zip could not be opened. Is it damaged?');
    }
  }

  const files: ScrivenerFile[] = [];
  const tooLarge: string[] = [];
  let total = 0;
  for (const file of picked) {
    const path = safeScrivenerPath(
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    );
    if (!path || !isScrivenerFile(path)) continue;
    if (file.size > MAX_SCRIVENER_FILE_BYTES) {
      tooLarge.push(path);
      continue;
    }
    total += file.size;
    if (files.length >= MAX_SCRIVENER_FILES || total > MAX_SCRIVENER_TOTAL_BYTES) {
      throw new ScrivenerFilesError(
        'That project is too large to import in one go. Export the manuscript, or part of the project, as a smaller copy.',
      );
    }
    files.push({ path, text: await file.text() });
  }
  return { files, tooLarge };
}

/** A line for the report when files were too large to read. */
export function tooLargeNote(tooLarge: readonly string[]): string {
  return tooLarge.length
    ? `${plural(tooLarge.length, 'file')} over ${Math.round(MAX_SCRIVENER_FILE_BYTES / 1_000_000)} MB could not be read, so those documents came across empty.`
    : '';
}
