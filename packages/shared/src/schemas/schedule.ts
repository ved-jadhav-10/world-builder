import { z } from 'zod';
import { idSchema } from './common';

/*
 * Session scheduling (M104). A GM proposes real-world times for a session, the players answer
 * yes, maybe or no, and the GM confirms one. Times are moments in time (UTC); each page shows
 * them in the time zone of the browser it is open in.
 */

export const POLL_STATUSES = ['open', 'closed', 'scheduled', 'cancelled'] as const;
export type PollStatus = (typeof POLL_STATUSES)[number];

export const POLL_ANSWERS = ['yes', 'maybe', 'no'] as const;
export type PollAnswerValue = (typeof POLL_ANSWERS)[number];

export const POLL_ANSWER_LABELS: Record<PollAnswerValue, string> = {
  yes: 'Yes',
  maybe: 'Maybe',
  no: 'No',
};

export const MAX_POLL_OPTIONS = 8;
export const MIN_SESSION_MINUTES = 15;
export const MAX_SESSION_MINUTES = 720;
export const DEFAULT_SESSION_MINUTES = 180;
export const MAX_POLL_LABEL_LENGTH = 120;
export const MAX_POLL_NOTE_LENGTH = 500;
export const MAX_ANSWER_COMMENT_LENGTH = 200;
/** Polls that are open or closed at once, so a runaway script cannot fill a world. */
export const MAX_ACTIVE_POLLS = 10;

/** A time with an offset or a Z, kept as the moment it names, in UTC. */
const instantSchema = z.iso
  .datetime({ offset: true, message: 'Pick a date and time' })
  .transform((value) => new Date(value).toISOString());

const labelSchema = z
  .string()
  .trim()
  .min(1, 'Give the session a name the players can see')
  .max(MAX_POLL_LABEL_LENGTH);
const noteSchema = z.string().trim().max(MAX_POLL_NOTE_LENGTH);

export const pollOptionInputSchema = z.object({
  startsAt: instantSchema,
  durationMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(MAX_SESSION_MINUTES),
});
export type PollOptionInput = z.input<typeof pollOptionInputSchema>;

export const sessionPollCreateSchema = z
  .object({
    /** What players, the calendar and Discord call the session. Never the entry's own name. */
    label: labelSchema,
    note: noteSchema.default(''),
    /** An existing session entry this belongs to (GM only; never shown to anyone else). */
    entityId: idSchema.nullish(),
    /** Start a new session entry for it, named after the label. */
    newEntry: z.boolean().default(false),
    options: z
      .array(pollOptionInputSchema)
      .min(1, 'Propose at least one time')
      .max(MAX_POLL_OPTIONS),
  })
  .refine((value) => !(value.entityId && value.newEntry), {
    message: 'Pick an existing session or start a new one, not both',
  });
export type SessionPollCreateInput = z.input<typeof sessionPollCreateSchema>;

export const sessionPollUpdateSchema = z
  .object({ label: labelSchema.optional(), note: noteSchema.optional() })
  .refine((value) => value.label !== undefined || value.note !== undefined, {
    message: 'Nothing to change',
  });
export type SessionPollUpdateInput = z.input<typeof sessionPollUpdateSchema>;

export const sessionPollConfirmSchema = z.object({ optionId: idSchema });
export type SessionPollConfirmInput = z.input<typeof sessionPollConfirmSchema>;

export const sessionPollAnswersSchema = z.object({
  answers: z
    .array(
      z.object({
        optionId: idSchema,
        /** Null takes an answer back. */
        answer: z.enum(POLL_ANSWERS).nullable(),
        comment: z.string().trim().max(MAX_ANSWER_COMMENT_LENGTH).default(''),
      }),
    )
    .min(1)
    .max(MAX_POLL_OPTIONS),
});
export type SessionPollAnswersInput = z.input<typeof sessionPollAnswersSchema>;

export const sessionPollParamsSchema = z.object({ worldId: idSchema, pollId: idSchema });

/** The viewer's own choice about emailed reminders for this world. */
export const scheduleReminderSchema = z.object({
  email: z.boolean(),
  /** The viewer's time zone (such as "Europe/Paris"), so the email can say the time their way. */
  timeZone: z.string().trim().max(64).nullish(),
});
export type ScheduleReminderInput = z.input<typeof scheduleReminderSchema>;

export const scheduleFeedParamsSchema = z.object({ file: z.string().min(1).max(200) });

// ---- What the API sends ------------------------------------------------------------------------

export interface PollAnswer {
  userId: string;
  name: string;
  answer: PollAnswerValue;
  comment: string;
}

export interface PollOption {
  id: string;
  startsAt: string;
  durationMinutes: number;
  counts: Record<PollAnswerValue, number>;
  answers: PollAnswer[];
}

/** A poll as the people taking part (and the GMs) see it. */
export interface SessionPoll {
  id: string;
  label: string;
  note: string;
  status: PollStatus;
  /** The linked session entry. GMs only; null for everyone else. */
  entityId: string | null;
  options: PollOption[];
  chosenOptionId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  /** Members who may answer and have not answered anything yet. */
  waitingFor: string[];
  createdAt: string;
}

/** A confirmed session: only its name and its time, which is all a card, a feed or Discord shows. */
export interface ScheduledSession {
  id: string;
  label: string;
  startsAt: string;
  endsAt: string;
}

export interface ScheduleOverview {
  me: { userId: string; emailReminder: boolean; timeZone: string | null };
  /** May answer polls: the owner, co-GMs and players. */
  canAnswer: boolean;
  /** May propose, confirm and cancel: the owner and co-GMs, not in a preview. */
  canManage: boolean;
  next: ScheduledSession | null;
  upcoming: ScheduledSession[];
  /** Empty for people who take no part (readers, commenters, a reader preview). */
  polls: SessionPoll[];
}

export interface ScheduleFeedState {
  active: boolean;
  createdAt: string | null;
}

export interface ScheduleFeedCreated {
  /** The whole address to paste into a calendar app. Shown once; only a hash is kept. */
  url: string;
  createdAt: string;
}
