import { z } from 'zod';
import { idSchema } from './common';

/*
 * The party board (M101): threads and posts where the people of a world talk between sessions.
 * Plain text with paragraphs, @mentions of members and links to entries (see party-board.ts).
 */

/** A short, fixed list, so the board stays easy to scan. */
export const BOARD_CATEGORIES = [
  'general',
  'in_character',
  'scheduling',
  'theories',
  'recaps',
] as const;
export type BoardCategory = (typeof BOARD_CATEGORIES)[number];

export const BOARD_CATEGORY_LABELS: Record<BoardCategory, string> = {
  general: 'General',
  in_character: 'In character',
  scheduling: 'Scheduling',
  theories: 'Theories',
  recaps: 'Recaps',
};

export const MAX_BOARD_TITLE_LENGTH = 120;
export const MAX_BOARD_POST_LENGTH = 6_000;
/** Posts in one thread, so a runaway script cannot fill the database. */
export const MAX_POSTS_PER_THREAD = 1_000;

const titleSchema = z.string().trim().min(1, 'Give the thread a title').max(MAX_BOARD_TITLE_LENGTH);
const bodySchema = z.string().trim().min(1, 'Write something first').max(MAX_BOARD_POST_LENGTH);
const categorySchema = z.enum(BOARD_CATEGORIES);

export const boardThreadCreateSchema = z.object({
  title: titleSchema,
  category: categorySchema.default('general'),
  /** Only the owner and co-GMs may start a thread for the GMs alone. */
  gmOnly: z.boolean().default(false),
  /** The first post. */
  body: bodySchema,
  /** Post as one of the entries (a player's character). The server checks they may see it. */
  asCharacterId: idSchema.nullable().default(null),
});
export type BoardThreadCreateInput = z.input<typeof boardThreadCreateSchema>;

export const boardThreadUpdateSchema = z
  .object({
    title: titleSchema.optional(),
    category: categorySchema.optional(),
    /** The next four are the GM's to change. */
    pinned: z.boolean().optional(),
    locked: z.boolean().optional(),
    gmOnly: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((v) => v !== undefined), {
    message: 'Nothing to change',
  });
export type BoardThreadUpdateInput = z.input<typeof boardThreadUpdateSchema>;

export const boardPostCreateSchema = z.object({
  body: bodySchema,
  asCharacterId: idSchema.nullable().default(null),
});
export type BoardPostCreateInput = z.input<typeof boardPostCreateSchema>;

export const boardPostUpdateSchema = z
  .object({ body: bodySchema.optional(), asCharacterId: idSchema.nullable().optional() })
  .refine((value) => value.body !== undefined || value.asCharacterId !== undefined, {
    message: 'Nothing to change',
  });
export type BoardPostUpdateInput = z.input<typeof boardPostUpdateSchema>;

export const boardThreadListQuerySchema = z.object({
  category: categorySchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Follow or mute one thread. Following is the default for the people who started or posted in it. */
export const boardFollowSchema = z.object({ following: z.boolean() });
export type BoardFollowInput = z.input<typeof boardFollowSchema>;

export const MAX_BOARD_SEARCH_LENGTH = 100;
export const boardSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(MAX_BOARD_SEARCH_LENGTH),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const boardThreadParamsSchema = z.object({ worldId: idSchema, id: idSchema });
export const boardPostParamsSchema = z.object({ worldId: idSchema, id: idSchema });

export interface BoardPerson {
  id: string;
  name: string;
}

/** One thread in the list. Counts and `unread` are only of what this person may see. */
export interface BoardThreadSummary {
  id: string;
  title: string;
  category: BoardCategory;
  pinned: boolean;
  locked: boolean;
  gmOnly: boolean;
  /** Null once that person has left. */
  author: BoardPerson | null;
  createdAt: string;
  lastPostAt: string;
  /** Posts that have not been removed. */
  postCount: number;
  /** Posts by other people since this person last opened the thread. */
  unread: number;
  /** Whether this person is told when someone replies (see `boardFollows` in the schema). */
  following: boolean;
}

export interface BoardThreadPage {
  items: BoardThreadSummary[];
  /** True when there may be more after this page. */
  more: boolean;
}

/** A post. A removed one keeps its place and time, and nothing else. */
export interface BoardPost {
  id: string;
  threadId: string;
  author: BoardPerson | null;
  /** Empty when the post was removed. */
  body: string;
  removed: boolean;
  /** The entry this was posted as, only if this reader can see that entry. */
  asCharacter: { id: string; name: string; typeId: string } | null;
  editedAt: string | null;
  createdAt: string;
}

/** An entry a post links to, as this reader may see it. Others are left out of `entries`. */
export interface BoardEntryLink {
  name: string;
  typeId: string;
}

export interface BoardThreadDetail {
  thread: BoardThreadSummary;
  posts: BoardPost[];
  /** The entries the posts link to that this reader can open, by id. */
  entries: Record<string, BoardEntryLink>;
}

/**
 * One hit of a search over the board: a thread whose title matches (no `postId`), or a post
 * whose words match. It holds only what this reader may see.
 */
export interface BoardSearchResult {
  threadId: string;
  threadTitle: string;
  category: BoardCategory;
  gmOnly: boolean;
  /** The post that matched; null when the thread's title did. */
  postId: string | null;
  /** A few plain words around the match, entry links named only if this reader can open them. */
  snippet: string;
  author: BoardPerson | null;
  /** The entry the post was written as, only if this reader can see that entry. */
  asCharacter: { id: string; name: string; typeId: string } | null;
  createdAt: string;
}

export interface BoardUnread {
  /** Threads with something new, and how many posts that is in all. */
  threads: number;
  posts: number;
}

/** A thread as written into a GM's world export (audience copies leave the board out). */
export interface BoardThreadExport {
  id: string;
  title: string;
  category: BoardCategory;
  pinned: boolean;
  locked: boolean;
  gmOnly: boolean;
  authorName: string | null;
  createdAt: string;
  posts: {
    id: string;
    authorName: string | null;
    /** Empty for a removed post. Links to entries hold the entry's id. */
    body: string;
    removed: boolean;
    asCharacterId: string | null;
    editedAt: string | null;
    createdAt: string;
  }[];
}
