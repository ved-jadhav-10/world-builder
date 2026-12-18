import { z } from 'zod';
import { idSchema } from './common';
import { MAX_PROMPT_LENGTH, MIN_PROMPT_LENGTH } from '../prompts';

/*
 * Writing challenges (M110). A site administrator sets a title, dates and a list of prompts.
 * Anyone signed in can join with a world they own or co-GM, and links one entry of that world as
 * their answer to each prompt. The public challenge page names an answer only when a signed-out
 * reader of that world's wiki could read the entry right now; the server decides that with the
 * wiki's own code (modules/challenges). Nothing here carries an entry's text.
 */

export const MAX_CHALLENGE_PROMPTS = 20;
export const MAX_CHALLENGE_TITLE = 120;
export const MAX_CHALLENGE_DESCRIPTION = 2000;
export const MAX_FEATURED_NOTE = 200;
/** The most participants named on one challenge page (the rest are only counted). */
export const MAX_LISTED_PARTICIPANTS = 100;

export const CHALLENGE_STATUSES = ['upcoming', 'running', 'ended'] as const;
export type ChallengeStatus = (typeof CHALLENGE_STATUSES)[number];

const daySchema = z.iso.date('Pick a date');

/**
 * Where one prompt of a challenge comes from: a built-in prompt by id (its words are copied in)
 * or the administrator's own words.
 */
export const challengePromptInputSchema = z.union([
  z.object({ builtIn: z.string().min(1).max(40) }),
  z.object({
    text: z
      .string()
      .trim()
      .min(MIN_PROMPT_LENGTH, 'Write a few more words')
      .max(MAX_PROMPT_LENGTH, `Keep it under ${MAX_PROMPT_LENGTH} characters`),
  }),
]);
export type ChallengePromptInput = z.infer<typeof challengePromptInputSchema>;

const challengeFields = {
  title: z.string().trim().min(1, 'Give the challenge a title').max(MAX_CHALLENGE_TITLE),
  description: z.string().trim().max(MAX_CHALLENGE_DESCRIPTION),
  startsOn: daySchema,
  endsOn: daySchema,
};

const endsAfterStart = (value: { startsOn?: string | undefined; endsOn?: string | undefined }) =>
  !value.startsOn || !value.endsOn || value.endsOn >= value.startsOn;
const endsAfterStartIssue = {
  message: 'The end date cannot be before the start date',
  path: ['endsOn'],
};

export const challengeCreateSchema = z
  .object({
    ...challengeFields,
    description: challengeFields.description.default(''),
    prompts: z
      .array(challengePromptInputSchema)
      .min(1, 'Add at least one prompt')
      .max(MAX_CHALLENGE_PROMPTS),
  })
  .refine(endsAfterStart, endsAfterStartIssue);
export type ChallengeCreateInput = z.input<typeof challengeCreateSchema>;

export const challengeUpdateSchema = z
  .object({
    title: challengeFields.title.optional(),
    description: challengeFields.description.optional(),
    startsOn: challengeFields.startsOn.optional(),
    endsOn: challengeFields.endsOn.optional(),
    /** Replaces the prompts; only while nobody has joined. */
    prompts: z.array(challengePromptInputSchema).min(1).max(MAX_CHALLENGE_PROMPTS).optional(),
  })
  .refine(endsAfterStart, endsAfterStartIssue);
export type ChallengeUpdateInput = z.input<typeof challengeUpdateSchema>;

export const challengeJoinSchema = z.object({ worldId: idSchema });
export type ChallengeJoinInput = z.infer<typeof challengeJoinSchema>;

export const challengeAnswerSchema = z.object({ entityId: idSchema });
export type ChallengeAnswerInput = z.infer<typeof challengeAnswerSchema>;

/** The state of a challenge on a UTC day: both ends count (it runs through the end date). */
export function challengeStatus(startsOn: string, endsOn: string, today: string): ChallengeStatus {
  if (today < startsOn) return 'upcoming';
  if (today > endsOn) return 'ended';
  return 'running';
}

/** Whole days from `today` to the end date: 0 on the last day, negative once it is over. */
export function daysLeft(endsOn: string, today: string): number {
  return Math.round(
    (Date.parse(`${endsOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
}

/** "Ends today", "Ends tomorrow", "3 days left"; empty once it is over. */
export function daysLeftLabel(endsOn: string, today: string): string {
  const left = daysLeft(endsOn, today);
  if (left < 0) return '';
  if (left === 0) return 'Ends today';
  if (left === 1) return 'Ends tomorrow';
  return `${left} days left`;
}

/** A challenge in a list. Counts only: no names. */
export interface ChallengeSummary {
  id: string;
  title: string;
  description: string;
  startsOn: string;
  endsOn: string;
  status: ChallengeStatus;
  promptCount: number;
  participantCount: number;
  /** For a signed-in person: whether they have joined. */
  joined: boolean;
}

/** An answer a signed-out reader of the world's wiki may see: the entry's name, type and place. */
export interface ChallengePublicAnswer {
  worldName: string;
  worldSlug: string;
  entryId: string;
  entryName: string;
  typeName: string;
}

export interface ChallengePromptView {
  id: string;
  text: string;
  /** Answers anyone may see. */
  answers: ChallengePublicAnswer[];
  /** Answers that exist but are not shown (no names, no worlds), not counting the person's own. */
  privateCount: number;
}

/** A participant whose wiki is open and who has at least one answer shown. */
export interface ChallengeParticipant {
  worldName: string;
  worldSlug: string;
  /** Prompts answered with an entry shown above. */
  shownAnswers: number;
  /** Every prompt has an answer (shown or not). */
  finished: boolean;
}

/** The person's own answer: always listed for them, with whether the public could see it. */
export interface ChallengeMyAnswer {
  promptId: string;
  entryId: string;
  entryName: string;
  typeName: string;
  shown: boolean;
}

export interface ChallengeMine {
  worldId: string;
  worldSlug: string;
  worldName: string;
  answers: ChallengeMyAnswer[];
  finished: boolean;
}

export interface ChallengeDetail extends ChallengeSummary {
  prompts: ChallengePromptView[];
  /** Participants with at least one answer shown (most recent first, at most MAX_LISTED_PARTICIPANTS). */
  participants: ChallengeParticipant[];
  /** Everyone else who joined: counted, never named. */
  otherParticipants: number;
  mine: ChallengeMine | null;
}

/** What the worlds page shows about a challenge the person joined. */
export interface MyChallenge {
  id: string;
  title: string;
  endsOn: string;
  status: ChallengeStatus;
  answered: number;
  promptCount: number;
  worldName: string;
}

export const featuredInputSchema = z.object({
  note: z.string().trim().max(MAX_FEATURED_NOTE).default(''),
});
export type FeaturedInput = z.input<typeof featuredInputSchema>;

/** What the signed-in person's `/account/me` says. */
export interface MeResponse {
  id: string;
  name: string;
  email: string;
  isAdmin: boolean;
}

/** One featured world as an administrator sees it, including one that no longer qualifies. */
export interface FeaturedWorldAdminItem {
  slug: string;
  name: string;
  note: string;
  /** Whether it is on the discover page's Featured row right now. */
  shown: boolean;
}
