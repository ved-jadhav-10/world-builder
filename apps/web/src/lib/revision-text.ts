import {
  richTextBlocks,
  type EntityRevisionContent,
  type EntityType,
  type SceneRevisionContent,
} from '@atlas/shared';

export const formatValue = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '';
  if (Array.isArray(value)) return value.map(formatValue).filter(Boolean).join(', ');
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

/** An entry as lines of text, so two versions can be compared. */
export function entityBlocks(content: EntityRevisionContent, type: EntityType | undefined) {
  const labels = new Map((type?.fieldSchema ?? []).map((f) => [f.key, f.label]));
  const blocks = [`Name: ${content.name}`];
  if (content.aliases.length > 0) blocks.push(`Also known as: ${content.aliases.join(', ')}`);
  if (content.summary) blocks.push(`Summary: ${content.summary}`);
  for (const [key, value] of Object.entries(content.fields)) {
    const text = formatValue(value);
    if (text) blocks.push(`${labels.get(key) ?? key}: ${text}`);
  }
  if (content.startDay !== null)
    blocks.push(`${type?.startLabel ?? 'Starts'}: day ${content.startDay}`);
  if (content.endDay !== null) blocks.push(`${type?.endLabel ?? 'Ends'}: day ${content.endDay}`);
  return [...blocks, ...richTextBlocks(content.body)];
}

export function sceneBlocks(content: SceneRevisionContent) {
  const blocks = [`Title: ${content.title}`];
  if (content.summary) blocks.push(`Summary: ${content.summary}`);
  return [...blocks, ...richTextBlocks(content.body)];
}

const PLAIN_LABELS: Record<string, string> = {
  name: 'Name',
  aliases: 'Also known as',
  summary: 'Summary',
  title: 'Title',
  startDay: 'Starts',
  endDay: 'Ends',
};

/** What a single value that can be brought back is called: "Rank", "Summary". */
export function partLabel(key: string, type?: EntityType): string {
  if (key === 'startDay') return type?.startLabel ?? PLAIN_LABELS.startDay!;
  if (key === 'endDay') return type?.endLabel ?? PLAIN_LABELS.endDay!;
  if (key.startsWith('field:')) {
    const field = key.slice('field:'.length);
    return type?.fieldSchema.find((f) => f.key === field)?.label ?? field;
  }
  return PLAIN_LABELS[key] ?? key;
}

/** A value that can be brought back, as the writer reads it. */
export function partValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'empty';
  if ((key === 'startDay' || key === 'endDay') && typeof value === 'number') return `day ${value}`;
  return formatValue(value) || 'empty';
}
