/*
 * Times the API against the scale-test world (scale-world.ts). It calls a RUNNING API over HTTP,
 * as the GM, as the player and, for the public wiki, with no account, and prints a table.
 *
 *   1. make the world:   DATABASE_URL=... pnpm --filter @atlas/api seed:scale
 *   2. start the API:    DATABASE_URL=... API_PORT=3192 pnpm --filter @atlas/api exec tsx src/db/scale-serve.ts
 *   3. time it:          DATABASE_URL=... pnpm --filter @atlas/api exec tsx src/db/scale-measure.ts --base http://localhost:3192
 *
 * Options: --base <url>  --runs <n> (default 3)  --out <file.json>  --only <text> (cases whose name has it)
 *          --writes (also time making, renaming and removing an entry; it cleans up after itself)
 * Each line shows the first call (the cold one) and the median of the runs, in milliseconds.
 * It reads ids (the busiest entry, the biggest map…) straight from DATABASE_URL.
 */
import { writeFile } from 'node:fs/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { sql as raw } from './client';

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const BASE = option('base') ?? 'http://localhost:3192';
const RUNS = Number(option('runs') ?? 3);
const ONLY = option('only');
const OUT = option('out');
const WRITES = args.includes('--writes');
const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'scale-password';

/**
 * A plain HTTP call. The built-in fetch gives up on a reply that takes over five minutes to
 * start, and a slow export is exactly what is being timed here.
 */
function call(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ response: IncomingMessage; abort: () => void }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      new URL(path, BASE),
      {
        method,
        headers: body ? { ...headers, 'content-length': String(Buffer.byteLength(body)) } : headers,
      },
      (response) => resolve({ response, abort: () => req.destroy() }),
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function readAll(response: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function signIn(email: string): Promise<string> {
  const { response } = await call(
    'POST',
    '/api/auth/sign-in/email',
    { 'content-type': 'application/json', origin: ORIGIN },
    JSON.stringify({ email, password: PASSWORD }),
  );
  await readAll(response);
  if ((response.statusCode ?? 0) >= 300)
    throw new Error(`Sign-in for ${email} failed: ${response.statusCode}`);
  return (response.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]).join('; ');
}

interface Case {
  name: string;
  as: 'gm' | 'player' | 'public';
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  runs?: number;
  /** Times only until the response starts (a stream). */
  stream?: boolean;
}

interface Result {
  name: string;
  as: string;
  status: number;
  firstMs: number;
  medianMs: number;
  bytes: number;
}

