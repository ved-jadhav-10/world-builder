import { describeFieldValue, fieldSchemaFor, fieldValuesFor, shownGmOnlyFields } from './fields';
import { richTextToMarkdown } from './markdown';
import type { FieldDefinition } from './schemas/entity-type';
import { bodyForAudience } from './conditional-blocks';
import type { VariableValues } from './conditions';
import type { RichTextDoc } from './schemas/entity';

/*
 * Posting to a Discord channel through a webhook the GM pastes in. Everything here is pure: it
 * decides which addresses may be used, hides them when shown back, and builds messages out of
 * what the player audience may see, never more. The sending itself is the API's.
 */

// ---- The webhook address -----------------------------------------------------------------------

/** Only these hosts are ever posted to, so a pasted address cannot aim the server elsewhere. */
export const DISCORD_HOSTS = [
  'discord.com',
  'discordapp.com',
  'ptb.discord.com',
  'canary.discord.com',
] as const;

export const DISCORD_URL_MAX_LENGTH = 300;

// No port, no user info, no query, no fragment, nothing after the token.
const WEBHOOK_URL =
  /^https:\/\/(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\/(\d{15,25})\/([A-Za-z0-9_-]{20,100})$/i;

export type DiscordUrlResult =
  | {
      ok: true;
      /** The address rebuilt from its parts, so only what was checked is ever used. */
      url: string;
      host: string;
      /** The webhook's number (not secret on its own). */
      id: string;
    }
  | { ok: false; error: string };

export const DISCORD_URL_HELP =
  'Paste the whole webhook address from Discord (it starts with https://discord.com/api/webhooks/).';

/** Checks a pasted address and rebuilds it. Anything but a plain Discord webhook is refused. */
export function parseDiscordWebhookUrl(raw: string): DiscordUrlResult {
  const text = raw.trim();
  if (text.length === 0) return { ok: false, error: DISCORD_URL_HELP };
  if (text.length > DISCORD_URL_MAX_LENGTH) {
    return { ok: false, error: 'That address is too long to be a Discord webhook.' };
  }
  const match = WEBHOOK_URL.exec(text);
  if (!match) return { ok: false, error: DISCORD_URL_HELP };
  const host = match[1]!.toLowerCase();
  const id = match[2]!;
  const token = match[3]!;
  return { ok: true, url: `https://${host}/api/webhooks/${id}/${token}`, host, id };
}

/**
 * The address as it is shown after saving: the host and the start of the number, never the token.
 * `discord.com/api/webhooks/1234…/••••`
 */
export function maskDiscordWebhookUrl(url: string): string {
  const parsed = parseDiscordWebhookUrl(url);
  if (!parsed.ok) return 'discord.com/api/webhooks/…/••••';
  return `${parsed.host}/api/webhooks/${parsed.id.slice(0, 4)}…/••••`;
}

/** The address a message is posted to: the checked address with `?wait=false`. */
export function discordPostUrl(url: string): string | null {
  const parsed = parseDiscordWebhookUrl(url);
  return parsed.ok ? `${parsed.url}?wait=false` : null;
}

// ---- Messages ----------------------------------------------------------------------------------

/** Discord's limits for one message. */
export const DISCORD_LIMITS = {
  content: 2000,
  title: 256,
  description: 4096,
  fieldName: 256,
  fieldValue: 1024,
  footer: 2048,
  fields: 25,
  /** All the text of all the embeds of one message together. */
  embedTotal: 6000,
} as const;

export interface DiscordEmbed {
  title?: string;
  /** Makes the title a link. Only an address the app built itself goes here. */
  url?: string;
  description?: string;
  footer?: { text: string };
  fields?: { name: string; value: string; inline?: boolean }[];
  image?: { url: string };
}

export interface DiscordMessage {
  content?: string;
  embeds?: DiscordEmbed[];
  /** Always empty, so nothing in the text can ping @everyone, a role or a person. */
  allowed_mentions: { parse: never[] };
}

/** A picture sent along with a message, referred to in an embed as `attachment://<name>`. */
export interface DiscordFile {
  name: string;
  contentType: string;
  data: Uint8Array;
}

/** Cuts text to at most `max` characters, ending in "…" when something was cut. */
export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return max === 1 ? '…' : '';
  let end = max - 1;
  // Do not leave half of a character that takes two code units.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function embedLength(embed: DiscordEmbed): number {
  return (
    (embed.title?.length ?? 0) +
    (embed.description?.length ?? 0) +
    (embed.footer?.text.length ?? 0) +
    (embed.fields ?? []).reduce((sum, f) => sum + f.name.length + f.value.length, 0)
  );
}

