import { BookCopy, FileText, Shapes, Table2 } from 'lucide-react';
import {
  describeFieldValue,
  type LibraryItemKind,
  type LibrarySnapshot,
  type LibrarySummary,
} from '@atlas/shared';

/** The libraries a person can add to: their own, and shared ones where they are an editor. */
export const writableLibraries = (libraries: readonly LibrarySummary[]): LibrarySummary[] =>
  libraries.filter((library) => library.role === 'owner' || library.role === 'editor');

/** The library to offer first: the personal one. */
export const defaultLibrary = (libraries: readonly LibrarySummary[]): LibrarySummary | undefined =>
  libraries.find((library) => library.kind === 'personal') ?? libraries[0];

interface DocNode {
  type?: string;
  text?: string;
  content?: DocNode[];
}

/**
 * The words of a saved article, for a preview: paragraphs on their own lines, a secret block's
 * words marked "Secret:" so the GM can see what the copy holds. Cut to `max` characters.
 */
export function docPreviewText(doc: unknown, max = 600): string {
  const lines: string[] = [];
  const walk = (node: DocNode, secret: boolean) => {
    const isSecret = secret || node.type === 'secretBlock';
    if (typeof node.text === 'string') {
      lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + node.text;
      return;
    }
    const block = node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem';
    if (block) lines.push(isSecret ? 'Secret: ' : '');
    for (const child of node.content ?? []) walk(child, isSecret);
  };
  if (doc && typeof doc === 'object') walk(doc as DocNode, false);
  const text = lines
    .map((line) => line.trim())
    .filter((line) => line && line !== 'Secret:')
    .join('\n');
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/** The field values of an entry or template item as label and words, for a preview. */
export function fieldPreview(snapshot: LibrarySnapshot): { label: string; value: string }[] {
  if (snapshot.kind !== 'entry' && snapshot.kind !== 'template') return [];
  return snapshot.type.fieldSchema.flatMap((field) => {
    const value = describeFieldValue(snapshot.fields[field.key]);
    return value ? [{ label: field.label, value }] : [];
  });
}

export const ITEM_KIND_ORDER: LibraryItemKind[] = ['entry', 'table', 'type', 'template'];

/** "3 items", "1 item". */
export const itemCountLabel = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;

/** A size in plain words: "812 bytes", "14 KB". */
export function bytesLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  return `${Math.round(bytes / 1024)} KB`;
}

export const ITEM_KIND_ICONS: Record<LibraryItemKind, typeof FileText> = {
  entry: FileText,
  table: Table2,
  type: Shapes,
  template: BookCopy,
};

/** What a person is in a library, in words. */
export function libraryRoleLabel(library: LibrarySummary): string {
  if (library.kind === 'personal') return 'Only you';
  return library.role === 'owner' ? 'You own it' : library.role === 'editor' ? 'Editor' : 'Viewer';
}
