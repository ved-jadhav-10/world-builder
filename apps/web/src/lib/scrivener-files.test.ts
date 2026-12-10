import { readdirSync, readFileSync, statSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { planToImportNodes, readScrivener, ScrivenerError } from '@atlas/shared';
import {
  isScrivenerFile,
  MAX_SCRIVENER_FILE_BYTES,
  MAX_ZIP_ENTRIES,
  readScrivenerFiles,
  safeScrivenerPath,
  ScrivenerFilesError,
  tooLargeNote,
} from './scrivener-files';

/* The fixtures are real Scrivener projects, see packages/shared/src/__fixtures__/scrivener. */
const root = new URL('../../../../packages/shared/src/__fixtures__/scrivener/', import.meta.url);
const rootPath = decodeURIComponent(root.pathname).replace(/^\/([A-Za-z]:)/, '$1');

function walk(dir: string, prefix: string, out: Record<string, Uint8Array>) {
  for (const name of readdirSync(dir)) {
    const path = `${dir}/${name}`;
    if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`, out);
    else out[`${prefix}${name}`] = new Uint8Array(readFileSync(path));
  }
}
function project(name: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  walk(`${rootPath}${name}`, `${name}/`, out);
  return out;
}

const file = (name: string, data: Uint8Array | string, path?: string) => {
  const made = new File([typeof data === 'string' ? data : (data as BlobPart)], name);
  if (path) Object.defineProperty(made, 'webkitRelativePath', { value: path });
  return made;
};
const zipFile = (entries: Record<string, Uint8Array>, name = 'Book.zip') =>
  file(name, zipSync(entries));

/** Rewrites the uncompressed size a zip claims for one entry, in both of its headers. */
function claim(zip: Uint8Array, entryName: string, size: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(zip);
  const view = new DataView(out.buffer);
  const name = strToU8(entryName);
  const same = (at: number) => name.every((byte, i) => out[at + i] === byte);
  for (let i = 0; i < out.length - 46; i++) {
    if (view.getUint32(i, true) === 0x02014b50 && same(i + 46)) view.setUint32(i + 24, size, true);
    if (view.getUint32(i, true) === 0x04034b50 && same(i + 30)) view.setUint32(i + 22, size, true);
  }
  return out;
}

describe('which files of a project are read', () => {
  it('reads the binder, the text, notes, synopsis and styles of both layouts, and nothing else', () => {
    for (const path of [
      'Book.scriv/Book.scrivx',
      'Book.scriv/Files/Data/3F2A9C1D-7B8E-4A6F-9D0C-1B2A3E4F5A6B/content.rtf',
      'Book.scriv/Files/Data/3F2A9C1D-7B8E-4A6F-9D0C-1B2A3E4F5A6B/notes.rtf',
      'Book.scriv/Files/Data/3F2A9C1D-7B8E-4A6F-9D0C-1B2A3E4F5A6B/synopsis.txt',
      'Book.scriv/Files/Data/3F2A9C1D-7B8E-4A6F-9D0C-1B2A3E4F5A6B/content.styles',
      'Book.scriv/Files/styles.xml',
      'Book.scriv/Files/Docs/12.rtf',
      'Book.scriv/Files/Docs/12_notes.rtf',
      'Book.scriv/Files/Docs/12_synopsis.txt',
      'book.scriv/files/data/ab/CONTENT.RTF',
    ]) {
      expect(isScrivenerFile(path), path).toBe(true);
    }
    for (const path of [
      'Book.scriv/Files/Data/AB/content.pdf',
      'Book.scriv/Files/Data/AB/content.png',
      'Book.scriv/Files/Data/AB/content.rtf/extra',
      'Book.scriv/Files/Data/AB/CD/content.rtf',
      'Book.scriv/Files/Docs/12.pdf',
      'Book.scriv/Files/Binder.backup/x.rtf',
      'Book.scriv/Settings/ui.plist',
      'Book.scriv/Snapshots/12-1.rtf',
      'Book.scriv/QuickLook/Preview.html',
      'Book.scriv/Files/search.indexes',
      'notes.txt',
    ]) {
      expect(isScrivenerFile(path), path).toBe(false);
    }
  });

  it('makes paths safe, and refuses ones that climb out, start at a root or are hidden', () => {
    expect(safeScrivenerPath('A.scriv\\Files\\Data\\X\\content.rtf')).toBe(
      'A.scriv/Files/Data/X/content.rtf',
    );
    expect(safeScrivenerPath('./A.scriv//Files/x')).toBe('A.scriv/Files/x');
    for (const bad of [
      '../A.scriv/A.scrivx',
      'A.scriv/../../etc/A.scrivx',
      '/etc/A.scrivx',
      'C:/Windows/A.scrivx',
      'C:\\A.scrivx',
      '\\\\server\\share\\A.scrivx',
      '__MACOSX/A.scriv/A.scrivx',
      'A.scriv/.hidden/A.scrivx',
      'A.scriv/._A.scrivx',
      'A.scriv/a\0b.scrivx',
      '',
    ]) {
      expect(safeScrivenerPath(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('reading a Scrivener project that was picked', () => {
  it('reads a real project from a zip, and the importer makes the same book as from the files', async () => {
    const zip = await readScrivenerFiles([zipFile(project('Corn.scriv'), 'Corn.scriv.zip')]);
    expect(zip.tooLarge).toEqual([]);
    expect(zip.files.length).toBeGreaterThan(5);
    const read = readScrivener(zip.files);
    expect(read.manuscript).toBeTruthy();
    expect(planToImportNodes(read.manuscript!).length).toBeGreaterThan(3);
    // The PDF in the research folder was never opened.
    expect(zip.files.some((entry) => /\.pdf$/i.test(entry.path))).toBe(false);
  });

  it('reads a real project from a picked folder, ignoring what is not text', async () => {
    const entries = project('paperStarter.scriv');
    const picked = [
      ...Object.entries(entries).map(([path, data]) => file(path.split('/').pop()!, data, path)),
      file('Preview.png', 'x', 'paperStarter.scriv/QuickLook/Preview.png'),
      file('.DS_Store', 'x', 'paperStarter.scriv/.DS_Store'),
    ];
    const read = await readScrivenerFiles(picked);
    expect(read.files.map((entry) => entry.path)).not.toContain('paperStarter.scriv/.DS_Store');
    expect(read.files.every((entry) => isScrivenerFile(entry.path))).toBe(true);
    const book = readScrivener(read.files);
    expect(book.version).toBe(2);
    expect(book.manuscript).toBeTruthy();
  });

  it('gives the same book from the zip and from the folder', async () => {
    const entries = project('Zoe 2.scriv');
    const fromZip = readScrivener((await readScrivenerFiles([zipFile(entries)])).files);
    const fromFolder = readScrivener(
      (
        await readScrivenerFiles(
          Object.entries(entries).map(([path, data]) => file(path.split('/').pop()!, data, path)),
        )
      ).files,
    );
    expect(planToImportNodes(fromZip.manuscript!)).toEqual(
      planToImportNodes(fromFolder.manuscript!),
    );
  });

  it('tells a zip that is not a Scrivener project from one that is damaged', async () => {
    const notes = await readScrivenerFiles([zipFile({ 'Notes/readme.txt': strToU8('hello') })]);
    expect(notes.files).toEqual([]);
    expect(() => readScrivener(notes.files)).toThrow(ScrivenerError);
    await expect(
      readScrivenerFiles([file('Broken.zip', 'this is not a zip at all')]),
    ).rejects.toThrow(/could not be opened/);
  });

  it('tells a Scrivener 1 project, which has no .scrivx, from other folders', async () => {
    const zip = zipFile({
      'Old.scriv/binder.scrivproj': strToU8('<x/>'),
      'Old.scriv/Docs/1.rtfd/TXT.rtf': strToU8('{\\rtf1 hi}'),
    });
    const read = await readScrivenerFiles([zip]);
    // Only the binder comes through, so the reader can say which version this is.
    expect(read.files.map((f) => f.path)).toEqual(['Old.scriv/binder.scrivproj']);
    expect(() => readScrivener(read.files)).toThrow(/Scrivener 1 project/);
  });

  it('wants one zip or one folder, not a mixture', async () => {
    const zip = zipFile({ 'A.scriv/A.scrivx': strToU8('<x/>') });
    await expect(readScrivenerFiles([zip, zip])).rejects.toThrow(ScrivenerFilesError);
    await expect(readScrivenerFiles([zip, file('a.txt', 'x')])).rejects.toThrow(
      ScrivenerFilesError,
    );
  });
});

describe('a zip that is made to do harm', () => {
  it('never writes or reads a path outside the project, whatever the zip names', async () => {
    const zip = zipFile({
      'A.scriv/A.scrivx': strToU8('<ScrivenerProject/>'),
      '../evil/Evil.scrivx': strToU8('x'),
      '../../Files/styles.xml': strToU8('x'),
      '/abs/Files/styles.xml': strToU8('x'),
      'C:/x/Files/styles.xml': strToU8('x'),
      '__MACOSX/A.scriv/Files/styles.xml': strToU8('x'),
      'A.scriv/.hidden/Files/styles.xml': strToU8('x'),
    });
    const read = await readScrivenerFiles([zip]);
    expect(read.files.map((entry) => entry.path)).toEqual(['A.scriv/A.scrivx']);
  });

  it('does not open files that are not part of a project, however large they claim to be', async () => {
    const big = new Uint8Array(30_000_000);
    const zip = zipFile({
      'A.scriv/A.scrivx': strToU8('<ScrivenerProject/>'),
      'A.scriv/Files/Data/X/content.pdf': big,
      'A.scriv/Files/Data/X/image.png': big,
    });
    const read = await readScrivenerFiles([zip]);
    expect(read.files.map((entry) => entry.path)).toEqual(['A.scriv/A.scrivx']);
    expect(read.tooLarge).toEqual([]);
  });

  it('leaves out a text file over the size limit, and says so', async () => {
    const name = 'A.scriv/Files/Data/X/content.rtf';
    const zip = zipSync({ 'A.scriv/A.scrivx': strToU8('<x/>'), [name]: strToU8('{\\rtf1 hi}') });
    const read = await readScrivenerFiles([
      file('A.zip', claim(zip, name, MAX_SCRIVENER_FILE_BYTES + 1)),
    ]);
    expect(read.tooLarge).toEqual([name]);
    expect(read.files.map((entry) => entry.path)).toEqual(['A.scriv/A.scrivx']);
    expect(tooLargeNote(read.tooLarge)).toMatch(/1 file over 20 MB/);
    expect(tooLargeNote([])).toBe('');
  });

  it('refuses a zip whose files together would unpack to more than the total limit', async () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 8; i++)
      entries[`A.scriv/Files/Data/U${i}/content.rtf`] = strToU8('{\\rtf1 x}');
    let zip: Uint8Array = zipSync(entries);
    // Each claims 19 MB: eight of them are 152 MB, over the 120 MB the importer will hold.
    for (const name of Object.keys(entries)) zip = claim(zip, name, 19_000_000);
    await expect(readScrivenerFiles([file('A.zip', zip)])).rejects.toThrow(/too large to import/);
  });

  it('cannot be made to unpack more than the size it claims, so a lie is cut short', async () => {
    const name = 'A.scriv/Files/Data/X/content.rtf';
    // 40 MB of zeros squeezed to a few kilobytes, claiming to be 100 bytes.
    const zip = claim(zipSync({ [name]: new Uint8Array(40_000_000) }), name, 100);
    expect(zip.length).toBeLessThan(100_000);
    let text = '';
    try {
      const read = await readScrivenerFiles([file('A.zip', zip)]);
      text = read.files[0]?.text ?? '';
    } catch (error) {
      expect(error).toBeInstanceOf(ScrivenerFilesError);
    }
    expect(text.length).toBeLessThanOrEqual(100);
  });

  it('refuses a zip with an absurd number of entries before reading any of them', async () => {
    const entries: Record<string, Uint8Array> = {};
    const empty = new Uint8Array(0);
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) entries[`x/${i}`] = empty;
    const zip = zipFile(entries, 'many.zip');
    await expect(readScrivenerFiles([zip])).rejects.toThrow(/too many files/);
  }, 60_000);

  it('does not open a zip inside the zip', async () => {
    const inner = zipSync({ 'A.scriv/A.scrivx': strToU8('<ScrivenerProject/>') });
    const read = await readScrivenerFiles([zipFile({ 'inner.zip': inner })]);
    expect(read.files).toEqual([]);
  });
});