/** Applies every Discord limit and turns pings off. All messages leave through here. */
export function finishDiscordMessage(message: {
  content?: string;
  embeds?: DiscordEmbed[];
}): DiscordMessage {
  const embeds = (message.embeds ?? []).map((embed): DiscordEmbed => {
    const fields = (embed.fields ?? [])
      .filter((field) => field.name.trim() && field.value.trim())
      .slice(0, DISCORD_LIMITS.fields)
      .map((field) => ({
        name: truncateText(oneLine(field.name), DISCORD_LIMITS.fieldName),
        value: truncateText(field.value, DISCORD_LIMITS.fieldValue),
        ...(field.inline ? { inline: true } : {}),
      }));
    const out: DiscordEmbed = {
      ...(embed.title ? { title: truncateText(oneLine(embed.title), DISCORD_LIMITS.title) } : {}),
      ...(embed.url ? { url: embed.url } : {}),
      ...(embed.description
        ? { description: truncateText(embed.description, DISCORD_LIMITS.description) }
        : {}),
      ...(fields.length > 0 ? { fields } : {}),
      ...(embed.footer?.text
        ? { footer: { text: truncateText(oneLine(embed.footer.text), DISCORD_LIMITS.footer) } }
        : {}),
      ...(embed.image ? { image: embed.image } : {}),
    };
    // The whole embed may hold 6000 characters: the long article is what gives way.
    const over = embedLength(out) - DISCORD_LIMITS.embedTotal;
    if (over > 0 && out.description) {
      out.description = truncateText(out.description, Math.max(0, out.description.length - over));
    }
    return out;
  });
  return {
    ...(message.content ? { content: truncateText(message.content, DISCORD_LIMITS.content) } : {}),
    ...(embeds.length > 0 ? { embeds: embeds.slice(0, 10) } : {}),
    allowed_mentions: { parse: [] },
  };
}

/** The message "Send a test" posts. */
export function testMessage(worldName: string): DiscordMessage {
  return finishDiscordMessage({ content: `Atlas & Ink is connected to ${oneLine(worldName)}` });
}

/** The picture of a handout is attached under this name and shown in its embed. */
export const HANDOUT_IMAGE_NAME = 'handout.webp';

/** A handout the GM has just shown to players: its title and words, and its picture if it has one. */
export function handoutMessage(input: {
  worldName: string;
  title: string;
  body: string;
  hasImage: boolean;
}): DiscordMessage {
  return finishDiscordMessage({
    embeds: [
      {
        title: input.title,
        description: input.body,
        footer: { text: `Handout · ${input.worldName}` },
        ...(input.hasImage ? { image: { url: `attachment://${HANDOUT_IMAGE_NAME}` } } : {}),
      },
    ],
  });
}

/**
 * A roll the GM chose to share: "Mira rolled on Wandering monsters: 2 goblins". A table's summary
 * starts with its own name, which the sentence already says.
 */
export function rollMessage(input: {
  who: string | null;
  kind: 'dice' | 'table';
  label: string;
  summary: string;
}): DiscordMessage {
  const who = oneLine(input.who ?? '') || 'The GM';
  const label = oneLine(input.label);
  let text: string;
  if (input.kind === 'table') {
    const prefix = `${input.label}: `;
    const result = input.summary.startsWith(prefix)
      ? input.summary.slice(prefix.length)
      : input.summary;
    text = `${who} rolled on ${label}: ${oneLine(result)}`;
  } else {
    text = `${who} rolled ${oneLine(input.summary)}`;
  }
  return finishDiscordMessage({ content: text });
}

/** Room left for the article once the summary and the heading take theirs. */
const ENTRY_DESCRIPTION_BUDGET = 3_500;
const ENTRY_MAX_FIELDS = 10;

