import { finishDiscordMessage, type DiscordMessage } from './discord';
import { POLL_ANSWERS, type PollAnswer, type PollAnswerValue } from './schemas/schedule';

/*
 * Session scheduling helpers (M104). Everything here is pure: counting answers, the countdown on
 * a card, the calendar file (RFC 5545) and the Discord messages. What goes out of the app (a
 * calendar file, a feed, a Discord post) is built only from a session's public name and its time,
 * handed in by the caller, so it cannot be handed anything more by mistake.
 */

/** How many people said yes, maybe and no. */
export function tallyAnswers(answers: readonly Pick<PollAnswer, 'answer'>[]) {
  const counts: Record<PollAnswerValue, number> = { yes: 0, maybe: 0, no: 0 };
  for (const { answer } of answers) counts[answer] += 1;
  return counts;
}

export const isPollAnswer = (value: unknown): value is PollAnswerValue =>
  typeof value === 'string' && (POLL_ANSWERS as readonly string[]).includes(value);

/** Whether a name is a time zone this runtime knows ("Europe/Paris", "UTC"). */
export function isValidTimeZone(zone: string): boolean {
  if (!zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The end of a time that starts at `startsAt` and lasts `minutes`. */
export const endOfSession = (startsAt: Date | string, minutes: number): Date =>
  new Date(new Date(startsAt).getTime() + minutes * 60_000);

/** "in 3 days", "in 5 hours", "in 12 minutes", "now" or "started": the card's countdown. */
export function formatCountdown(startsAt: Date | string, endsAt: Date | string, now: Date): string {
  const start = new Date(startsAt).getTime();
  const end = new Date(endsAt).getTime();
  const at = now.getTime();
  if (at >= end) return 'finished';
  if (at >= start) return 'on now';
  const minutes = Math.ceil((start - at) / 60_000);
  if (minutes < 60) return `in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    const rest = minutes % 60;
    if (hours < 6 && rest > 0) return `in ${hours} h ${rest} min`;
    return `in ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  }
  const days = Math.floor(hours / 24);
  return `in ${days} days`;
}

// ---- Calendar files (RFC 5545) -----------------------------------------------------------------

export interface IcsEvent {
  /** Stays the same for one session however its time changes, so calendars update it in place. */
  uid: string;
  startsAt: Date;
  endsAt: Date;
  summary: string;
  description?: string;
  url?: string;
  /** Goes up each time the time changes or the session is cancelled. */
  sequence?: number;
  cancelled?: boolean;
}

/** Text values: backslash, semicolon, comma and line breaks are escaped; other controls dropped. */
export function escapeIcsText(value: string): string {
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r\n|\r|\n/g, '\\n')
  );
}

/** A moment as "20270105T180000Z": always UTC, so no zone definition is needed. */
export function icsDateTime(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '');
}

/** How many bytes a character takes in UTF-8. */
const utf8Size = (char: string): number => {
  const code = char.codePointAt(0)!;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
};

/** How many bytes a text takes in UTF-8. */
export function utf8Length(text: string): number {
  let total = 0;
  for (const char of text) total += utf8Size(char);
  return total;
}

/** Folds a line at 75 octets, never inside a character; continuation lines start with a space. */
export function foldIcsLine(line: string): string {
  if (utf8Length(line) <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let size = 0;
  let limit = 75;
  for (const char of line) {
    const bytes = utf8Size(char);
    if (size + bytes > limit) {
      parts.push(current);
      current = '';
      size = 0;
      limit = 74;
    }
    current += char;
    size += bytes;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

/**
 * A calendar with these events, as a text/calendar file: CRLF line ends, folded lines, escaped
 * text, and every time in UTC. There is no METHOD, so a calendar app adds the events rather than
 * treating the file as an invitation to answer.
 */
export function buildIcs(options: {
  name: string;
  events: readonly IcsEvent[];
  /** The moment the file was made (DTSTAMP). */
  now: Date;
}): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Atlas & Ink//Session schedule//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcsText(options.name)}`,
  ];
  const stamp = icsDateTime(options.now);
  for (const event of options.events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${event.uid.replace(/[\r\n]/g, '')}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsDateTime(event.startsAt)}`,
      `DTEND:${icsDateTime(event.endsAt)}`,
      `SUMMARY:${escapeIcsText(event.summary)}`,
    );
    if (event.description) lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
    if (event.url) lines.push(`URL:${event.url.replace(/[\r\n]/g, '')}`);
    lines.push(
      `SEQUENCE:${event.sequence ?? 0}`,
      `STATUS:${event.cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

// ---- Discord -----------------------------------------------------------------------------------

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Discord shows `<t:seconds:F>` in each reader's own time zone, so no zone has to be guessed. */
const discordTime = (startsAt: Date, style: 'F' | 'R') =>
  `<t:${Math.floor(startsAt.getTime() / 1000)}:${style}>`;

const utcText = (startsAt: Date) => `${startsAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** "Session scheduled": the session's public name and its time, nothing else. */
export function sessionScheduledMessage(input: {
  worldName: string;
  label: string;
  startsAt: Date;
}): DiscordMessage {
  return finishDiscordMessage({
    embeds: [
      {
        title: input.label,
        description: `Scheduled for ${discordTime(input.startsAt, 'F')} (${discordTime(input.startsAt, 'R')})\n${utcText(input.startsAt)}`,
        footer: { text: `Session scheduled · ${oneLine(input.worldName)}` },
      },
    ],
  });
}

/** "Session in 24 hours". */
export function sessionReminderMessage(input: {
  worldName: string;
  label: string;
  startsAt: Date;
}): DiscordMessage {
  return finishDiscordMessage({
    embeds: [
      {
        title: input.label,
        description: `Starts ${discordTime(input.startsAt, 'R')}, ${discordTime(input.startsAt, 'F')}\n${utcText(input.startsAt)}`,
        footer: { text: `Session reminder · ${oneLine(input.worldName)}` },
      },
    ],
  });
}
