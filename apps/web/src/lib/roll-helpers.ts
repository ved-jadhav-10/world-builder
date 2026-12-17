import { describeProblems, parseDice, type EntityType, type TableQuestion } from '@atlas/shared';

/** Answers as sent to the server: trimmed, and a blank one left out (the server picks for it). */
export function answersToSend(draft: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [question, answer] of Object.entries(draft)) {
    const trimmed = answer.trim();
    if (trimmed) out[question] = trimmed;
  }
  return out;
}

/** Whether a question can be left blank: only when there are choices to pick one from. */
export const canLeaveBlank = (question: TableQuestion): boolean =>
  question.choices !== null && question.choices.length > 0;

/** Whether the roller may go ahead: every question that has no choices needs an answer. */
export function questionsAnswered(
  questions: readonly TableQuestion[],
  draft: Record<string, string>,
): boolean {
  return questions.every((q) => canLeaveBlank(q) || (draft[q.name] ?? '').trim() !== '');
}

/** What is wrong with the text of one row, in words, for the table editor. */
export const rowProblems = (text: string): string[] =>
  describeProblems(text, (expression) => {
    const parsed = parseDice(expression);
    return parsed.ok ? null : parsed.error;
  });

/** The type a result is most likely saved as: a lore article when the world has one. */
export function defaultSaveType(types: readonly EntityType[]): string {
  return (types.find((t) => t.key === 'lore_article') ?? types[0])?.id ?? '';
}

/** A link inside the world to an entry a roll picked. */
export const entryLink = (base: string, entryId: string): string => `${base}/e/${entryId}`;

/**
 * Who is rolling here: the GM (owner or co-GM, in their own view), a player (really one, not a GM
 * previewing), or nobody. Readers and commenters read the roll log but do not roll, and a preview
 * cannot change anything.
 */
export function rollerKind(args: {
  role: string;
  audience: string;
  previewing: boolean;
  canEdit: boolean;
}): 'gm' | 'player' | null {
  if (args.previewing) return null;
  if (args.canEdit && args.audience === 'gm') return 'gm';
  if (args.role === 'player' && args.audience === 'player') return 'player';
  return null;
}