/**
 * An entry posted to the channel, such as a session recap, as the player audience reads it. This
 * works from the entry as stored and does the redaction itself, so it cannot be handed more than
 * a player may see: secret blocks are removed, conditional blocks are judged by the variables, spoiler blocks lose their chapter ids, GM-only
 * fields vanish with their names, and tables to roll on mean nothing outside the app.
 */
export function entryMessage(input: {
  worldName: string;
  typeName: string;
  name: string;
  summary: string;
  body: unknown;
  /** The world's variables, to judge "show only when" blocks by; without them those are left out. */
  variables?: VariableValues | null;
  /** The world's current day: it opens what waits for an in-world date (none: it stays out). */
  today?: number | null;
  /** GM-only fields shown to players on this entry. */
  revealedFields?: readonly string[];
  fields: Record<string, unknown>;
  fieldSchema: readonly FieldDefinition[];
}): DiscordMessage {
  const today = input.today ?? null;
  const body = bodyForAudience(input.body, input.variables ?? null, today) as RichTextDoc | null;
  const article = richTextToMarkdown(body);
  const summary = input.summary.trim();
  const description = [
    summary ? `*${truncateText(summary.replace(/\*/g, ''), 1_000)}*` : '',
    truncateText(article, ENTRY_DESCRIPTION_BUDGET),
  ]
    .filter(Boolean)
    .join('\n\n');

  const access = { today, revealed: input.revealedFields };
  const visibleSchema = [
    ...fieldSchemaFor(input.fieldSchema, 'player', access),
    ...shownGmOnlyFields(input.fieldSchema, 'player', input.revealedFields ?? [], access),
  ];
  const values = fieldValuesFor(input.fieldSchema, input.fields, 'player', access);
  const fields = visibleSchema
    .map((field) => ({ name: field.label, value: describeFieldValue(values[field.key]) }))
    .filter((field) => field.value !== '')
    .slice(0, ENTRY_MAX_FIELDS)
    .map((field) => ({ ...field, inline: field.value.length <= 40 }));

  return finishDiscordMessage({
    embeds: [
      {
        title: input.name,
        description,
        fields,
        footer: { text: `${input.typeName} · ${input.worldName}` },
      },
    ],
  });
}

// ---- The party board ---------------------------------------------------------------------------

/** Keeps what a player typed from turning into Discord formatting, links or quotes. */
export function escapeDiscordText(text: string): string {
  return text.replace(/[\\*_~`|>[\]()#-]/g, (ch) => `\\${ch}`);
}

/** The most of a post that is quoted in Discord. */
export const BOARD_DISCORD_EXCERPT = 400;

/**
 * A new thread or a new reply on the party board, for a thread everyone can read. The caller has
 * already made `excerpt` plain words as the player audience reads them (entry links named only if a
 * player can open that entry, otherwise "an entry"); this only trims it, makes it safe to show and
 * puts the thread's title, who wrote it and a link around it. A GMs-only thread is never given to
 * this, and nothing here takes a flag that could be set wrongly: the caller must not ask.
 */
export function boardPostMessage(input: {
  worldName: string;
  threadTitle: string;
  /** True for the first post of a new thread. */
  isNewThread: boolean;
  /** The member's own name. */
  authorName: string | null;
  /** The entry the post is written as, only if players can see that entry. */
  characterName: string | null;
  excerpt: string;
  /** Where the post is in the app. */
  url: string;
}): DiscordMessage {
  const author = oneLine(input.authorName ?? '') || 'Someone';
  const who = input.characterName
    ? `${escapeDiscordText(oneLine(input.characterName))} (played by ${escapeDiscordText(author)})`
    : escapeDiscordText(author);
  const excerpt = truncateText(oneLine(input.excerpt), BOARD_DISCORD_EXCERPT);
  return finishDiscordMessage({
    embeds: [
      {
        title: input.threadTitle,
        url: input.url,
        description: [
          `**${who}** ${input.isNewThread ? 'started this thread' : 'replied'}`,
          excerpt ? escapeDiscordText(excerpt) : '',
          `[Open it in Atlas & Ink](${input.url})`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        footer: { text: `Party board · ${input.worldName}` },
      },
    ],
  });
}
