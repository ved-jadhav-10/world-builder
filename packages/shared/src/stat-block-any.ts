import { z } from 'zod';
import {
  isPf2eStatBlockValue,
  pf2eStatBlockFeatureSections,
  pf2eStatBlockMarkdown,
  pf2eStatBlockSchema,
  pf2eStatBlockSections,
  pf2eStatBlockSummary,
  pf2eStatBlockText,
  readPf2eStatBlock,
  type Pf2eStatBlock,
} from './pf2e-stat-block';
import {
  readStatBlock,
  statBlockFeatureSections,
  statBlockMarkdown,
  statBlockSchema,
  statBlockSections,
  statBlockSummary,
  statBlockText,
  type StatBlock,
} from './stat-block';

/*
 * A `statBlock` field holds a stat block of either game system. A value marked `system: 'pf2e'`
 * is a Pathfinder 2e one; every other value is a D&D 5e one, read exactly as before. Everything
 * that handles a stat block without caring which game it is for (saving, summaries, exports, the
 * roster) goes through this file.
 */

export type StatBlockSystem = 'dnd5e' | 'pf2e';

export type AnyStatBlock =
  { system: 'dnd5e'; block: StatBlock } | { system: 'pf2e'; block: Pf2eStatBlock };

/** The schema a `statBlock` field's value is checked with: the game system's own strict one. */
export const anyStatBlockSchema = z.unknown().transform((value, ctx) => {
  const schema = isPf2eStatBlockValue(value) ? pf2eStatBlockSchema : statBlockSchema;
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data as StatBlock | Pf2eStatBlock;
  for (const issue of parsed.error.issues) {
    ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  }
  return z.NEVER;
});

/** Reads a stored value as a stat block of either system, or null when it is neither. Never throws. */
export function readAnyStatBlock(value: unknown): AnyStatBlock | null {
  if (isPf2eStatBlockValue(value)) {
    const block = readPf2eStatBlock(value);
    return block ? { system: 'pf2e', block } : null;
  }
  const block = readStatBlock(value);
  return block ? { system: 'dnd5e', block } : null;
}

/** One line for a list or a search result. */
export function anyStatBlockSummary(value: AnyStatBlock): string {
  return value.system === 'pf2e'
    ? pf2eStatBlockSummary(value.block)
    : statBlockSummary(value.block);
}

/** The standing lines and the lists of features, as label and text, for a printed copy. */
export function anyStatBlockParts(value: AnyStatBlock): {
  sections: { label: string; text: string }[];
  features: { label: string; text: string }[];
  source: string;
} {
  return value.system === 'pf2e'
    ? {
        sections: pf2eStatBlockSections(value.block),
        features: pf2eStatBlockFeatureSections(value.block),
        source: value.block.source,
      }
    : {
        sections: statBlockSections(value.block),
        features: statBlockFeatureSections(value.block),
        source: value.block.source,
      };
}

export const anyStatBlockText = (value: AnyStatBlock): string =>
  value.system === 'pf2e' ? pf2eStatBlockText(value.block) : statBlockText(value.block);

export const anyStatBlockMarkdown = (value: AnyStatBlock): string =>
  value.system === 'pf2e' ? pf2eStatBlockMarkdown(value.block) : statBlockMarkdown(value.block);
