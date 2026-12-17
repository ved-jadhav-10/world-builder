import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_CALENDAR,
  GREGORIAN_CALENDAR,
  type Calendar,
  type CurrencySet,
  type CurrencySetInput,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const gold = {
  id: 'gold',
  name: 'Gold',
  rate: 1,
  hidden: false,
  units: [
    { name: 'gold piece', abbreviation: 'gp', value: 1 },
    { name: 'silver piece', abbreviation: 'sp', value: 0.1 },
  ],
};
const crown = {
  id: 'crown',
  name: 'Imperial crown',
  rate: 3,
  hidden: false,
  units: [{ name: 'Imperial crown', abbreviation: 'cr', value: 1 }],
};
/** A currency only the GM knows about, such as a thieves' guild token. */
const secret = {
  id: 'token',
  name: 'Guild token',
  rate: 25,
  hidden: true,
  units: [{ name: 'token', abbreviation: 'tk', value: 1 }],
};
const set: CurrencySetInput = { currencies: [gold, crown, secret] };

async function setup() {
  const gm = await signUpWithWorld(app);
  const coGm = await joinWorld(app, gm.world.id, 'editor');
  const player = await joinWorld(app, gm.world.id, 'player');
  const reader = await joinWorld(app, gm.world.id, 'reader');
  const stranger = await signUp(app);
  return { gm, coGm, player, reader, stranger };
}

const idsOf = (res: { json: <T>() => T }) => res.json<CurrencySet>().currencies.map((c) => c.id);

