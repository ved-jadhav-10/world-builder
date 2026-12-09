/*
 * What a live document is called: `scene:<id>` for the text of a scene, `entity:<id>` for the
 * article of an entry. The name says only which row to open; who may open it is decided by
 * data.ts from the database, never from the name.
 */

export const DOC_KINDS = ['scene', 'entity'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

export interface DocTarget {
  kind: DocKind;
  id: string;
}

const NAME = /^(scene|entity):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export const docName = (target: DocTarget) => `${target.kind}:${target.id}`;

/** The row a document name points at, or null for anything that is not exactly such a name. */
export function parseDocName(name: string): DocTarget | null {
  const match = NAME.exec(name);
  return match ? { kind: match[1] as DocKind, id: match[2]! } : null;
}
