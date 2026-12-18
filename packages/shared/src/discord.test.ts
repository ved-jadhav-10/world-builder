import { describe, expect, it } from 'vitest';
import {
  boardPostMessage,
  DISCORD_LIMITS,
  escapeDiscordText,
  discordPostUrl,
  entryMessage,
  handoutMessage,
  maskDiscordWebhookUrl,
  parseDiscordWebhookUrl,
  rollMessage,
  testMessage,
  truncateText,
} from './discord';
import type { FieldDefinition } from './schemas/entity-type';
import { WEBHOOK_EVENTS, webhookCreateSchema } from './schemas/webhooks';

const ID = '123456789012345678';
const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123456789_-ABCDEFGHIJ';
const good = `https://discord.com/api/webhooks/${ID}/${TOKEN}`;

describe('parseDiscordWebhookUrl', () => {
  it('accepts the four Discord hosts and rebuilds the address', () => {
    for (const host of ['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com']) {
      const result = parseDiscordWebhookUrl(`  https://${host}/api/webhooks/${ID}/${TOKEN}  `);
      expect(result).toEqual({
        ok: true,
        url: `https://${host}/api/webhooks/${ID}/${TOKEN}`,
        host,
        id: ID,
      });
    }
    expect(parseDiscordWebhookUrl(good.replace('discord.com', 'DISCORD.com'))).toMatchObject({
      ok: true,
      host: 'discord.com',
    });
  });

  it('refuses look-alike hosts, other schemes, ports, user info, queries and extra paths', () => {
    const bad = [
      '',
      'not a url',
      `http://discord.com/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com.evil.test/api/webhooks/${ID}/${TOKEN}`,
      `https://evildiscord.com/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com@evil.test/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com:evil@evil.test/api/webhooks/${ID}/${TOKEN}`,
      `https://user:pass@discord.com/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com:8443/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com:443/api/webhooks/${ID}/${TOKEN}`,
      `https://sub.discord.com/api/webhooks/${ID}/${TOKEN}`,
      `https://cdn.discordapp.com/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com/api/webhooks/${ID}/${TOKEN}/github`,
      `https://discord.com/api/webhooks/${ID}/${TOKEN}/`,
      `https://discord.com/api/webhooks/${ID}/${TOKEN}?wait=true`,
      `https://discord.com/api/webhooks/${ID}/${TOKEN}#x`,
      `https://discord.com/api/v10/webhooks/${ID}/${TOKEN}`,
      `https://discord.com/api/webhooks/abc/${TOKEN}`,
      `https://discord.com/api/webhooks/${ID}/short`,
      `https://discord.com/api/webhooks/${ID}/${TOKEN}\n@evil.test`,
      `https://discord.com//evil.test/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com/../api/webhooks/${ID}/${TOKEN}`,
      `//discord.com/api/webhooks/${ID}/${TOKEN}`,
      `ftp://discord.com/api/webhooks/${ID}/${TOKEN}`,
      `https://127.0.0.1/api/webhooks/${ID}/${TOKEN}`,
      `https://localhost/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com/api/webhooks/${ID}/${'a'.repeat(300)}`,
    ];
    for (const url of bad) expect(parseDiscordWebhookUrl(url).ok, url).toBe(false);
  });

  it('builds the address a post goes to, with wait=false', () => {
    expect(discordPostUrl(good)).toBe(`${good}?wait=false`);
    expect(discordPostUrl('https://evil.test/api/webhooks/1/2')).toBeNull();
  });
});

describe('maskDiscordWebhookUrl', () => {
  it('keeps the host and the start of the number, never the token', () => {
    const masked = maskDiscordWebhookUrl(good);
    expect(masked).toBe('discord.com/api/webhooks/1234…/••••');
    expect(masked).not.toContain(TOKEN);
    expect(masked).not.toContain(ID);
  });
});

describe('truncateText', () => {
  it('leaves short text alone and ends cut text with an ellipsis within the limit', () => {
    expect(truncateText('short', 10)).toBe('short');
    const cut = truncateText('a'.repeat(50), 10);
    expect(cut).toBe(`${'a'.repeat(9)}…`);
    expect(cut.length).toBe(10);
  });

  it('does not split a two-unit character', () => {
    const cut = truncateText('ab😀😀😀', 4);
    expect(cut.length).toBeLessThanOrEqual(4);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toMatch(/[\ud800-\udbff]…$/);
  });
});

