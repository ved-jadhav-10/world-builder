import { describe, expect, it } from 'vitest';
import {
  buildIcs,
  endOfSession,
  escapeIcsText,
  foldIcsLine,
  formatCountdown,
  icsDateTime,
  isValidTimeZone,
  sessionReminderMessage,
  sessionScheduledMessage,
  tallyAnswers,
  utf8Length,
} from './schedule';
import {
  pollOptionInputSchema,
  scheduleReminderSchema,
  sessionPollCreateSchema,
} from './schemas/schedule';

const NOW = new Date('2027-01-01T12:00:00.000Z');

describe('tallyAnswers', () => {
  it('counts yes, maybe and no', () => {
    expect(
      tallyAnswers([{ answer: 'yes' }, { answer: 'yes' }, { answer: 'maybe' }, { answer: 'no' }]),
    ).toEqual({ yes: 2, maybe: 1, no: 1 });
    expect(tallyAnswers([])).toEqual({ yes: 0, maybe: 0, no: 0 });
  });
});

describe('time zones and times', () => {
  it('knows real zones', () => {
    expect(isValidTimeZone('Europe/Paris')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Not/AZone')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('turns any offset into the same UTC moment', () => {
    const parse = (startsAt: string) =>
      pollOptionInputSchema.parse({ startsAt, durationMinutes: 60 });
    expect(parse('2027-03-01T20:00:00+02:00').startsAt).toBe('2027-03-01T18:00:00.000Z');
    expect(parse('2027-03-01T13:00:00-05:00').startsAt).toBe('2027-03-01T18:00:00.000Z');
    expect(parse('2027-03-01T18:00:00Z').startsAt).toBe('2027-03-01T18:00:00.000Z');
    // A time with no zone is not a moment.
    expect(() => parse('2027-03-01T18:00:00')).toThrow();
    expect(() => pollOptionInputSchema.parse({ startsAt: 'soon', durationMinutes: 60 })).toThrow();
  });

  it('adds the length of a session', () => {
    expect(endOfSession('2027-03-01T18:00:00.000Z', 90).toISOString()).toBe(
      '2027-03-01T19:30:00.000Z',
    );
  });

  it('writes calendar times in UTC', () => {
    expect(icsDateTime(new Date('2027-03-01T18:05:09.123Z'))).toBe('20270301T180509Z');
  });
});

describe('formatCountdown', () => {
  const at = (offsetMinutes: number, length = 180) => {
    const start = new Date(NOW.getTime() + offsetMinutes * 60_000);
    return formatCountdown(start, endOfSession(start, length), NOW);
  };
  it('speaks in minutes, hours and days', () => {
    expect(at(1)).toBe('in 1 minute');
    expect(at(45)).toBe('in 45 minutes');
    expect(at(60)).toBe('in 1 hour');
    expect(at(150)).toBe('in 2 h 30 min');
    expect(at(10 * 60)).toBe('in 10 hours');
    expect(at(47 * 60)).toBe('in 47 hours');
    expect(at(3 * 24 * 60)).toBe('in 3 days');
  });
  it('says when it is on and when it is over', () => {
    expect(at(-30)).toBe('on now');
    expect(at(-200)).toBe('finished');
  });
});

describe('calendar files', () => {
  it('escapes text values', () => {
    expect(escapeIcsText('a, b; c\\d\ne')).toBe('a\\, b\\; c\\\\d\\ne');
    expect(escapeIcsText('x\r\ny\rz')).toBe('x\\ny\\nz');
    expect(escapeIcsText('bell\u0007 tab')).toBe('bell tab');
  });

  it('folds long lines at 75 octets, never inside a character', () => {
    const long = `SUMMARY:${'é'.repeat(100)}`;
    const folded = foldIcsLine(long);
    const lines = folded.split('\r\n');
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(utf8Length(line)).toBeLessThanOrEqual(75);
    for (const line of lines.slice(1)) expect(line.startsWith(' ')).toBe(true);
    // Unfolding gives the original back.
    expect(folded.replace(/\r\n /g, '')).toBe(long);
    expect(foldIcsLine('SHORT:line')).toBe('SHORT:line');
  });

  it('builds a valid calendar with a UID and UTC times', () => {
    const text = buildIcs({
      name: 'My, sessions',
      now: NOW,
      events: [
        {
          uid: 'abc@atlas-ink',
          startsAt: new Date('2027-03-01T18:00:00Z'),
          endsAt: new Date('2027-03-01T21:00:00Z'),
          summary: 'World: Siege; part 2',
          description: 'Line one\nLine two',
          url: 'https://example.test/w/world/sessions',
          sequence: 2,
        },
        {
          uid: 'def@atlas-ink',
          startsAt: new Date('2027-03-08T18:00:00Z'),
          endsAt: new Date('2027-03-08T20:00:00Z'),
          summary: 'Called off',
          cancelled: true,
        },
      ],
    });
    expect(text.endsWith('\r\n')).toBe(true);
    const lines = text.split('\r\n');
    expect(lines.slice(0, 5)).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Atlas & Ink//Session schedule//EN',
      'CALSCALE:GREGORIAN',
      'X-WR-CALNAME:My\\, sessions',
    ]);
    expect(lines).toContain('UID:abc@atlas-ink');
    expect(lines).toContain('DTSTAMP:20270101T120000Z');
    expect(lines).toContain('DTSTART:20270301T180000Z');
    expect(lines).toContain('DTEND:20270301T210000Z');
    expect(lines).toContain('SUMMARY:World: Siege\\; part 2');
    expect(lines).toContain('DESCRIPTION:Line one\\nLine two');
    expect(lines).toContain('SEQUENCE:2');
    expect(lines).toContain('STATUS:CONFIRMED');
    expect(lines).toContain('STATUS:CANCELLED');
    expect(lines).not.toContain('METHOD:PUBLISH');
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(text.match(/END:VEVENT/g)).toHaveLength(2);
    expect(lines.at(-2)).toBe('END:VCALENDAR');
    // No bare line feeds.
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('cannot be tricked into a second event by a line break in a name', () => {
    const text = buildIcs({
      name: 'x\r\nBEGIN:VEVENT',
      now: NOW,
      events: [
        {
          uid: 'a@b',
          startsAt: new Date('2027-03-01T18:00:00Z'),
          endsAt: new Date('2027-03-01T19:00:00Z'),
          summary: 'Hi\r\nEND:VEVENT\r\nBEGIN:VEVENT',
        },
      ],
    });
    expect(text.split('\r\n').filter((line) => line === 'BEGIN:VEVENT')).toHaveLength(1);
  });
});

describe('Discord messages', () => {
  const when = new Date('2027-03-01T18:00:00Z');
  it('name the session and its time, and cannot ping anyone', () => {
    const message = sessionScheduledMessage({
      worldName: 'Aerth',
      label: 'Session 5',
      startsAt: when,
    });
    const text = JSON.stringify(message);
    expect(message.embeds![0]!.title).toBe('Session 5');
    expect(text).toContain(`<t:${when.getTime() / 1000}:F>`);
    expect(text).toContain('2027-03-01 18:00 UTC');
    expect(text).toContain('Session scheduled');
    expect(message.allowed_mentions).toEqual({ parse: [] });
    const reminder = sessionReminderMessage({
      worldName: 'Aerth',
      label: 'Session 5',
      startsAt: when,
    });
    expect(JSON.stringify(reminder)).toContain('Session reminder');
  });
});

describe('poll input', () => {
  const future = '2027-03-01T18:00:00Z';
  it('wants a name, 1 to 8 times, and not both an entry and a new one', () => {
    const option = { startsAt: future, durationMinutes: 120 };
    expect(
      sessionPollCreateSchema.parse({ label: ' Session 5 ', options: [option] }),
    ).toMatchObject({
      label: 'Session 5',
      note: '',
      newEntry: false,
    });
    expect(() => sessionPollCreateSchema.parse({ label: '', options: [option] })).toThrow();
    expect(() => sessionPollCreateSchema.parse({ label: 'x', options: [] })).toThrow();
    expect(() =>
      sessionPollCreateSchema.parse({ label: 'x', options: Array(9).fill(option) }),
    ).toThrow();
    expect(() =>
      sessionPollCreateSchema.parse({
        label: 'x',
        options: [option],
        entityId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
        newEntry: true,
      }),
    ).toThrow();
  });
  it('keeps the reminder zone short', () => {
    expect(scheduleReminderSchema.parse({ email: true, timeZone: 'Europe/Paris' }).email).toBe(
      true,
    );
    expect(() => scheduleReminderSchema.parse({ email: true, timeZone: 'x'.repeat(65) })).toThrow();
  });
});
