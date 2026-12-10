import { richTextToMarkdown } from './markdown';
import { fitBody, type ManuscriptImportNodeInput } from './manuscript-import';
import { countWords } from './mentions';
import { rtfToDoc } from './rtf-import';
import type { RichTextDoc } from './schemas/entity';

/*
 * Reading a Scrivener project (Scrivener 3's .scriv folder, or Scrivener 2's, uploaded as a zip
 * or picked as a folder) into a book for the manuscript and Markdown notes for entries.
 *
 * What it reads, as the format is laid out (see __fixtures__/scrivener/README.md for the real
 * projects it was checked against):
 *   Name.scrivx                       the binder: an XML tree of BinderItem elements, each with a
 *                                     Type (DraftFolder, ResearchFolder, TrashFolder, Folder, Text,
 *                                     PDF, Image, WebPage...), a Title, MetaData (LabelID, StatusID),
 *                                     Keywords and Children. Scrivener 3 items have a UUID; 2 have
 *                                     a numeric ID as well.
 *   Files/Data/<UUID>/content.rtf     Scrivener 3: the text; synopsis.txt and notes.rtf beside it;
 *                                     content.styles lists the paragraph styles the text uses and
 *                                     Files/styles.xml names them.
 *   Files/Docs/<ID>.rtf               Scrivener 2: the text; <ID>_synopsis.txt and <ID>_notes.rtf.
 * Scrivener 1 projects (binder.scrivproj, .rtfd folders) are a different layout and are refused.
 *
 * Nothing here touches a file system or the network; the caller hands over the text of the files.
 */

export interface ScrivenerFile {
  /** Path inside the project (or the zip), with forward slashes. */
  path: string;
  text: string;
}

/** Why a project could not be read, in words a person can act on. */
export class ScrivenerError extends Error {}

export const MAX_SCRIVENER_DOCS = 6000;
export const MAX_SCRIVENER_NODES = 3000;
export const MAX_SCRIVENER_ENTRIES = 1500;

// ---------------------------------------------------------------------------------------------
// A small XML reader. The binder is regular XML; this keeps the elements, attributes and text,
// ignores comments, processing instructions and DOCTYPEs (so no entity can expand), and refuses
// absurd depth or size.

interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const MAX_XML_DEPTH = 200;
const MAX_XML_ELEMENTS = 400_000;

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, code: string) => {
    const lower = code.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    const point = lower.startsWith('#x')
      ? parseInt(lower.slice(2), 16)
      : parseInt(lower.slice(1), 10);
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point)
      : whole;
  });
}