async function main() {
  const [world] = await raw<{ id: string; slug: string; owner_id: string }[]>`
    select id, slug, owner_id from worlds where name like 'Scale test world%' order by created_at desc limit 1`;
  if (!world) throw new Error('No scale-test world found; run seed:scale first.');
  const w = `/api/worlds/${world.id}`;
  const one = async <T>(query: Promise<T[]>) => (await query)[0]!;

  const hub = await one(raw<{ id: string }[]>`
    select e.id from entities e join relationships r on r.source_id = e.id or r.target_id = e.id
    where e.world_id = ${world.id} group by e.id order by count(*) desc, e.id limit 1`);
  const family = await one(raw<{ id: string }[]>`
    select r.source_id as id from relationships r join relationship_types t on t.id = r.type_id
    where r.world_id = ${world.id} and t.key = 'parent_of' group by r.source_id order by count(*) desc, r.source_id limit 1`);
  const bigMap = await one(raw<{ id: string }[]>`
    select map_id as id from map_features where world_id = ${world.id} group by map_id order by count(*) desc, map_id limit 1`);
  const publicMap = await one(raw<{ id: string }[]>`
    select f.map_id as id from map_features f join maps m on m.id = f.map_id
    where f.world_id = ${world.id} and m.visibility <> 'gm' group by f.map_id order by count(*) desc, f.map_id limit 1`);
  const fogMap = await one(raw<{ id: string }[]>`
    select m.id from maps m where m.world_id = ${world.id} and m.fog_enabled and m.visibility <> 'gm' order by m.created_at limit 1`);
  const scene = await one(raw<{ id: string }[]>`
    select id from manuscript_nodes where world_id = ${world.id} and kind = 'scene' order by created_at limit 1 offset 700`);
  const type = await one(raw<{ id: string }[]>`
    select t.id from entity_types t where t.world_id = ${world.id} and t.key = 'character'`);
  const location = await one(raw<{ id: string }[]>`
    select t.id from entity_types t where t.world_id = ${world.id} and t.key = 'location'`);
  const tag = await one(raw<{ id: string }[]>`
    select tag_id as id from entity_tags et join entities e on e.id = et.entity_id
    where e.world_id = ${world.id} group by tag_id order by count(*) desc limit 1`);
  const publicEntry = await one(raw<{ id: string }[]>`
    select id from entities where world_id = ${world.id} and visibility = 'public' and reveal_node_id is null
    and deleted_at is null order by created_at limit 1 offset 40`);
  const bookEntries = await raw<{ id: string }[]>`
    select id from entities where world_id = ${world.id} and visibility <> 'gm' and deleted_at is null
    order by name limit 300`;

  const cases: Case[] = [];
  const both = (c: Omit<Case, 'as'>) => {
    cases.push({ ...c, as: 'gm' }, { ...c, as: 'player' });
  };
  // Entries
  both({ name: 'entity list, first page (one type)', path: `${w}/entities?typeId=${type.id}` });
  both({
    name: 'entity list, first page of all types, by recent',
    path: `${w}/entities?sort=updated&limit=100`,
  });
  both({
    name: 'entity list, filtered by tag',
    path: `${w}/entities?typeId=${type.id}&tagId=${tag.id}`,
  });
  both({
    name: 'entity list, filtered by visibility',
    path: `${w}/entities?visibility=public&typeId=${location.id}`,
  });
  both({ name: 'entity index (every name, for pickers)', path: `${w}/entities/index` });
  cases.push({
    name: 'mention index (every name and summary)',
    as: 'gm',
    path: `${w}/mention-index`,
  });
  both({ name: 'search, a word', path: `${w}/search?q=harbour` });
  both({ name: 'search, a name prefix', path: `${w}/search?q=Aldor` });
  both({ name: 'entry with many relationships', path: `${w}/entities/${hub.id}` });
  both({ name: 'relationships of that entry', path: `${w}/entities/${hub.id}/relationships` });
  both({
    name: 'where an entry appears in the manuscript',
    path: `${w}/entities/${hub.id}/appearances`,
  });
  // Manuscript
  cases.push({ name: 'manuscript tree', as: 'gm', path: `${w}/manuscript` });
  cases.push({ name: 'one scene', as: 'gm', path: `${w}/manuscript/scenes/${scene.id}` });
  cases.push({ name: 'word check', as: 'gm', path: `${w}/manuscript/word-check` });
  cases.push({ name: 'continuity checker', as: 'gm', path: `${w}/continuity`, runs: 2 });
  // Graph
  both({ name: 'graph, most connected', path: `${w}/graph` });
  both({
    name: 'graph, around the busiest entry (depth 2)',
    path: `${w}/graph?focus=${hub.id}&depth=2&limit=300`,
  });
  both({
    name: 'family tree (3 up, 3 down, extended)',
    path: `${w}/family/${family.id}?extended=true`,
  });
  both({ name: 'timeline', path: `${w}/timeline` });
  // Maps
  both({ name: 'map list', path: `${w}/maps` });
  cases.push({
    name: 'map with all its pins (GM)',
    as: 'gm',
    path: `${w}/maps/${bigMap.id}/features`,
  });
  both({
    name: 'biggest shared map with all its pins',
    path: `${w}/maps/${publicMap.id}/features`,
  });
  cases.push({
    name: 'fogged map (player)',
    as: 'player',
    path: `${w}/maps/${fogMap.id}/features`,
  });
  cases.push({ name: 'fogged map (GM)', as: 'gm', path: `${w}/maps/${fogMap.id}/features` });
  // Feeds
  both({ name: 'activity feed', path: `${w}/activity` });
  both({ name: 'comments inbox (open)', path: `${w}/comments?status=open` });
  both({ name: 'comments inbox (resolved)', path: `${w}/comments?status=resolved` });
  both({ name: 'comments on one entry', path: `${w}/entities/${publicEntry.id}/comments` });
  // Reader wiki, no account
  cases.push(
    { name: 'wiki home', as: 'public', path: `/api/wiki/${world.slug}` },
    { name: 'wiki entry', as: 'public', path: `/api/wiki/${world.slug}/entries/${publicEntry.id}` },
    { name: 'wiki timeline', as: 'public', path: `/api/wiki/${world.slug}/timeline` },
    { name: 'wiki graph', as: 'public', path: `/api/wiki/${world.slug}/graph` },
    { name: 'wiki maps', as: 'public', path: `/api/wiki/${world.slug}/maps` },
  );
  // Exports (GM)
  cases.push(
    { name: 'export JSON', as: 'gm', path: `${w}/export`, runs: 2 },
    { name: 'export JSON (player copy)', as: 'gm', path: `${w}/export?audience=player`, runs: 2 },
    { name: 'export Markdown', as: 'gm', path: `${w}/export/markdown`, runs: 1 },
    { name: 'export story bible PDF', as: 'gm', path: `${w}/export/story-bible.pdf`, runs: 1 },
    {
      name: 'export book PDF (300 entries)',
      as: 'gm',
      method: 'POST',
      path: `${w}/export/book.pdf`,
      body: { title: 'Scale book', entryIds: bookEntries.map((e) => e.id), audience: 'player' },
      runs: 1,
    },
    { name: 'export Foundry module', as: 'gm', path: `${w}/export/foundry`, runs: 1 },
  );
  // Live updates
  both({ name: 'live updates stream: time to connect', path: `${w}/events`, stream: true });

  if (WRITES) {
    cases.push({
      name: 'create an entry',
      as: 'gm',
      method: 'POST',
      path: `${w}/entities`,
      body: { typeId: type.id, name: 'Zzyzx Scale Probe', summary: 'Probe' },
      runs: 1,
    });
  }

  const cookies = {
    gm: await signIn('scale-gm@atlas.local'),
    player: await signIn('scale-player@atlas.local'),
  };
  const results: Result[] = [];
  let probeId: string | null = null;

  for (const c of cases) {
    if (ONLY && !c.name.includes(ONLY)) continue;
    const times: number[] = [];
    let status = 0;
    let bytes = 0;
    const runs = c.runs ?? RUNS;
    for (let run = 0; run < runs; run++) {
      const headers: Record<string, string> = { origin: ORIGIN };
      if (c.as !== 'public') headers.cookie = cookies[c.as];
      if (c.body) headers['content-type'] = 'application/json';
      const t0 = performance.now();
      const { response, abort } = await call(
        c.method ?? 'GET',
        c.path,
        headers,
        c.body ? JSON.stringify(c.body) : undefined,
      );
      status = response.statusCode ?? 0;
      if (c.stream) {
        // Time until the first bytes of the stream arrive, then hang up.
        const first = await new Promise<Buffer>((resolve) =>
          response.once('data', (chunk: Buffer) => resolve(chunk)),
        );
        bytes = first.length;
        times.push(performance.now() - t0);
        abort();
        break;
      }
      const body = await readAll(response);
      bytes = body.length;
      if (c.name === 'create an entry' && status === 201) {
        probeId = (JSON.parse(body.toString()) as { id: string }).id;
      }
      times.push(performance.now() - t0);
    }
    const sorted = [...times].sort((a, b) => a - b);
    results.push({
      name: c.name,
      as: c.as,
      status,
      firstMs: Math.round(times[0]!),
      medianMs: Math.round(sorted[Math.floor(sorted.length / 2)]!),
      bytes,
    });
    const r = results.at(-1)!;
    console.info(
      `${r.name.padEnd(52)} ${r.as.padEnd(7)} ${String(r.status).padEnd(4)} first ${String(r.firstMs).padStart(6)} ms  median ${String(r.medianMs).padStart(6)} ms  ${(r.bytes / 1024).toFixed(0).padStart(7)} KB`,
    );
  }

  if (WRITES && probeId) {
    const timed = async (name: string, method: string, path: string, body?: unknown) => {
      const t0 = performance.now();
      const { response } = await call(
        method,
        path,
        {
          origin: ORIGIN,
          cookie: cookies.gm,
          // Only a call with a body says it is JSON; the server refuses an empty JSON body.
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body ? JSON.stringify(body) : undefined,
      );
      await readAll(response);
      const ms = Math.round(performance.now() - t0);
      results.push({
        name,
        as: 'gm',
        status: response.statusCode ?? 0,
        firstMs: ms,
        medianMs: ms,
        bytes: 0,
      });
      console.info(`${name.padEnd(52)} gm      ${response.statusCode}  ${ms} ms`);
    };
    await timed('rename an entry', 'PATCH', `${w}/entities/${probeId}`, {
      name: 'Zzyzx Scale Probe Two',
    });
    await timed('move an entry to the trash', 'DELETE', `${w}/entities/${probeId}`);
    await timed('delete an entry for good', 'DELETE', `${w}/trash/${probeId}`);
  }

  if (OUT) await writeFile(OUT, JSON.stringify(results, null, 2));
}

try {
  await main();
} finally {
  await raw.end();
}
