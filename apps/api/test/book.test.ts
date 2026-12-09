import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BookSettingsInput, Entity, GalleryImage, RichTextDoc } from '@atlas/shared';
import { buildApp } from '../src/app';
import {
  apiClient,
  joinWorld,
  multipartForm,
  signUp,
  signUpWithWorld,
  type TestApp,
} from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...content: unknown[]): RichTextDoc => ({ type: 'doc', content }) as RichTextDoc;
const cond = (condition: string, ...content: unknown[]) => ({
  type: 'conditionalBlock',
  attrs: { condition },
  content,
});
const secret = (...content: unknown[]) => ({ type: 'secretBlock', content });

/** The words drawn on a PDF's pages, read back from its (compressed) content streams. */
function pdfText(payload: Buffer): string {
  const raw = payload.toString('latin1');
  const pages: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let stream: string;
    try {
      stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    if (!stream.includes(' TJ')) continue;
    const words: string[] = [];
    for (const array of stream.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      for (const hex of array[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
        words.push(Buffer.from(hex[1]!, 'hex').toString('latin1'));
      }
      words.push('\n');
    }
    pages.push(words.join(''));
  }
  return pages.join('\f');
}
const pageCount = (payload: Buffer) =>
  (payload.toString('latin1').match(/\/Type \/Page\b(?!s)/g) ?? []).length;
const imageCount = (payload: Buffer) =>
  (payload.toString('latin1').match(/\/Subtype \/Image/g) ?? []).length;

async function setup() {
  const ctx = await signUpWithWorld(app, `Book ${Math.random().toString(36).slice(2, 8)}`);
  const { api, w } = ctx;
  const player = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const stranger = await signUp(app);
  const preview = apiClient(app, ctx.cookie, { 'x-view-as': 'player' });
  const war = await api.post(`${w}/variables`, {
    name: 'war_started',
    kind: 'yes_no',
    value: 'yes',
  });
  expect(war.statusCode, war.body).toBe(201);

  const entry = async (type: string, name: string, extra: object = {}) => {
    const res = await api.post(`${w}/entities`, { typeId: ctx.typeId(type), name, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const mira = await entry('character', 'Mira Vey', {
    visibility: 'public',
    summary: 'A harbour pilot.',
    aliases: ['The Gull'],
    body: doc(
      p('OPEN words about Mira.'),
      cond('war_started', p('WARBRANCH words.')),
      cond('not war_started', p('PEACEBRANCH words.')),
      secret(p('SECRET words.')),
    ),
  });
  const orlo = await entry('character', 'Orlo Finch', {
    visibility: 'player',
    body: doc(p('Orlo keeps the ledger.')),
  });
  const vesh = await entry('location', 'Vesh', {
    visibility: 'public',
    body: doc(p('A port town.')),
  });
  const villain = await entry('character', 'GM Villain', {
    visibility: 'gm',
    body: doc(p('VILLAINPLOT words.')),
  });

  const png = (w0: number, h0: number) =>
    sharp({ create: { width: w0, height: h0, channels: 3, background: '#335577' } })
      .png()
      .toBuffer();
  const addImage = async (fields: Record<string, string>) => {
    const form = multipartForm(fields, {
      name: 'c.png',
      type: 'image/png',
      data: await png(300, 200),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api${w}/images`,
      headers: { cookie: ctx.cookie, ...form.headers },
      payload: form.payload,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<GalleryImage>();
  };
  const book = (extra: Partial<BookSettingsInput> = {}): BookSettingsInput => ({
    title: 'The Salt Road Companion',
    author: 'Pippa Quill',
    entryIds: [mira.id, orlo.id, vesh.id],
    ...extra,
  });
  const make = (client = api, body: BookSettingsInput = book(), query = '') =>
    client.post(`${w}/export/book.pdf${query}`, body);
  return {
    ...ctx,
    player,
    reader,
    commenter,
    coGm,
    stranger,
    preview,
    mira,
    orlo,
    vesh,
    villain,
    addImage,
    book,
    make,
  };
}

describe('publish as a book', () => {
  it('makes a PDF for the owner and a co-GM, and refuses everyone else', async () => {
    const t = await setup();
    for (const who of [t.api, t.coGm.api]) {
      const res = await t.make(who);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(String(res.headers['content-disposition'])).toContain('attachment');
      expect(String(res.headers['content-disposition'])).toContain(
        'The%20Salt%20Road%20Companion.pdf',
      );
      expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
      expect(res.headers['x-book-skipped']).toBe('0');
      expect(res.headers['x-book-entries']).toBe('3');
    }
    for (const who of [t.commenter, t.player, t.reader]) {
      expect((await t.make(who.api)).statusCode).toBe(403);
    }
    expect((await t.make(t.preview)).statusCode).toBe(403);
    expect((await t.make(t.stranger.api)).statusCode).toBe(404);
    const signedOut = await app.inject({
      method: 'POST',
      url: `/api${t.w}/export/book.pdf`,
      payload: t.book(),
    });
    expect(signedOut.statusCode).toBe(401);
  });

  it('answers inline when asked to preview', async () => {
    const t = await setup();
    const res = await t.make(t.api, t.book(), '?preview=true');
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-disposition'])).toMatch(/^inline/);
  });

  it('is limited like the other exports', async () => {
    const limited = await buildApp({ rateLimits: true });
    try {
      const t = await signUpWithWorld(limited);
      const made = await t.api.post(`${t.w}/entities`, {
        typeId: t.typeId('location'),
        name: 'Vesh',
      });
      const body = { title: 'B', entryIds: [made.json<Entity>().id] };
      const codes: number[] = [];
      for (let i = 0; i < 7; i++)
        codes.push((await t.api.post(`${t.w}/export/book.pdf`, body)).statusCode);
      expect(codes.slice(0, 6).every((code) => code === 200)).toBe(true);
      expect(codes[6]).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it('checks the choices', async () => {
    const t = await setup();
    const bad = async (body: object) =>
      (await t.api.post(`${t.w}/export/book.pdf`, body)).statusCode;
    expect(await bad({ title: '', entryIds: [t.mira.id] })).toBe(400);
    expect(await bad({ title: 'B', entryIds: [] })).toBe(400);
    expect(await bad({ title: 'B', entryIds: ['nope'] })).toBe(400);
    expect(await bad({ title: 'B', entryIds: [t.mira.id], style: 'comic' })).toBe(400);
    expect(await bad({ title: 'B', entryIds: [t.mira.id], audience: 'public' })).toBe(400);
    // Entries that do not exist leave nothing to print.
    expect(await bad({ title: 'B', entryIds: [randomUUID()] })).toBe(400);
    // Another world's entry is simply not there.
    const other = await setup();
    expect(await bad({ title: 'B', entryIds: [other.mira.id] })).toBe(400);
  });

  it('prints the GM copy with secrets and both branches, labelled', async () => {
    const t = await setup();
    const res = await t.make(t.api, t.book({ entryIds: [t.mira.id, t.villain.id, t.vesh.id] }));
    expect(res.statusCode).toBe(200);
    const text = pdfText(res.rawPayload);
    for (const word of [
      'Mira Vey',
      'The Gull',
      'OPEN words',
      'WARBRANCH',
      'PEACEBRANCH',
      'Shown only when war_started',
      'VILLAINPLOT',
    ]) {
      expect(text, word).toContain(word);
    }
  });

  it("prints the players' copy with only what players see", async () => {
    const t = await setup();
    const res = await t.make(
      t.api,
      t.book({ audience: 'player', entryIds: [t.mira.id, t.villain.id, t.orlo.id, t.vesh.id] }),
    );
    expect(res.statusCode, res.body).toBe(200);
    // The GM's own entry was asked for and is skipped, and the GM is told.
    expect(res.headers['x-book-skipped']).toBe('1');
    expect(res.headers['x-book-entries']).toBe('3');
    const text = pdfText(res.rawPayload);
    for (const word of ['Mira Vey', 'OPEN words', 'WARBRANCH', 'Orlo Finch', 'Vesh']) {
      expect(text, word).toContain(word);
    }
    for (const word of ['GM Villain', 'VILLAINPLOT', 'PEACEBRANCH', 'SECRET', 'Shown only when']) {
      expect(text, word).not.toContain(word);
    }
    // Only the entries the audience cannot see: nothing to print.
    const none = await t.make(t.api, t.book({ audience: 'player', entryIds: [t.villain.id] }));
    expect(none.statusCode).toBe(400);
  });

  it('follows the variables for players', async () => {
    const t = await setup();
    const list = (await t.api.get(`${t.w}/variables`)).json<{ variables: { id: string }[] }>();
    await t.api.patch(`${t.w}/variables/${list.variables[0]!.id}`, { value: 'no' });
    const res = await t.make(t.api, t.book({ audience: 'player' }));
    const text = pdfText(res.rawPayload);
    expect(text).toContain('PEACEBRANCH');
    expect(text).not.toContain('WARBRANCH');
  });

  it('has a title page, contents with page numbers, chapters per kind, and a running header', async () => {
    const t = await setup();
    const res = await t.make(
      t.api,
      t.book({ subtitle: 'For the table', entryIds: [t.mira.id, t.vesh.id, t.orlo.id] }),
    );
    const text = pdfText(res.rawPayload);
    for (const word of ['The Salt Road Companion', 'For the table', 'Pippa Quill', 'Contents']) {
      expect(text, word).toContain(word);
    }
    // Characters first (Mira, Orlo together), then locations.
    expect(text.indexOf('Orlo Finch')).toBeLessThan(text.indexOf('Vesh'));
    expect(text).toContain('Character');
    expect(text).toContain('Location');
    expect(pageCount(res.rawPayload)).toBeGreaterThanOrEqual(5);
    // Not grouped: one run in the order given, no chapter pages.
    const flat = await t.make(
      t.api,
      t.book({ groupByType: false, entryIds: [t.vesh.id, t.mira.id] }),
    );
    const flatText = pdfText(flat.rawPayload);
    expect(flatText.indexOf('Vesh')).toBeLessThan(flatText.indexOf('Mira Vey'));
    expect(pageCount(flat.rawPayload)).toBeLessThan(pageCount(res.rawPayload));
  });

  it('makes the plain style and both paper sizes', async () => {
    const t = await setup();
    const plain = await t.make(t.api, t.book({ style: 'plain', paper: 'letter' }));
    expect(plain.statusCode, plain.body).toBe(200);
    expect(pdfText(plain.rawPayload)).toContain('OPEN words about Mira.');
    expect(plain.rawPayload.toString('latin1')).toContain('/MediaBox [0 0 612 792]');
    const rule = await t.make(t.api, t.book({ style: 'rulebook', paper: 'a4' }));
    expect(rule.rawPayload.toString('latin1')).toContain('/MediaBox [0 0 595.28 841.89]');
  });

  it('lays out a long book: many entries and a paragraph taller than a column', async () => {
    const t = await setup();
    const long = Array.from({ length: 1200 }, (_, i) => `word${i}`).join(' ');
    const ids = [t.mira.id];
    for (let i = 0; i < 40; i++) {
      const made = await t.api.post(`${t.w}/entities`, {
        typeId: t.typeId('location'),
        name: `Place ${i}`,
        visibility: 'public',
        body: doc(p(i === 0 ? long : `Words of place ${i}.`)),
      });
      ids.push(made.json<Entity>().id);
    }
    const res = await t.make(t.api, t.book({ entryIds: ids }));
    expect(res.statusCode, res.body).toBe(200);
    const text = pdfText(res.rawPayload);
    expect(text).toContain('word0');
    expect(text).toContain('word1199');
    expect(text).toContain('Place 39');
    expect(pageCount(res.rawPayload)).toBeGreaterThan(8);
    // Every entry is in the contents, and the plain style handles it too.
    const plain = await t.make(t.api, t.book({ entryIds: ids, style: 'plain' }));
    expect(pdfText(plain.rawPayload)).toContain('word1199');
  });

  it('puts the ticked licences on a Legal page', async () => {
    const t = await setup();
    const res = await t.make(
      t.api,
      t.book({
        licences: {
          srd52: true,
          srd51: false,
          orc: true,
          orcWorks: [{ title: 'Core Rules', copyright: '© 2024 Studio', author: 'Jo Smith' }],
          orcReserved: '',
          ccWorks: [
            {
              licence: 'cc_by',
              title: 'Harbour Map',
              author: 'A. Artist',
              link: 'https://example.org/map',
              modified: true,
            },
          ],
          copyrightLine: '© 2026 Pippa Quill.',
        },
      }),
    );
    expect(res.statusCode, res.body).toBe(200);
    const text = pdfText(res.rawPayload);
    expect(text).toContain('Legal');
    expect(text).toContain('© 2026 Pippa Quill.'.replace('©', String.fromCharCode(0xa9)));
    expect(text).toContain('System Reference Document 5.2.1');
    expect(text).toContain('Creative Commons Attribution 4.0 International License');
    expect(text).toContain('TX 9-307-067');
    expect(text).toContain('Harbour Map');
    expect(text).toContain('Core Rules');
    // No Legal page when nothing needs one.
    const bare = await t.make(t.api, t.book());
    expect(pdfText(bare.rawPayload)).not.toContain('System Reference Document');
    expect(pdfText(bare.rawPayload)).not.toContain('Legal');
  });

  it('uses a gallery picture as the cover, but never one the audience cannot see', async () => {
    const t = await setup();
    const open = await t.addImage({ visibility: 'public', caption: 'Cover' });
    const hidden = await t.addImage({ visibility: 'gm', caption: 'Secret art' });
    const bare = await t.make(t.api, t.book());
    const withCover = await t.make(t.api, t.book({ coverImageId: open.id }));
    expect(imageCount(withCover.rawPayload)).toBe(imageCount(bare.rawPayload) + 1);
    // The GM sees a picture only they can see; a players' book leaves it off.
    const gmOnly = await t.make(t.api, t.book({ coverImageId: hidden.id }));
    expect(imageCount(gmOnly.rawPayload)).toBe(imageCount(bare.rawPayload) + 1);
    const forPlayers = await t.make(t.api, t.book({ coverImageId: hidden.id, audience: 'player' }));
    expect(forPlayers.statusCode).toBe(200);
    expect(imageCount(forPlayers.rawPayload)).toBe(imageCount(bare.rawPayload));
    const missing = await t.make(t.api, t.book({ coverImageId: randomUUID() }));
    expect(missing.statusCode).toBe(200);
    expect(imageCount(missing.rawPayload)).toBe(imageCount(bare.rawPayload));
  });
});