export function parseXml(xml: string): XmlElement {
  const root: XmlElement = { name: '#root', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  const n = xml.length;
  let count = 0;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    const top = stack[stack.length - 1]!;
    if (lt < 0) {
      top.text += decodeEntities(xml.slice(i));
      break;
    }
    if (lt > i) top.text += decodeEntities(xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      top.text += xml.slice(lt + 9, end < 0 ? n : end);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    let j = lt + 1;
    let quote = '';
    while (j < n) {
      const ch = xml[j]!;
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      j++;
    }
    if (j >= n) break;
    const inner = xml.slice(lt + 1, j);
    i = j + 1;
    if (inner.startsWith('/')) {
      const name = inner.slice(1).trim();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k]!.name === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const name = /^[^\s/>]+/.exec(inner)?.[0];
    if (!name) continue;
    const attrs: Record<string, string> = {};
    for (const match of inner
      .slice(name.length)
      .matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[match[1]!] = decodeEntities(match[2] ?? match[3] ?? '');
    }
    const element: XmlElement = { name, attrs, children: [], text: '' };
    if (++count > MAX_XML_ELEMENTS)
      throw new ScrivenerError('That project file is too large to read.');
    top.children.push(element);
    if (!inner.endsWith('/')) {
      if (stack.length >= MAX_XML_DEPTH)
        throw new ScrivenerError('That project is nested too deeply.');
      stack.push(element);
    }
  }
  return root;
}

const kids = (element: XmlElement | undefined, name: string) =>
  (element?.children ?? []).filter((child) => child.name === name);
const kid = (element: XmlElement | undefined, name: string) => kids(element, name)[0];
const kidText = (element: XmlElement | undefined, name: string) =>
  (kid(element, name)?.text ?? '').trim();

// ---------------------------------------------------------------------------------------------
// The binder.

interface Item {
  uuid: string;
  legacyId: string;
  type: string;
  title: string;
  label: string;
  status: string;
  keywords: string[];
  children: Item[];
}

const isFolderType = (type: string) => /folder/i.test(type);

function readItem(element: XmlElement): Item {
  const meta = kid(element, 'MetaData');
  return {
    uuid: element.attrs.UUID ?? '',
    legacyId: element.attrs.ID ?? '',
    type: element.attrs.Type ?? 'Text',
    title: kidText(element, 'Title'),
    label: kidText(meta, 'LabelID'),
    status: kidText(meta, 'StatusID'),
    keywords: kids(kid(element, 'Keywords'), 'Keyword')
      .map((keyword) => keyword.text.trim())
      .filter(Boolean),
    children: kids(kid(element, 'Children'), 'BinderItem').map(readItem),
  };
}

/** The files, found by path regardless of letter case (UUIDs differ between Mac and Windows). */
class FileSet {
  private map = new Map<string, string>();
  constructor(files: readonly ScrivenerFile[], prefix: string) {
    for (const file of files) {
      const path = file.path.replace(/\\/g, '/');
      if (!path.startsWith(prefix)) continue;
      this.map.set(path.slice(prefix.length).toLowerCase(), file.text);
    }
  }
  get(path: string): string | undefined {
    return this.map.get(path.toLowerCase());
  }
  hasPrefix(prefix: string): boolean {
    for (const key of this.map.keys()) if (key.startsWith(prefix.toLowerCase())) return true;
    return false;
  }
}

/** The project's .scrivx: the shallowest one, and not one inside a project's own Files folder. */
function findScrivx(files: readonly ScrivenerFile[]): { path: string; prefix: string } {
  const candidates = files
    .map((file) => file.path.replace(/\\/g, '/'))
    .filter((path) => /\.scrivx$/i.test(path) && !/(^|\/)files\//i.test(path))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  const path = candidates[0];
  if (!path) {
    if (files.some((file) => /binder\.scrivproj$/i.test(file.path))) {
      throw new ScrivenerError(
        'This is a Scrivener 1 project, which this importer cannot read. Open it in Scrivener 2 or 3, save a copy, and import that.',
      );
    }
    throw new ScrivenerError(
      'No Scrivener project found. Choose the .scriv folder (or a zip of it): it holds a file ending in .scrivx.',
    );
  }
  return { path, prefix: path.slice(0, path.lastIndexOf('/') + 1) };
}

// ---------------------------------------------------------------------------------------------
// What comes out.

export interface PlanNode {
  kind: 'part' | 'chapter' | 'scene';
  title: string;
  /** Index of the parent in `nodes`, or -1 for the book itself. */
  parent: number;
  summary: string;
  body: RichTextDoc | null;
  words: number;
}

export interface ManuscriptPlan {
  bookTitle: string;
  nodes: PlanNode[];
  parts: number;
  chapters: number;
  scenes: number;
  words: number;
  /** Scenes that sat in folders nested deeper than a chapter and were moved up into it. */
  flattened: number;
}

export interface ScrivenerDoc {
  title: string;
  /** The folders it sat in inside its group, joined with " / "; empty at the top. */
  folder: string;
  summary: string;
  body: RichTextDoc | null;
  notes: RichTextDoc | null;
  tags: string[];
  words: number;
}

export type ScrivenerGroupKind = 'characters' | 'places' | 'research' | 'other';

export interface ScrivenerGroup {
  id: string;
  title: string;
  kind: ScrivenerGroupKind;
  /** The entry type this group is most likely meant for; empty means leave it out by default. */
  suggestedTypeKey: string;
  docs: ScrivenerDoc[];
}

export interface ScrivenerSkipped {
  pictures: number;
  pdfs: number;
  webPages: number;
  otherFiles: number;
  /** Items in the Trash, which is never imported. */
  trash: number;
  /** Items in the project's template folders. */
  templates: number;
  /** Text documents with nothing in them (no text, synopsis or notes). */
  empty: number;
  /** Folders with no text inside, in the manuscript. */
  emptyFolders: number;
  /** Inline annotations and footnotes taken out of the manuscript's text (kept in the notes). */
  annotations: number;
  footnotes: number;
  /** Scenes' notes pages, kept as a GM-only block at the end of the scene. */
  scenesWithNotes: number;
}

export interface ScrivenerProject {
  name: string;
  version: 2 | 3;
  manuscript: ManuscriptPlan | null;
  groups: ScrivenerGroup[];
  skipped: ScrivenerSkipped;
  warnings: string[];
}

const CHARACTER_FOLDER = /^(characters?|people|cast|npcs?|dramatis personae)$/i;
const PLACE_FOLDER = /^(places?|locations?|settings?|worlds?|setting sketches)$/i;

// ---------------------------------------------------------------------------------------------

const clean = (value: string) => value.replace(/\s+/g, ' ').trim();
const tagName = (value: string) => clean(value.replace(/[,[\]#]/g, ' ')).slice(0, 50);

function firstWords(text: string): string {
  const line = clean(text.split('\n')[0] ?? '');
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}...` : line;
}

interface Loaded {
  title: string;
  summary: string;
  body: RichTextDoc | null;
  notes: RichTextDoc | null;
  annotations: string[];
  footnotes: string[];
  words: number;
  hasFile: boolean;
  /** True when there is text, a synopsis or notes. */
  hasContent: boolean;
}

/** Reads one binder item's files. */
function makeLoader(
  files: FileSet,
  styleNames: Map<string, string>,
  labels: Map<string, string>,
  statuses: Map<string, string>,
  warnings: Set<string>,
  limit: { docs: number },
) {
  return {
    tagsOf(item: Item): string[] {
      const tags = [labels.get(item.label), statuses.get(item.status), ...item.keywords]
        .map((tag) => tagName(tag ?? ''))
        .filter(Boolean);
      return [...new Set(tags)].slice(0, 20);
    },
    load(item: Item): Loaded {
      limit.docs++;
      const dir = `files/data/${item.uuid}/`;
      const legacy = item.legacyId ? `files/docs/${item.legacyId}` : '';
      const rtf =
        (item.uuid && files.get(`${dir}content.rtf`)) || (legacy && files.get(`${legacy}.rtf`));
      const notesRtf =
        (item.uuid && files.get(`${dir}notes.rtf`)) || (legacy && files.get(`${legacy}_notes.rtf`));
      const synopsis =
        (item.uuid && files.get(`${dir}synopsis.txt`)) ||
        (legacy && files.get(`${legacy}_synopsis.txt`)) ||
        '';
      const styleList = (item.uuid && files.get(`${dir}content.styles`)) || '';
      const paragraphStyles = styleList
        .split(/\r?\n/)
        .map((id) => styleNames.get(id.trim().toLowerCase()) ?? '');
      let body: RichTextDoc | null = null;
      let text = '';
      let annotations: string[] = [];
      let footnotes: string[] = [];
      if (rtf) {
        const result = rtfToDoc(rtf, { paragraphStyles });
        body = result.doc;
        text = result.text;
        annotations = result.annotations;
        footnotes = result.footnotes;
        for (const warning of result.warnings) warnings.add(warning);
      }
      let notes: RichTextDoc | null = null;
      if (notesRtf) notes = rtfToDoc(notesRtf).doc;
      const summary = clean(synopsis).slice(0, 2000);
      return {
        title: item.title.trim(),
        summary,
        body,
        notes,
        annotations,
        footnotes,
        words: countWords(text),
        hasFile: Boolean(rtf),
        hasContent: Boolean(body || summary || notes),
      };
    },
  };
}

/** Counts a media item against what the preview says was left out. */
function countMedia(item: Item, skipped: ScrivenerSkipped) {
  const type = item.type.toLowerCase();
  if (type === 'image') skipped.pictures++;
  else if (type === 'pdf') skipped.pdfs++;
  else if (type === 'webpage') skipped.webPages++;
  else skipped.otherFiles++;
}

function countAll(item: Item): number {
  let total = 1;
  for (const child of item.children) total += countAll(child);
  return total;
}

/** How many levels of containers sit below an item: 0 for a document with nothing under it. */
function heightOf(item: Item): number {
  let tallest = 0;
  for (const child of item.children) {
    if (child.children.length > 0 || isFolderType(child.type)) {
      tallest = Math.max(tallest, heightOf(child));
    }
  }
  return item.children.length > 0 ? 1 + tallest : isFolderType(item.type) ? 1 : 0;
}

const isTextItem = (item: Item) => item.type.toLowerCase() === 'text';

/** The Scrivener project in `files`, read into a plan for the manuscript and groups of entries. */
export function readScrivener(files: readonly ScrivenerFile[]): ScrivenerProject {
  const found = findScrivx(files);
  const scrivx = files.find((file) => file.path.replace(/\\/g, '/') === found.path)!;
  const set = new FileSet(files, found.prefix);
  const root = parseXml(scrivx.text);
  const project = kid(root, 'ScrivenerProject');
  const binder = kid(project, 'Binder');
  if (!project || !binder) {
    throw new ScrivenerError('That file is not a Scrivener project (it has no binder).');
  }
  const name =
    found.path
      .split('/')
      .pop()!
      .replace(/\.scrivx$/i, '')
      .trim() || 'Scrivener project';
  const version: 2 | 3 = set.hasPrefix('files/data/') ? 3 : 2;

  const styleNames = new Map<string, string>();
  const stylesXml = set.get('files/styles.xml');
  if (stylesXml) {
    const styles = parseXml(stylesXml);
    const walk = (element: XmlElement) => {
      for (const child of element.children) {
        if (child.name === 'Style' && child.attrs.ID) {
          styleNames.set(child.attrs.ID.toLowerCase(), child.attrs.Name ?? '');
        } else walk(child);
      }
    };
    walk(styles);
  }
  const labels = new Map<string, string>();
  for (const label of kids(kid(kid(project, 'LabelSettings'), 'Labels'), 'Label')) {
    if (label.attrs.ID && label.attrs.ID !== '-1') labels.set(label.attrs.ID, label.text.trim());
  }
  const statuses = new Map<string, string>();
  for (const status of kids(kid(kid(project, 'StatusSettings'), 'StatusItems'), 'Status')) {
    if (status.attrs.ID && status.attrs.ID !== '-1')
      statuses.set(status.attrs.ID, status.text.trim());
  }

  const warnings = new Set<string>();
  const skipped: ScrivenerSkipped = {
    pictures: 0,
    pdfs: 0,
    webPages: 0,
    otherFiles: 0,
    trash: 0,
    templates: 0,
    empty: 0,
    emptyFolders: 0,
    annotations: 0,
    footnotes: 0,
    scenesWithNotes: 0,
  };
  const limit = { docs: 0 };
  const loader = makeLoader(set, styleNames, labels, statuses, warnings, limit);
  const top = kids(binder, 'BinderItem').map(readItem);

  // --- The manuscript ---------------------------------------------------------------------
  const draft = top.find((item) => item.type === 'DraftFolder');
  let manuscript: ManuscriptPlan | null = null;
  if (draft) {
    const plan: ManuscriptPlan = {
      bookTitle: name,
      nodes: [],
      parts: 0,
      chapters: 0,
      scenes: 0,
      words: 0,
      flattened: 0,
    };
    const add = (node: PlanNode): number => {
      plan.nodes.push(node);
      if (node.kind === 'part') plan.parts++;
      else if (node.kind === 'chapter') plan.chapters++;
      else {
        plan.scenes++;
        plan.words += node.words;
      }
      return plan.nodes.length - 1;
    };

    /** A scene from a document, or null when it has nothing in it. */
    const sceneOf = (item: Item, parent: number, prefix: string[]): PlanNode | null => {
      if (limit.docs >= MAX_SCRIVENER_DOCS) return null;
      if (!isTextItem(item)) {
        countMedia(item, skipped);
        return null;
      }
      const loaded = loader.load(item);
      if (!loaded.hasFile && !loaded.hasContent) {
        if (item.children.length === 0) skipped.empty++;
        return null;
      }
      if (!loaded.hasContent) {
        skipped.empty++;
        return null;
      }
      const extras = [
        ...(loaded.notes ? [{ heading: 'Notes from Scrivener', doc: loaded.notes }] : []),
        ...(loaded.annotations.length
          ? [{ heading: 'Annotations from the text', list: loaded.annotations }]
          : []),
        ...(loaded.footnotes.length ? [{ heading: 'Footnotes', list: loaded.footnotes }] : []),
      ];
      skipped.annotations += loaded.annotations.length;
      skipped.footnotes += loaded.footnotes.length;
      if (loaded.notes) skipped.scenesWithNotes++;
      let body = withNotes(loaded.body, extras);
      const fit = fitBody(body);
      if (fit.cut) warnings.add('A very long scene was cut short.');
      body = fit.doc;
      const title =
        [...prefix, loaded.title || firstWords(loaded.body ? bodyText(loaded.body) : '')]
          .filter(Boolean)
          .join(': ') || 'Untitled scene';
      return {
        kind: 'scene',
        title: title.slice(0, 200),
        parent,
        summary: loaded.summary,
        body,
        words: loaded.words,
      };
    };

    /** Every document under `item` as a scene of one chapter, nested folders flattened. */
    const scenesInto = (chapter: number, item: Item, prefix: string[]) => {
      for (const child of item.children) {
        const nested = isFolderType(child.type) || child.children.length > 0;
        const scene = isFolderType(child.type) ? null : sceneOf(child, chapter, prefix);
        if (scene) {
          add(scene);
          if (prefix.length > 0) plan.flattened++;
        }
        // A folder (or a document with documents under it) inside a chapter: what is in it moves
        // up into the chapter, its scenes named for it.
        if (nested) scenesInto(chapter, child, [...prefix, child.title.trim()].filter(Boolean));
      }
    };

    /** A chapter from a folder, or from a document with documents under it. */
    const chapterOf = (item: Item, parent: number) => {
      const index = add({
        kind: 'chapter',
        title: item.title.trim().slice(0, 200) || 'Untitled chapter',
        parent,
        summary: '',
        body: null,
        words: 0,
      });
      const before = plan.scenes;
      if (!isFolderType(item.type)) {
        const own = sceneOf(item, index, []);
        if (own) add(own);
      }
      scenesInto(index, item, []);
      if (plan.scenes === before) {
        // Nothing in it: take the chapter back out.
        plan.nodes.splice(index, 1);
        plan.chapters--;
        skipped.emptyFolders++;
      }
    };

    /** Documents that sit loose (not in a chapter) go into a chapter made for them. */
    const looseInto = (parent: number, items: Item[], base: string) => {
      // A second run of loose documents under the same parent gets a number.
      const same = plan.nodes.filter(
        (node) => node.kind === 'chapter' && node.parent === parent && node.title.startsWith(base),
      ).length;
      const title = same > 0 ? `${base} ${same + 1}` : base;
      const index = add({
        kind: 'chapter',
        title,
        parent,
        summary: '',
        body: null,
        words: 0,
      });
      const before = plan.scenes;
      for (const item of items) {
        const scene = sceneOf(item, index, []);
        if (scene) add(scene);
      }
      if (plan.scenes === before) {
        plan.nodes.splice(index, 1);
        plan.chapters--;
      }
    };

    const place = (items: Item[], parent: number, inPart: boolean, loose: string) => {
      let run: Item[] = [];
      const flush = () => {
        if (run.length) looseInto(parent, run, loose);
        run = [];
      };
      for (const item of items) {
        if (plan.nodes.length >= MAX_SCRIVENER_NODES || limit.docs >= MAX_SCRIVENER_DOCS) {
          warnings.add('The project is very large, so only its first part was read.');
          break;
        }
        const height = heightOf(item);
        if (height === 0) {
          run.push(item);
          continue;
        }
        flush();
        if (!inPart && height >= 2) {
          const part = add({
            kind: 'part',
            title: item.title.trim().slice(0, 200) || 'Untitled part',
            parent,
            summary: '',
            body: null,
            words: 0,
          });
          const before = plan.nodes.length;
          // A part's own text (a document with documents under it) is not carried.
          place(item.children, part, true, 'Scenes');
          if (plan.nodes.length === before) {
            plan.nodes.splice(part, 1);
            plan.parts--;
            skipped.emptyFolders++;
          }
        } else chapterOf(item, parent);
      }
      flush();
    };

    place(draft.children, -1, false, draft.title.trim() || 'Manuscript');
    manuscript = plan.scenes > 0 ? plan : null;
    if (!manuscript)
      warnings.add('The Draft folder has no text in it, so there is no manuscript to bring in.');
  } else {
    warnings.add(
      'This project has no Draft (Manuscript) folder, so there is no manuscript to bring in.',
    );
  }

  // --- Folders outside the manuscript ---------------------------------------------------------
  const groups: ScrivenerGroup[] = [];
  const loose: Item[] = [];
  const docsOf = (root: Item): ScrivenerDoc[] => {
    const out: ScrivenerDoc[] = [];
    const walk = (item: Item, path: string[]) => {
      for (const child of item.children) {
        if (limit.docs >= MAX_SCRIVENER_DOCS || out.length >= MAX_SCRIVENER_ENTRIES) return;
        if (isFolderType(child.type)) {
          if (/template/i.test(child.type)) {
            skipped.templates += child.children.reduce((sum, grand) => sum + countAll(grand), 0);
            continue;
          }
          walk(child, [...path, child.title.trim()]);
          continue;
        }
        if (!isTextItem(child)) {
          countMedia(child, skipped);
          continue;
        }
        const loaded = loader.load(child);
        if (loaded.hasContent) {
          out.push({
            title: (
              loaded.title ||
              firstWords(loaded.body ? bodyText(loaded.body) : '') ||
              'Untitled'
            ).slice(0, 200),
            folder: path.filter(Boolean).join(' / '),
            summary: loaded.summary,
            body: loaded.body,
            notes: loaded.notes,
            tags: loader.tagsOf(child),
            words: loaded.words,
          });
        } else skipped.empty++;
        if (child.children.length) walk(child, [...path, child.title.trim()]);
      }
    };
    walk(root, []);
    return out;
  };

  for (const item of top) {
    if (item.type === 'DraftFolder') continue;
    if (item.type === 'TrashFolder') {
      skipped.trash += item.children.reduce((sum, child) => sum + countAll(child), 0);
      continue;
    }
    if (/template/i.test(item.type)) {
      skipped.templates += item.children.reduce((sum, child) => sum + countAll(child), 0);
      continue;
    }
    if (isFolderType(item.type)) {
      const title = item.title.trim() || 'Untitled folder';
      const isResearch = item.type === 'ResearchFolder';
      const kind: ScrivenerGroupKind = isResearch
        ? 'research'
        : CHARACTER_FOLDER.test(title)
          ? 'characters'
          : PLACE_FOLDER.test(title)
            ? 'places'
            : 'other';
      const docs = docsOf(item);
      groups.push({
        id: item.uuid || item.legacyId || title,
        title,
        kind,
        suggestedTypeKey:
          kind === 'characters'
            ? 'character'
            : kind === 'places'
              ? 'location'
              : kind === 'research'
                ? 'lore_article'
                : '',
        docs,
      });
    } else if (isTextItem(item)) loose.push(item);
    else countMedia(item, skipped);
  }
  if (loose.length) {
    const holder: Item = {
      uuid: '',
      legacyId: '',
      type: 'Folder',
      title: 'Documents outside any folder',
      label: '',
      status: '',
      keywords: [],
      children: loose,
    };
    const docs = docsOf(holder);
    if (docs.length) {
      groups.push({
        id: 'loose',
        title: holder.title,
        kind: 'other',
        suggestedTypeKey: '',
        docs,
      });
    }
  }

  if (limit.docs >= MAX_SCRIVENER_DOCS) {
    warnings.add('The project is very large, so only the first documents were read.');
  }
  return {
    name,
    version,
    manuscript,
    groups: groups.filter((group) => group.docs.length > 0),
    skipped,
    warnings: [...warnings],
  };
}

// ---------------------------------------------------------------------------------------------
// Bodies.

interface Block {
  type?: string;
  text?: string;
  content?: Block[];
  marks?: { type: string }[];
  [key: string]: unknown;
}

function bodyText(doc: RichTextDoc): string {
  const out: string[] = [];
  const walk = (node: Block) => {
    if (typeof node.text === 'string') out.push(node.text);
    for (const child of node.content ?? []) walk(child);
    if (node.type === 'paragraph' || node.type === 'heading') out.push('\n');
  };
  walk(doc as Block);
  return out.join('').trim();
}

const paragraph = (text: string): Block => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});

type Extra = { heading: string; doc?: RichTextDoc; list?: string[] };

/**
 * A scene's text with Scrivener's side material (the notes page, annotations typed into the
 * text, footnotes) kept at the end in a block only the GM sees; a copy for beta readers leaves
 * secret blocks out. Nothing is made when there is no side material.
 */
export function withNotes(body: RichTextDoc | null, extras: readonly Extra[]): RichTextDoc | null {
  if (extras.length === 0) return body;
  const inside: Block[] = [];
  for (const extra of extras) {
    inside.push({
      type: 'heading',
      attrs: { level: 3 },
      content: [{ type: 'text', text: extra.heading }],
    });
    if (extra.doc) inside.push(...((extra.doc.content ?? []) as Block[]));
    if (extra.list) {
      inside.push({
        type: 'bulletList',
        content: extra.list.map((item) => ({ type: 'listItem', content: [paragraph(item)] })),
      });
    }
  }
  const content = [...((body?.content ?? []) as Block[]), { type: 'secretBlock', content: inside }];
  return { type: 'doc', content } as RichTextDoc;
}

// ---------------------------------------------------------------------------------------------
// From a plan to what the server takes, and from a group to Markdown notes.

/** The whole tree as nodes for the server, the book first; parents are positions in the list. */
export function planToImportNodes(
  plan: ManuscriptPlan,
  bookTitle = plan.bookTitle,
): ManuscriptImportNodeInput[] {
  const title = clean(bookTitle).slice(0, 200) || plan.bookTitle;
  return [
    { kind: 'book', title, summary: '', body: null, parentIndex: null, parentId: null },
    ...plan.nodes.map((node): ManuscriptImportNodeInput => ({
      kind: node.kind,
      title: node.title,
      summary: node.summary,
      body: node.kind === 'scene' ? node.body : null,
      parentIndex: node.parent + 1,
      parentId: null,
    })),
  ];
}

const MAX_NOTE_CHARS = 190_000;

/** The document without the marks Markdown has no way to write. */
function withoutMarks(doc: RichTextDoc | null, drop: readonly string[]): RichTextDoc | null {
  if (!doc) return doc;
  const walk = (node: Block): Block => {
    const next: Block = { ...node };
    if (node.marks) next.marks = node.marks.filter((mark) => !drop.includes(mark.type));
    if (next.marks && next.marks.length === 0) delete next.marks;
    if (node.content) next.content = node.content.map(walk);
    return next;
  };
  return walk(doc as Block) as RichTextDoc;
}

export interface ScrivenerNote {
  path: string;
  content: string;
}

const safeSegment = (value: string) =>
  clean(value.replace(/[\\/:*?"<>|]+/g, ' ')).slice(0, 120) || 'Untitled';

/**
 * Markdown notes for the entry importer, one per document of the group, all of the type
 * `typeKey`. The synopsis becomes the summary, labels, status and keywords become tags, and the
 * notes page is added under a heading. Names are made different within the group.
 */
export function groupToNotes(group: ScrivenerGroup, typeKey: string): ScrivenerNote[] {
  const used = new Set<string>();
  return group.docs.map((doc) => {
    let title = doc.title;
    for (let n = 2; used.has(title.toLowerCase()); n++) title = `${doc.title} (${n})`;
    used.add(title.toLowerCase());
    const front = [`type: ${typeKey}`, `title: ${clean(title.replace(/[\r\n]+/g, ' '))}`];
    if (doc.summary) front.push(`summary: ${doc.summary}`);
    if (doc.tags.length) front.push(`tags: [${doc.tags.join(', ')}]`);
    const parts = [richTextToMarkdown(withoutMarks(doc.body, ['underline', 'strike']))];
    const notes = richTextToMarkdown(withoutMarks(doc.notes, ['underline', 'strike']));
    if (notes) parts.push(`## Notes from Scrivener\n\n${notes}`);
    let content = `---\n${front.join('\n')}\n---\n\n${parts.filter(Boolean).join('\n\n')}`;
    if (content.length > MAX_NOTE_CHARS) content = content.slice(0, MAX_NOTE_CHARS);
    return { path: `${safeSegment(typeKey)}/${safeSegment(title)}.md`, content };
  });
}
