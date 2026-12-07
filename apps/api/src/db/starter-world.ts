/*
 * The one-shot starter, "The Hollow Lantern": a small, ready-to-run evening for a table. It fills
 * a world that already exists, through the same services as the sample world (sample-world.ts),
 * and is meant to be played as it is or pulled apart.
 *
 * What it holds: three ready-made heroes, a handful of people and places, the adventure laid out
 * as quests in the order it is played, a one-page map of the village (drawn here as an SVG, so no
 * image file sits in the repository), a handout to give the players, and a session to run it in.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  entityCreateSchema,
  featureCreateSchema,
  handoutCreateSchema,
  mapCreateSchema,
  type RichTextDoc,
} from '@atlas/shared';
import { uploadsDir } from '../lib/storage';
import sharp from '../lib/sharp';
import { createFeature, createMap } from '../modules/atlas/service';
import type { TilingLog } from '../modules/atlas/tiling';
import { createEntity } from '../modules/entities/service';
import { createHandout } from '../modules/handouts/service';
import { listEntityTypes } from '../modules/entity-types/service';
import { createRelationship, listRelationshipTypes } from '../modules/relationships/service';
import { createSession } from '../modules/sessions/service';
import { attachTag, createTag } from '../modules/tags/service';
import type { Db } from './client';

export const ONE_SHOT_WORLD = {
  name: 'The Hollow Lantern',
  description:
    'A one-evening adventure for four: a storm, a locked inn and a cellar that should not be there.',
};

const withSecret = (open: string[], secret: string): RichTextDoc => ({
  type: 'doc',
  content: [
    ...open.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
    {
      type: 'secretBlock',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: secret }] }],
    },
  ],
});

const WIDTH = 1200;
const HEIGHT = 800;
/** Where the places sit on the village map, as fractions of its size. */
const PLACES = {
  inn: [0.46, 0.5] as [number, number],
  well: [0.62, 0.62] as [number, number],
  cellar: [0.46, 0.7] as [number, number],
  ridge: [0.22, 0.22] as [number, number],
};

