import { randomUUID } from 'node:crypto';
import type { RichTextDoc } from '@atlas/shared';

const UUID_PART = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_ANYWHERE = new RegExp(UUID_PART, 'gi');
const UUID_EXACT = new RegExp(`^${UUID_PART}$`, 'i');
/** What an id found inside running text becomes when its target did not come along. */
export const NO_ID = '00000000-0000-0000-0000-000000000000';

/** Returned by `remapJson` for a value that points at something not copied. */
export const DROP = Symbol('drop');

/**
 * Old id to new id for one copy. `know` notes every id of the source world (copied or not), so a
 * reference to something that stays behind is told apart from an id that was never ours.
 */
export class IdMap {
  private readonly forward = new Map<string, string>();
  private readonly old = new Set<string>();

  know(oldId: string): void {
    this.old.add(oldId.toLowerCase());
  }

  /** Gives a copied row its new id. */
  assign(oldId: string): string {
    const id = randomUUID();
    this.forward.set(oldId.toLowerCase(), id);
    this.old.add(oldId.toLowerCase());
    return id;
  }

  /** The new id of a copied row, or undefined when it was not copied. */
  get(oldId: string | null | undefined): string | undefined {
    return oldId ? this.forward.get(oldId.toLowerCase()) : undefined;
  }

  isOld(id: string): boolean {
    return this.old.has(id.toLowerCase());
  }

  /** Links to this world's pages that were typed or pasted into text move to the copy's address. */
  private slugs: { from: string; to: string } | undefined;

  moveSlug(from: string, to: string): void {
    this.slugs = { from, to };
  }

  /** `/w/old-slug/e/…` becomes `/w/new-slug/e/…` (only whole path parts, so `/w/old-slug-2` is left). */
  rewriteSlug(text: string): string {
    if (!this.slugs) return text;
    const { from, to } = this.slugs;
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.replace(new RegExp(`/w/${escaped}(?![A-Za-z0-9_-])`, 'g'), () => `/w/${to}`);
  }
}

/**
 * Walks any JSON value and points every id in it into the new world. A value that is exactly the id
 * of something not copied is dropped (the key goes, the array item goes); an id inside a longer
 * string, such as a link's address, becomes the empty id so nothing of the old world is left.
 */
export function remapJson(value: unknown, ids: IdMap): unknown {
  if (typeof value === 'string') {
    if (UUID_EXACT.test(value)) {
      const mapped = ids.get(value);
      if (mapped) return mapped;
      return ids.isOld(value) ? DROP : value;
    }
    return ids.rewriteSlug(
      value.replace(UUID_ANYWHERE, (found) => {
        const mapped = ids.get(found);
        if (mapped) return mapped;
        return ids.isOld(found) ? NO_ID : found;
      }),
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => remapJson(item, ids)).filter((item) => item !== DROP);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const newKey = remapJson(key, ids);
      const newItem = remapJson(item, ids);
      if (newKey === DROP || newItem === DROP) continue;
      out[newKey as string] = newItem;
    }
    return out;
  }
  return value;
}

/** `remapJson` for something that is always an object or an array: it can never be dropped whole. */
export const remapObject = <T>(value: T, ids: IdMap): T => remapJson(value, ids) as T;

interface DocNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: unknown[];
}

/** Embeds that mean nothing without the thing they show. */
const EMBED_ATTRS: Record<string, string> = { mapEmbed: 'mapId', tableRoll: 'tableId' };

function dropBrokenEmbeds(nodes: unknown[]): unknown[] {
  const kept: unknown[] = [];
  for (const raw of nodes) {
    const node = raw as DocNode;
    const attr = node && typeof node === 'object' ? EMBED_ATTRS[node.type ?? ''] : undefined;
    if (attr && !node.attrs?.[attr]) continue;
    if (node && typeof node === 'object' && Array.isArray(node.content)) {
      kept.push({ ...node, content: dropBrokenEmbeds(node.content) });
    } else {
      kept.push(raw);
    }
  }
  return kept;
}

/**
 * A written document (an entry's body, a scene) in the new world: ids in embeds (a map, a rollable
 * table, a spoiler block's chapter) point at the copies, and an embed whose target was not copied
 * is taken out rather than left empty. A spoiler block whose chapter was not copied is left
 * with no chapter chosen, which keeps it hidden from readers.
 */
export function remapDoc(doc: RichTextDoc | null, ids: IdMap): RichTextDoc | null {
  if (!doc) return null;
  const mapped = remapObject(doc, ids);
  if (!Array.isArray(mapped.content)) return mapped;
  return { ...mapped, content: dropBrokenEmbeds(mapped.content) };
}