describe('currencies', () => {
  it('start empty, and the GM can define them', async () => {
    const { gm } = await setup();
    expect((await gm.api.get(`${gm.w}/currencies`)).json<CurrencySet>()).toEqual({
      currencies: [],
    });
    const saved = await gm.api.put(`${gm.w}/currencies`, set);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json<CurrencySet>().currencies).toHaveLength(3);
    expect(idsOf(await gm.api.get(`${gm.w}/currencies`))).toEqual(['gold', 'crown', 'token']);
    // Saving again replaces the list.
    await gm.api.put(`${gm.w}/currencies`, { currencies: [crown] });
    expect(idsOf(await gm.api.get(`${gm.w}/currencies`))).toEqual(['crown']);
  });

  it('lets a co-GM edit them but nobody else', async () => {
    const { gm, coGm, player, reader, stranger } = await setup();
    for (const who of [player, reader]) {
      expect((await who.api.put(`${gm.w}/currencies`, set)).statusCode).toBe(403);
    }
    expect((await stranger.api.put(`${gm.w}/currencies`, set)).statusCode).toBe(404);
    // The failed attempts changed nothing.
    expect(idsOf(await gm.api.get(`${gm.w}/currencies`))).toEqual([]);
    expect((await coGm.api.put(`${gm.w}/currencies`, set)).statusCode).toBe(200);
    expect(idsOf(await gm.api.get(`${gm.w}/currencies`))).toEqual(['gold', 'crown', 'token']);
  });

  it('are refused when signed out', async () => {
    const { gm } = await setup();
    const res = await app.inject({ method: 'GET', url: `/api${gm.w}/currencies` });
    expect(res.statusCode).toBe(401);
    const put = await app.inject({ method: 'PUT', url: `/api${gm.w}/currencies`, payload: set });
    expect(put.statusCode).toBe(401);
  });

  it('never send a hidden currency to a player, a reader or a GM previewing as one', async () => {
    const { gm, coGm, player, reader, stranger } = await setup();
    await gm.api.put(`${gm.w}/currencies`, set);
    for (const who of [gm, coGm]) {
      expect(idsOf(await who.api.get(`${gm.w}/currencies`))).toEqual(['gold', 'crown', 'token']);
    }
    for (const who of [player, reader]) {
      const res = await who.api.get(`${gm.w}/currencies`);
      expect(idsOf(res)).toEqual(['gold', 'crown']);
      expect(res.body).not.toContain('Guild token');
      expect(res.body).not.toContain('token');
    }
    for (const view of ['player', 'reader', 'public']) {
      const preview = apiClient(app, gm.cookie, { 'x-view-as': view });
      const res = await preview.get(`${gm.w}/currencies`);
      expect(idsOf(res), view).toEqual(['gold', 'crown']);
      // A preview is read-only.
      expect((await preview.put(`${gm.w}/currencies`, set)).statusCode).toBe(403);
    }
    expect((await stranger.api.get(`${gm.w}/currencies`)).statusCode).toBe(404);
    // A real player claiming to be the GM still sees only their own view.
    const sneaky = apiClient(app, player.cookie, { 'x-view-as': 'gm' });
    expect(idsOf(await sneaky.get(`${gm.w}/currencies`))).toEqual(['gold', 'crown']);
  });

  it("are kept out of the calendar response and the export's calendar", async () => {
    const { gm, player } = await setup();
    await gm.api.put(`${gm.w}/calendar`, { name: 'Earth', definition: GREGORIAN_CALENDAR });
    await gm.api.put(`${gm.w}/currencies`, set);
    for (const who of [gm, player]) {
      const res = await who.api.get(`${gm.w}/calendar`);
      expect(res.body).not.toContain('Guild token');
      expect(res.body).not.toContain('currencies');
    }
    const exported = await gm.api.get(`${gm.w}/export`);
    expect(exported.statusCode, exported.body).toBe(200);
    expect(exported.body).toContain('Earth');
    // The export lists currencies by themselves (the GM's copy has them all), never in the calendar.
    const data = exported.json<{ calendar: object; currencies: { id: string }[] }>();
    expect(JSON.stringify(data.calendar)).not.toContain('currencies');
    expect(data.currencies.map((c) => c.id)).toEqual(['gold', 'crown', 'token']);
    const forPlayers = await gm.api.get(`${gm.w}/export?audience=player`);
    expect(forPlayers.body).not.toContain('Guild token');
  });

  it('survive saving the calendar, and saving them leaves the calendar alone', async () => {
    const { gm } = await setup();
    await gm.api.put(`${gm.w}/calendar`, { name: 'Earth', definition: GREGORIAN_CALENDAR });
    await gm.api.put(`${gm.w}/currencies`, set);
    const calendar = (await gm.api.get(`${gm.w}/calendar`)).json<Calendar>();
    expect(calendar).toMatchObject({ name: 'Earth', isDefault: false });
    expect(calendar.definition.months).toHaveLength(12);
    expect(calendar.definition.weekdayOffset).toBe(5);

    const resaved = await gm.api.put(`${gm.w}/calendar`, {
      name: 'Earth, renamed',
      definition: GREGORIAN_CALENDAR,
    });
    expect(resaved.statusCode, resaved.body).toBe(200);
    expect(resaved.json<Calendar>().name).toBe('Earth, renamed');
    expect(idsOf(await gm.api.get(`${gm.w}/currencies`))).toEqual(['gold', 'crown', 'token']);
  });

  it('can be set before any calendar is saved, and the world still has the default calendar', async () => {
    const { gm } = await setup();
    await gm.api.put(`${gm.w}/currencies`, set);
    const calendar = (await gm.api.get(`${gm.w}/calendar`)).json<Calendar>();
    expect(calendar.isDefault).toBe(true);
    expect(calendar.definition).toEqual(DEFAULT_CALENDAR);
    // Saving a calendar of its own later keeps the currencies.
    await gm.api.put(`${gm.w}/calendar`, { name: 'Earth', definition: GREGORIAN_CALENDAR });
    expect((await gm.api.get(`${gm.w}/calendar`)).json<Calendar>().isDefault).toBe(false);
    expect(idsOf(await gm.api.get(`${gm.w}/currencies`))).toEqual(['gold', 'crown', 'token']);
  });

  it('belong to one world each', async () => {
    const a = await setup();
    const b = await setup();
    await a.gm.api.put(`${a.gm.w}/currencies`, set);
    expect(idsOf(await b.gm.api.get(`${b.gm.w}/currencies`))).toEqual([]);
  });

  it('are refused when they could not be read back', async () => {
    const { gm } = await setup();
    const wrongMain = { ...crown, units: [{ ...crown.units[0], value: 2 }] };
    const wordTwice = { ...crown, units: [{ name: 'x', abbreviation: 'sp', value: 1 }] };
    const bad: [string, unknown][] = [
      ['no coin worth one', { currencies: [wrongMain] }],
      ['a zero rate', { currencies: [{ ...gold, rate: 0 }] }],
      ['no coins', { currencies: [{ ...gold, units: [] }] }],
      ['the same id twice', { currencies: [gold, { ...crown, id: 'gold' }] }],
      ['a word that names two coins', { currencies: [gold, wordTwice] }],
      ['a rate that is not a number', { currencies: [{ ...gold, rate: 'a lot' }] }],
      ['not a list', { currencies: 'gold' }],
    ];
    for (const [name, body] of bad) {
      const res = await gm.api.put(`${gm.w}/currencies`, body as object);
      expect(res.statusCode, name).toBe(400);
    }
    expect(idsOf(await gm.api.get(`${gm.w}/currencies`))).toEqual([]);
  });
});