/** A one-page sketch of the village, in ink on paper. */
function drawVillage(): string {
  const px = (p: [number, number]) =>
    [Math.round(p[0] * WIDTH), Math.round(p[1] * HEIGHT)] as const;
  const [ix, iy] = px(PLACES.inn);
  const [wx, wy] = px(PLACES.well);
  const [cx, cy] = px(PLACES.cellar);
  const [rx, ry] = px(PLACES.ridge);
  const ink = '#3d3327';
  const spots: [number, number][] = [
    [300, 430],
    [330, 560],
    [760, 330],
    [840, 470],
    [720, 600],
    [180, 330],
  ];
  const houses = spots
    .map(
      ([x, y]) =>
        `<rect x="${x}" y="${y}" width="70" height="52" fill="#e4d6b4" stroke="${ink}" stroke-width="3"/>` +
        `<path d="M${x - 6} ${y} L${x + 35} ${y - 26} L${x + 76} ${y}" fill="none" stroke="${ink}" stroke-width="3"/>`,
    )
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
<rect width="${WIDTH}" height="${HEIGHT}" fill="#ece2c9"/>
<rect x="24" y="24" width="${WIDTH - 48}" height="${HEIGHT - 48}" fill="none" stroke="${ink}" stroke-width="6"/>
<path d="M0 700 C250 640 420 760 640 690 S1000 640 ${WIDTH} 720" fill="none" stroke="#7aa0a8" stroke-width="30" opacity="0.6"/>
<path d="M0 400 C300 380 500 420 ${ix} ${iy} S900 520 ${WIDTH} 500" fill="none" stroke="#b79d6b" stroke-width="22" stroke-dasharray="26 14" opacity="0.8"/>
<path d="M${rx - 120} ${ry + 90} L${rx} ${ry - 60} L${rx + 120} ${ry + 90} Z M${rx + 50} ${ry + 90} L${rx + 150} ${ry - 20} L${rx + 260} ${ry + 90} Z" fill="#d8c9a4" stroke="${ink}" stroke-width="3"/>
${houses}
<rect x="${ix - 60}" y="${iy - 40}" width="120" height="80" fill="#d9c18f" stroke="${ink}" stroke-width="4"/>
<path d="M${ix - 70} ${iy - 40} L${ix} ${iy - 84} L${ix + 70} ${iy - 40}" fill="none" stroke="${ink}" stroke-width="4"/>
<circle cx="${wx}" cy="${wy}" r="22" fill="#cddbd3" stroke="${ink}" stroke-width="4"/>
<path d="M${cx - 30} ${cy + 20} L${cx} ${cy - 24} L${cx + 30} ${cy + 20} Z" fill="#8c7a58" stroke="${ink}" stroke-width="3"/>
<text x="${WIDTH / 2}" y="86" text-anchor="middle" font-family="Georgia, serif" font-size="46" fill="${ink}">The Vale of Ash</text>
<text x="${WIDTH / 2}" y="${HEIGHT - 52}" text-anchor="middle" font-family="Georgia, serif" font-size="22" font-style="italic" fill="${ink}">Not to scale. The road is always longer in rain.</text>
</svg>`;
}

export async function fillOneShotWorld(
  db: Db,
  worldId: string,
  userId: string,
  log: TilingLog,
): Promise<void> {
  const types = new Map((await listEntityTypes(db, worldId)).map((t) => [t.key, t.id]));
  const relTypes = new Map((await listRelationshipTypes(db, worldId)).map((t) => [t.key, t.id]));
  const add = (type: string, input: Record<string, unknown>) =>
    createEntity(
      db,
      worldId,
      userId,
      entityCreateSchema.parse({ typeId: types.get(type), ...input }),
    );
  const link = (sourceId: string, key: string, targetId: string) =>
    createRelationship(db, worldId, { sourceId, targetId, typeId: relTypes.get(key)!, notes: '' });

  /* Places */
  const vale = await add('location', {
    name: 'The Vale of Ash',
    visibility: 'public',
    summary: 'A cold valley village on the old salt road, three days from anywhere that matters.',
    fields: { location_type: 'Settlement', population: '~120' },
  });
  const inn = await add('location', {
    name: 'The Hollow Lantern',
    visibility: 'public',
    summary: 'The only inn in the Vale, and tonight the only roof that will have you.',
    fields: { location_type: 'Building' },
    body: withSecret(
      [
        'A long common room, a hearth that smokes in the east wind and a lantern in the window that has never once gone out.',
        'The door sticks. By midnight, it will not open at all.',
      ],
      'The lantern is not a lamp. It is the bait: it draws travellers in out of storms so that what lives in the cellar can feed.',
    ),
  });
  const cellar = await add('location', {
    name: 'The Cellar Below',
    summary: 'Older than the inn. The stairs go down further than the building is tall.',
    fields: { location_type: 'Room' },
  });
  await link(inn.id, 'located_in', vale.id);
  await link(cellar.id, 'located_in', inn.id);

  /* The heroes: three ready-made characters for the table */
  const heroes = [
    [
      'Wren Ashdown',
      'A courier with a sealed letter she has been told not to read.',
      'Quick-witted, a poor liar, loyal past sense.',
    ],
    [
      'Brother Tamsin',
      'A travelling healer who tends anyone, and keeps count of the ones he could not save.',
      'Gentle, stubborn, afraid of the dark.',
    ],
    [
      'Kesh Dovemark',
      'A caravan guard between jobs, with a notched blade and a loud laugh.',
      'Bold, generous, bad with money.',
    ],
  ];
  const party = await createTag(db, worldId, { name: 'Party', color: '#2f6f8f' });
  for (const [name, summary, personality] of heroes as [string, string, string][]) {
    const hero = await add('character', {
      name,
      summary,
      visibility: 'player',
      fields: { life_status: 'Alive', personality },
    });
    await attachTag(db, worldId, hero.id, party.id);
  }

  /* The people of the inn */
  const keeper = await add('character', {
    name: 'Ysolde Marrow',
    visibility: 'public',
    aliases: ['The Landlady'],
    summary: 'Landlady of the Hollow Lantern. Warm, watchful and never seen eating.',
    fields: { life_status: 'Alive', personality: 'Motherly, patient, relentlessly hospitable.' },
    body: withSecret(
      ['She knows every guest’s name before they say it, and pours the first cup herself.'],
      'Ysolde bargained away her husband, years ago, to keep the cellar fed. Now she keeps it fed with strangers.',
    ),
  });
  const hand = await add('faction', {
    name: 'The Ashen Hand',
    summary: 'A cult of lamplighters who believe the lantern must never go out.',
    fields: { faction_type: 'Cult' },
  });
  const heart = await add('item', {
    name: 'The Lantern’s Heart',
    visibility: 'gm',
    summary: 'A coal that burns without fuel. Break it and the cellar loses its hold.',
    fields: { item_type: 'Artifact', rarity: 'Unique' },
  });
  await link(keeper.id, 'located_in', inn.id);
  await link(keeper.id, 'member_of', hand.id);
  await link(heart.id, 'located_in', cellar.id);

  /* The adventure, in order, as quests */
  const act = (name: string, summary: string, objectives: string, visibility: 'player' | 'gm') =>
    add('quest', {
      name,
      visibility,
      summary,
      fields: { status: visibility === 'player' ? 'Ongoing' : 'Not started', objectives },
    });
  const first = await act(
    '1. Storm at the door',
    'The party is driven into the Hollow Lantern by a storm. Let them settle in and meet Ysolde.',
    'Get everyone inside.\nMeet the landlady.\nNotice the lantern.',
    'player',
  );
  const second = await act(
    '2. Locked in',
    'At midnight the door will not open and the windows show only fog. Something knocks from below.',
    'Try the doors and windows.\nFind the trapdoor behind the bar.\nHear what Ysolde will, and will not, say.',
    'gm',
  );
  const third = await act(
    '3. The cellar',
    'Down the stairs: three rooms of old stone and a thing that was once a guest.',
    'Get past the dark.\nFind the Lantern’s Heart.\nDecide what to do about Ysolde.',
    'gm',
  );
  const fourth = await act(
    '4. Break the lantern',
    'Breaking the heart ends the hold, and ends the inn. The night is over when they choose how.',
    'Carry the heart up the stairs.\nBreak it, or bargain with it.\nWalk out at dawn.',
    'gm',
  );
  for (const q of [first, second, third, fourth]) await link(q.id, 'located_in', inn.id);
  await createSession(db, worldId, userId, {
    name: 'Session 1: The Hollow Lantern',
    visibility: 'player',
  });

  /* A handout to give the players once they are inside */
  await createHandout(
    db,
    worldId,
    userId,
    handoutCreateSchema.parse({
      title: 'A note under the door',
      body: 'Do not follow the light.\nIf you must stay, keep your boots on and the lamp lit.\nIf you hear her singing, do not answer.',
      visibility: 'gm',
      entityId: inn.id,
    }),
  );

  /* The map */
  const directory = uploadsDir();
  await mkdir(directory, { recursive: true });
  const path = join(directory, randomUUID());
  await sharp(Buffer.from(drawVillage())).png().toFile(path);
  try {
    const map = await createMap(
      db,
      worldId,
      mapCreateSchema.parse({
        name: 'The Vale of Ash',
        description: 'The village and the road. Drawn for the starter world.',
        entityId: vale.id,
        visibility: 'public',
      }),
      { path, width: WIDTH, height: HEIGHT },
      log,
    );
    const feature = (input: Record<string, unknown>) =>
      createFeature(db, worldId, map.id, featureCreateSchema.parse(input));
    await feature({
      kind: 'pin',
      points: [PLACES.inn],
      entityId: inn.id,
      visibility: 'public',
      size: 'lg',
    });
    await feature({
      kind: 'pin',
      points: [PLACES.cellar],
      entityId: cellar.id,
      gmNotes: 'Only here once the trapdoor is found.',
    });
    await feature({
      kind: 'pin',
      points: [PLACES.well],
      label: 'The well',
      notes: 'The water tastes of ash.',
      visibility: 'public',
      icon: 'droplet',
    });
  } finally {
    // After a successful create the file has moved, so this only cleans up failures.
    await rm(path, { force: true });
  }
}
