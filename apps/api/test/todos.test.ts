import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_TODOS, TODO_KEY_LIMIT, type Entity, type Todo, type WorldExport } from '@atlas/shared';
import { buildApp } from '../src/app';
import { apiClient, joinWorld, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const make = async (title: string, extra: object = {}) => {
    const res = await api.post(`${w}/todos`, { title, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Todo>();
  };
  const list = async (client = api) => {
    const res = await client.get(`${w}/todos`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Todo[]>();
  };
  const entry = async (name: string) =>
    (await api.post(`${w}/entities`, { typeId: ctx.typeId('item'), name })).json<Entity>();
  return { ...ctx, make, list, entry };
}

describe('to-do list', () => {
  it('adds, edits, ticks and deletes tasks', async () => {
    const { api, w, make, list } = await setup();
    const todo = await make('  Name the harbour  ', { notes: 'Not Havenmouth.' });
    expect(todo).toMatchObject({ title: 'Name the harbour', done: false, entity: null });

    const edited = await api.patch(`${w}/todos/${todo.id}`, { title: 'Name the port' });
    expect(edited.json<Todo>().title).toBe('Name the port');

    const ticked = (await api.patch(`${w}/todos/${todo.id}`, { done: true })).json<Todo>();
    expect(ticked.done).toBe(true);
    expect(ticked.doneAt).not.toBeNull();
    // Ticking again does not move the finish time.
    const again = (await api.patch(`${w}/todos/${todo.id}`, { done: true })).json<Todo>();
    expect(again.doneAt).toBe(ticked.doneAt);

    const unticked = (await api.patch(`${w}/todos/${todo.id}`, { done: false })).json<Todo>();
    expect(unticked).toMatchObject({ done: false, doneAt: null });

    expect((await api.delete(`${w}/todos/${todo.id}`)).statusCode).toBe(204);
    expect(await list()).toHaveLength(0);
    expect((await api.delete(`${w}/todos/${todo.id}`)).statusCode).toBe(404);
  });

  it('rejects an empty title', async () => {
    const { api, w } = await setup();
    expect((await api.post(`${w}/todos`, { title: '   ' })).statusCode).toBe(400);
  });

  it('lists open tasks first in the order they were added, then finished ones, latest first', async () => {
    const { api, w, make, list } = await setup();
    const a = await make('A');
    const b = await make('B');
    const c = await make('C');
    await api.patch(`${w}/todos/${a.id}`, { done: true });
    await api.patch(`${w}/todos/${c.id}`, { done: true });
    expect((await list()).map((t) => t.title)).toEqual(['B', 'C', 'A']);
    expect(b.done).toBe(false);
  });

  it('links a task to an entry, and drops the link when the entry is trashed or deleted', async () => {
    const { api, w, make, list, entry } = await setup();
    const ring = await entry('Lost Ring');
    const todo = await make('Describe the ring', { entityId: ring.id });
    expect(todo.entity).toMatchObject({ id: ring.id, name: 'Lost Ring' });

    await api.delete(`${w}/entities/${ring.id}`);
    expect((await list())[0]!.entity).toBeNull();

    await api.post(`${w}/trash/${ring.id}/restore`);
    expect((await list())[0]!.entity?.name).toBe('Lost Ring');

    await api.delete(`${w}/entities/${ring.id}`);
    expect((await api.delete(`${w}/trash/${ring.id}`)).statusCode).toBe(204);
    expect((await list())[0]).toMatchObject({ title: 'Describe the ring', entity: null });
  });

  it('refuses an entry from another world or in the trash, and can unlink', async () => {
    const { api, w, make, entry } = await setup();
    const other = await setup();
    const foreign = await other.entry('Foreign');
    expect((await api.post(`${w}/todos`, { title: 'x', entityId: foreign.id })).statusCode).toBe(
      404,
    );

    const ring = await entry('Ring');
    const todo = await make('Ring task', { entityId: ring.id });
    await api.delete(`${w}/entities/${ring.id}`);
    expect((await api.patch(`${w}/todos/${todo.id}`, { entityId: ring.id })).statusCode).toBe(404);
    const unlinked = await api.patch(`${w}/todos/${todo.id}`, { entityId: null });
    expect(unlinked.json<Todo>().entity).toBeNull();
  });

  it('clears finished tasks only', async () => {
    const { api, w, make, list } = await setup();
    const a = await make('Done one');
    await make('Open one');
    await api.patch(`${w}/todos/${a.id}`, { done: true });
    const res = await api.post(`${w}/todos/clear-done`);
    expect(res.json()).toEqual({ removed: 1 });
    expect((await list()).map((t) => t.title)).toEqual(['Open one']);
  });

  it('keeps tasks inside their own world', async () => {
    const { api, w, make } = await setup();
    const other = await setup();
    const todo = await make('Mine');
    expect((await other.api.get(`${w}/todos`)).statusCode).toBe(404);
    expect((await other.api.patch(`${other.w}/todos/${todo.id}`, { done: true })).statusCode).toBe(
      404,
    );
    expect((await api.get(`${w}/todos`)).json<Todo[]>()).toHaveLength(1);
  });

  it('is for the GM and editors, not for players, readers or the player preview', async () => {
    const { w, make, world, cookie } = await setup();
    await make('Secret plan');
    const editor = await joinWorld(app, world.id, 'editor');
    const player = await joinWorld(app, world.id, 'player');
    const reader = await joinWorld(app, world.id, 'reader');
    expect((await editor.api.get(`${w}/todos`)).statusCode).toBe(200);
    expect((await editor.api.post(`${w}/todos`, { title: 'Editor idea' })).statusCode).toBe(201);
    for (const who of [player, reader]) {
      expect((await who.api.get(`${w}/todos`)).statusCode).toBe(403);
      expect((await who.api.post(`${w}/todos`, { title: 'x' })).statusCode).toBe(403);
    }
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect((await preview.get(`${w}/todos`)).statusCode).toBe(403);
  });

  it('stops at the limit per world', async () => {
    const { api, w, world } = await setup();
    const { db } = await import('../src/db/client');
    const { todos } = await import('../src/db/schema');
    await db
      .insert(todos)
      .values(Array.from({ length: MAX_TODOS }, (_, i) => ({ worldId: world.id, title: `t${i}` })));
    const res = await api.post(`${w}/todos`, { title: 'one too many' });
    expect(res.statusCode).toBe(409);
  });

  it('is part of the world export', async () => {
    const { api, w, make } = await setup();
    await make('Export me');
    const exported = (await api.get(`${w}/export`)).json<WorldExport>();
    expect(exported.todos.map((t) => t.title)).toEqual(['Export me']);
  });
});

describe('due dates and priorities', () => {
  it('starts with no date and normal priority', async () => {
    const { make } = await setup();
    expect(await make('Plain')).toMatchObject({ dueOn: null, priority: 'normal' });
  });

  it('sets, changes and clears a due date and a priority', async () => {
    const { api, w, make } = await setup();
    const todo = await make('Draw the coast', { dueOn: '2027-03-03', priority: 'high' });
    expect(todo).toMatchObject({ dueOn: '2027-03-03', priority: 'high' });

    const changed = await api.patch(`${w}/todos/${todo.id}`, {
      dueOn: '2027-02-28',
      priority: 'low',
    });
    expect(changed.json<Todo>()).toMatchObject({ dueOn: '2027-02-28', priority: 'low' });
    // A patch that leaves them out leaves them alone.
    const renamed = await api.patch(`${w}/todos/${todo.id}`, { title: 'Draw the north coast' });
    expect(renamed.json<Todo>()).toMatchObject({ dueOn: '2027-02-28', priority: 'low' });
    const cleared = await api.patch(`${w}/todos/${todo.id}`, { dueOn: null });
    expect(cleared.json<Todo>().dueOn).toBeNull();
  });

  it('keeps the date exactly as written, whatever the time zone of the server', async () => {
    const { api, w, make } = await setup();
    const todo = await make('Edge', { dueOn: '2026-12-31' });
    expect(todo.dueOn).toBe('2026-12-31');
    const again = (await api.get(`${w}/todos`)).json<Todo[]>()[0]!;
    expect(again.dueOn).toBe('2026-12-31');
  });

  it('refuses dates that are not real or out of range, and unknown priorities', async () => {
    const { api, w, make } = await setup();
    const todo = await make('Valid');
    for (const dueOn of [
      '2027-02-29',
      '2026-13-01',
      '1999-12-31',
      '2101-01-01',
      '03/03/2027',
      '2027-3-3',
      '2027-03-03T10:00:00Z',
      '',
      5,
    ]) {
      expect((await api.post(`${w}/todos`, { title: 'x', dueOn })).statusCode, String(dueOn)).toBe(
        400,
      );
      expect((await api.patch(`${w}/todos/${todo.id}`, { dueOn })).statusCode, String(dueOn)).toBe(
        400,
      );
    }
    for (const priority of ['urgent', 'none', 'HIGH', 3, null]) {
      expect((await api.post(`${w}/todos`, { title: 'x', priority })).statusCode).toBe(400);
      expect((await api.patch(`${w}/todos/${todo.id}`, { priority })).statusCode).toBe(400);
    }
  });
});

describe('manual order', () => {
  const titles = (todos: Todo[]) => todos.map((t) => t.title);

  it('puts new tasks at the end, so the order is the order they were added', async () => {
    const { make, list } = await setup();
    await make('A');
    await make('B');
    await make('C');
    const todos = await list();
    expect(titles(todos)).toEqual(['A', 'B', 'C']);
    expect(todos.map((t) => t.sortKey)).toEqual([...todos.map((t) => t.sortKey)].sort());
  });

  it('moves a task after or before another, changing only that task', async () => {
    const { api, w, make, list } = await setup();
    const a = await make('A');
    const b = await make('B');
    const c = await make('C');
    const d = await make('D');
    const before = new Map((await list()).map((t) => [t.title, t.sortKey]));

    const moved = await api.post(`${w}/todos/${a.id}/move`, { afterId: c.id });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json<Todo>().title).toBe('A');
    expect(titles(await list())).toEqual(['B', 'C', 'A', 'D']);

    await api.post(`${w}/todos/${d.id}/move`, { beforeId: b.id });
    expect(titles(await list())).toEqual(['D', 'B', 'C', 'A']);

    await api.post(`${w}/todos/${d.id}/move`, { afterId: a.id });
    expect(titles(await list())).toEqual(['B', 'C', 'A', 'D']);

    const after = new Map((await list()).map((t) => [t.title, t.sortKey]));
    for (const name of ['B', 'C']) expect(after.get(name)).toBe(before.get(name));
    expect(after.get('A')).not.toBe(before.get('A'));
  });

  it('survives many moves to the same spot', async () => {
    const { api, w, make, list } = await setup();
    const first = await make('first');
    await make('second');
    const added: string[] = [];
    for (let i = 0; i < 80; i++) added.push((await make(`n${i}`)).id);
    // Each task in turn is squeezed in right after the first one.
    for (const id of added) {
      expect((await api.post(`${w}/todos/${id}/move`, { afterId: first.id })).statusCode).toBe(200);
    }
    const todos = await list();
    expect(todos[0]!.title).toBe('first');
    expect(titles(todos).slice(1, 4)).toEqual(['n79', 'n78', 'n77']);
    expect(todos.at(-1)!.title).toBe('second');
    expect(new Set(todos.map((t) => t.sortKey)).size).toBe(todos.length);
    expect(Math.max(...todos.map((t) => t.sortKey.length))).toBeLessThanOrEqual(TODO_KEY_LIMIT + 1);
  });

  it('renumbers by itself when keys run out of room, keeping the order', async () => {
    const { api, w, make, list } = await setup();
    const { db } = await import('../src/db/client');
    const { todos } = await import('../src/db/schema');
    const one = await make('one');
    const two = await make('two');
    const three = await make('three');
    // Tasks with the same key leave no room between them (they are told apart by id).
    await db.update(todos).set({ sortKey: '5' });
    const [first, second] = [one, two].sort((a, b) => (a.id < b.id ? -1 : 1));
    const res = await api.post(`${w}/todos/${three.id}/move`, { afterId: first!.id });
    expect(res.statusCode, res.body).toBe(200);
    const ids = (await list()).map((t) => t.id);
    expect(ids).toEqual([first!.id, three.id, second!.id]);
    expect(new Set((await list()).map((t) => t.sortKey)).size).toBe(3);
  });

  it('validates a move', async () => {
    const { api, w, make } = await setup();
    const other = await setup();
    const a = await make('A');
    const b = await make('B');
    const foreign = await other.make('Foreign');
    const move = (id: string, body: object) => api.post(`${w}/todos/${id}/move`, body);
    expect((await move(a.id, {})).statusCode).toBe(400);
    expect((await move(a.id, { afterId: b.id, beforeId: b.id })).statusCode).toBe(400);
    expect((await move(a.id, { afterId: null })).statusCode).toBe(400);
    expect((await move(a.id, { afterId: 'nope' })).statusCode).toBe(400);
    // A client cannot send a key of its own; it is not part of a move.
    expect((await move(a.id, { sortKey: 'zzz', afterId: b.id })).statusCode).toBe(200);
    expect((await move(a.id, { afterId: a.id })).statusCode).toBe(404);
    expect((await move(a.id, { afterId: foreign.id })).statusCode).toBe(404);
    expect((await move(foreign.id, { afterId: a.id })).statusCode).toBe(404);
    expect((await move('00000000-0000-4000-8000-000000000000', { afterId: a.id })).statusCode).toBe(
      404,
    );
    // The client's key was ignored.
    expect((await api.get(`${w}/todos`)).json<Todo[]>().every((t) => t.sortKey !== 'zzz')).toBe(
      true,
    );
  });

  it('does not accept a key in a patch or on creation', async () => {
    const { api, w, make, list } = await setup();
    const a = await make('A', { sortKey: 'zzz' });
    await api.patch(`${w}/todos/${a.id}`, { sortKey: 'zzz' });
    expect((await list())[0]!.sortKey).not.toBe('zzz');
  });

  it('only the GM and editors can move tasks', async () => {
    const { w, make, world, list, cookie } = await setup();
    const a = await make('A');
    const b = await make('B');
    const editor = await joinWorld(app, world.id, 'editor');
    const player = await joinWorld(app, world.id, 'player');
    const reader = await joinWorld(app, world.id, 'reader');
    const outsider = await setup();
    const path = `${w}/todos/${a.id}/move`;
    expect((await editor.api.post(path, { afterId: b.id })).statusCode).toBe(200);
    for (const who of [player, reader]) {
      expect((await who.api.post(path, { afterId: b.id })).statusCode).toBe(403);
    }
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect((await preview.post(path, { beforeId: b.id })).statusCode).toBe(403);
    expect((await outsider.api.post(path, { beforeId: b.id })).statusCode).toBe(404);
    expect((await list()).map((t) => t.title)).toEqual(['B', 'A']);
  });
});

describe('sorting the list', () => {
  async function filled() {
    const ctx = await setup();
    const { make } = ctx;
    await make('late low', { dueOn: '2027-05-01', priority: 'low' });
    await make('early normal', { dueOn: '2027-03-01' });
    await make('undated high', { priority: 'high' });
    await make('early high', { dueOn: '2027-03-01', priority: 'high' });
    const done = await make('finished', { dueOn: '2020-01-01', priority: 'high' });
    await ctx.api.patch(`${ctx.w}/todos/${done.id}`, { done: true });
    return ctx;
  }
  const get = async (ctx: Awaited<ReturnType<typeof filled>>, query = '') =>
    (await ctx.api.get(`${ctx.w}/todos${query}`)).json<Todo[]>().map((t) => t.title);

  it('lists in the manual order by default, finished last', async () => {
    const ctx = await filled();
    const expected = ['late low', 'early normal', 'undated high', 'early high', 'finished'];
    expect(await get(ctx)).toEqual(expected);
    expect(await get(ctx, '?sort=order')).toEqual(expected);
  });

  it('sorts by due date, undated tasks after dated ones', async () => {
    const ctx = await filled();
    expect(await get(ctx, '?sort=due')).toEqual([
      'early normal',
      'early high',
      'late low',
      'undated high',
      'finished',
    ]);
  });

  it('sorts by priority, then due date', async () => {
    const ctx = await filled();
    expect(await get(ctx, '?sort=priority')).toEqual([
      'early high',
      'undated high',
      'early normal',
      'late low',
      'finished',
    ]);
  });

  it('refuses an unknown sort', async () => {
    const ctx = await filled();
    expect((await ctx.api.get(`${ctx.w}/todos?sort=random`)).statusCode).toBe(400);
  });

  it('breaks ties in due date and priority by the manual order', async () => {
    const ctx = await filled();
    const all = (await ctx.api.get(`${ctx.w}/todos`)).json<Todo[]>();
    const last = all.find((t) => t.title === 'early high')!;
    await ctx.api.post(`${ctx.w}/todos/${last.id}/move`, { beforeId: all[0]!.id });
    expect((await get(ctx))[0]).toBe('early high');
    // Equal dates fall back to the manual order, which now has 'early high' first.
    expect((await get(ctx, '?sort=due')).slice(0, 2)).toEqual(['early high', 'early normal']);
  });
});

describe('tasks from before the migration', () => {
  it('get an order from when they were added, and normal priority', async () => {
    const { api, w, world, make } = await setup();
    const { db } = await import('../src/db/client');
    const { todos } = await import('../src/db/schema');
    // Three tasks as they were before: no key, added at known times.
    const rows = await db
      .insert(todos)
      .values(
        ['old A', 'old B', 'old C'].map((title, i) => ({
          worldId: world.id,
          title,
          createdAt: new Date(2025, 0, 1 + i),
        })),
      )
      .returning();
    expect(rows.every((r) => r.sortKey === '' && r.priority === 'normal' && r.dueOn === null)).toBe(
      true,
    );
    // Run the migration's own backfill statement.
    const file = readFileSync(
      new URL('../drizzle/0038_todo_due_priority_order.sql', import.meta.url),
      'utf8',
    );
    const backfill = file.split('--> statement-breakpoint').at(-1)!;
    expect(backfill).toContain('UPDATE "todos"');
    await db.execute(sql.raw(backfill));

    const list = (await api.get(`${w}/todos`)).json<Todo[]>();
    expect(list.map((t) => t.title)).toEqual(['old A', 'old B', 'old C']);
    expect(list.every((t) => t.sortKey.length > 0)).toBe(true);
    // New tasks and moves still work against the migrated keys.
    const fresh = await make('new D');
    expect((await api.get(`${w}/todos`)).json<Todo[]>().at(-1)!.title).toBe('new D');
    const moved = await api.post(`${w}/todos/${fresh.id}/move`, { afterId: list[0]!.id });
    expect(moved.statusCode).toBe(200);
    expect((await api.get(`${w}/todos`)).json<Todo[]>().map((t) => t.title)).toEqual([
      'old A',
      'new D',
      'old B',
      'old C',
    ]);
  });

  it('keeps the new fields in the export', async () => {
    const { api, w, make } = await setup();
    await make('Exported', { dueOn: '2027-01-02', priority: 'high' });
    const exported = (await api.get(`${w}/export`)).json<WorldExport>();
    expect(exported.todos[0]).toMatchObject({ dueOn: '2027-01-02', priority: 'high' });
  });
});