describe('messages', () => {
  it('never lets the text ping anyone', () => {
    const messages = [
      testMessage('Aerth @everyone'),
      rollMessage({ who: '@everyone', kind: 'dice', label: '1d20', summary: '1d20 → 4' }),
      handoutMessage({ worldName: 'W', title: '@here', body: '@everyone', hasImage: false }),
    ];
    for (const message of messages) expect(message.allowed_mentions).toEqual({ parse: [] });
  });

  it('writes a table roll as a sentence and a dice roll with its result', () => {
    expect(
      rollMessage({
        who: 'Mira',
        kind: 'table',
        label: 'Wandering monsters',
        summary: 'Wandering monsters: 2 goblins',
      }).content,
    ).toBe('Mira rolled on Wandering monsters: 2 goblins');
    expect(
      rollMessage({ who: 'Mira', kind: 'dice', label: '2d6', summary: '2d6 → 9' }).content,
    ).toBe('Mira rolled 2d6 → 9');
  });

  it('keeps every part inside Discord limits', () => {
    const message = handoutMessage({
      worldName: 'W',
      title: 't'.repeat(1000),
      body: 'b'.repeat(20_000),
      hasImage: true,
    });
    const embed = message.embeds![0]!;
    expect(embed.title!.length).toBeLessThanOrEqual(DISCORD_LIMITS.title);
    expect(embed.description!.length).toBeLessThanOrEqual(DISCORD_LIMITS.description);
    expect(embed.image?.url).toBe('attachment://handout.webp');
    const long = rollMessage({ who: 'M', kind: 'dice', label: 'x', summary: 'y'.repeat(5000) });
    expect(long.content!.length).toBeLessThanOrEqual(DISCORD_LIMITS.content);
  });

  const text = (value: string) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: value }],
  });

  it('builds an entry as a player reads it, without secret blocks or GM-only fields', () => {
    const fieldSchema: FieldDefinition[] = [
      { key: 'role', label: 'Role', type: 'text' },
      { key: 'betrayal', label: 'Real allegiance', type: 'text', gmOnly: true },
    ];
    const message = entryMessage({
      worldName: 'Aerth',
      typeName: 'Session',
      name: 'Session 3',
      summary: 'The party reached the keep',
      body: {
        type: 'doc',
        content: [
          text('They crossed the bridge.'),
          { type: 'secretBlock', content: [text('The duke is the traitor')] },
          {
            type: 'spoilerBlock',
            attrs: { chapterId: '11111111-1111-1111-1111-111111111111' },
            content: [text('A hint of dragons')],
          },
        ],
      },
      fields: { role: 'Scouts', betrayal: 'Serves the Crow King' },
      fieldSchema,
    });
    const json = JSON.stringify(message);
    expect(json).toContain('They crossed the bridge.');
    expect(json).toContain('A hint of dragons');
    expect(json).toContain('Scouts');
    expect(json).not.toContain('traitor');
    expect(json).not.toContain('Crow King');
    expect(json).not.toContain('Real allegiance');
    expect(json).not.toContain('11111111-1111');
    expect(message.embeds![0]!.title).toBe('Session 3');
    expect(message.embeds![0]!.footer!.text).toBe('Session · Aerth');
    expect(message.allowed_mentions).toEqual({ parse: [] });
  });

  it('truncates a very long article cleanly', () => {
    const message = entryMessage({
      worldName: 'W',
      typeName: 'Session',
      name: 'Recap',
      summary: '',
      body: { type: 'doc', content: Array.from({ length: 400 }, (_, i) => text(`Line ${i} ...`)) },
      fields: {},
      fieldSchema: [],
    });
    const description = message.embeds![0]!.description!;
    expect(description.length).toBeLessThanOrEqual(DISCORD_LIMITS.description);
    expect(description.endsWith('…')).toBe(true);
  });
});

describe('webhook schemas', () => {
  it('defaults to every event and enabled, and drops duplicate events', () => {
    const made = webhookCreateSchema.parse({ label: 'Table', url: good });
    expect(made.events).toEqual([...WEBHOOK_EVENTS]);
    expect(made.events).toEqual(expect.arrayContaining(['board_posted', 'session_scheduled', 'session_reminder']));
    expect(made.enabled).toBe(true);
    const some = webhookCreateSchema.parse({
      label: 'Table',
      url: good,
      events: ['roll_shared', 'roll_shared'],
    });
    expect(some.events).toEqual(['roll_shared']);
  });
});

describe('boardPostMessage', () => {
  const input = {
    worldName: 'Aerth',
    threadTitle: 'Saturday at the inn',
    isNewThread: true,
    authorName: 'Pippa',
    characterName: null,
    excerpt: 'Who can come?',
    url: 'https://atlas.test/w/aerth/board/t1?post=p1',
  };

  it('names the thread, the writer, an excerpt and the link, and pings nobody', () => {
    const message = boardPostMessage(input);
    const embed = message.embeds![0]!;
    expect(message.allowed_mentions).toEqual({ parse: [] });
    expect(embed.title).toBe('Saturday at the inn');
    expect(embed.url).toBe(input.url);
    expect(embed.description).toContain('**Pippa** started this thread');
    expect(embed.description).toContain('Who can come?');
    expect(embed.description).toContain(`](${input.url})`);
    expect(embed.footer!.text).toBe('Party board · Aerth');
    expect(boardPostMessage({ ...input, isNewThread: false }).embeds![0]!.description).toContain(
      '**Pippa** replied',
    );
  });

  it('shows an in-character name with the real writer, and trims long text', () => {
    const embed = boardPostMessage({
      ...input,
      characterName: 'Sir Aldric',
      excerpt: 'word '.repeat(300),
    }).embeds![0]!;
    expect(embed.description).toContain('**Sir Aldric (played by Pippa)**');
    expect(embed.description!.length).toBeLessThan(700);
    expect(embed.description).toContain('…');
  });

  it('turns typed formatting and links into plain characters', () => {
    expect(escapeDiscordText('a *b* [c](d) `e` > f')).toBe(
      'a \\*b\\* \\[c\\]\\(d\\) \\`e\\` \\> f',
    );
    const embed = boardPostMessage({ ...input, excerpt: '[free nitro](http://evil.example)' })
      .embeds![0]!;
    expect(embed.description).not.toContain('[free nitro](http://evil.example)');
  });
});
