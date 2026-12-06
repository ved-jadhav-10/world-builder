import { describe, expect, it } from 'vitest';
import {
  checkContinuity,
  describeFinding,
  featureAnchor,
  parseLifespan,
  shortHash,
  type ContinuityEntity,
  type ContinuityInput,
  type ContinuityLink,
  type ContinuityMap,
  type ContinuityMapFeature,
  type ContinuityScene,
} from './continuity';

const YEAR = 360;
const person = (
  id: string,
  startDay: number | null = null,
  endDay: number | null = null,
): ContinuityEntity => ({ id, name: id, kind: 'person', startDay, endDay });
const thing = (
  id: string,
  startDay: number | null = null,
  endDay: number | null = null,
): ContinuityEntity => ({ id, name: id, kind: 'other', startDay, endDay });
const scene = (
  id: string,
  day: number | null,
  extra: Partial<ContinuityScene> = {},
): ContinuityScene => ({ id, title: id, day, povId: null, locationId: null, ...extra });
const link = (
  id: string,
  type: string,
  sourceId: string,
  targetId: string,
  fromDay: number | null = null,
  toDay: number | null = null,
): ContinuityLink => ({
  id,
  type,
  label: type.replace('_', ' '),
  sourceId,
  targetId,
  fromDay,
  toDay,
});

const run = (input: Partial<ContinuityInput>) =>
  checkContinuity({
    entities: [],
    scenes: [],
    mentions: [],
    links: [],
    daysPerYear: YEAR,
    maps: [],
    mapFeatures: [],
    lifespans: [],
    ...input,
  });
const rules = (input: Partial<ContinuityInput>) => run(input).map((f) => f.rule);

describe('appears after the end / before the start', () => {
  it('flags a character mentioned in a scene set after their end date', () => {
    const findings = run({
      entities: [person('mira', 0, 1000)],
      scenes: [scene('s1', 900), scene('s2', 1500), scene('s3', 2000)],
      mentions: [
        { sceneId: 's1', entityId: 'mira' },
        { sceneId: 's2', entityId: 'mira' },
        { sceneId: 's3', entityId: 'mira' },
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: 'after_end',
      severity: 'warning',
      entityIds: ['mira'],
      sceneIds: ['s2', 's3'],
      days: [1000],
    });
  });

  it('flags a mention before the start date', () => {
    const findings = run({
      entities: [person('kid', 500)],
      scenes: [scene('old', 100), scene('new', 600)],
      mentions: [
        { sceneId: 'old', entityId: 'kid' },
        { sceneId: 'new', entityId: 'kid' },
      ],
    });
    expect(findings.map((f) => [f.rule, f.sceneIds])).toEqual([['before_start', ['old']]]);
  });

  it('treats the end day itself as still present', () => {
    expect(
      rules({
        entities: [person('mira', 0, 1000)],
        scenes: [scene('s', 1000)],
        mentions: [{ sceneId: 's', entityId: 'mira' }],
      }),
    ).toEqual([]);
  });

  it('ignores scenes with no date, and entries with no dates', () => {
    expect(
      rules({
        entities: [person('a', 0, 10), person('b')],
        scenes: [scene('undated', null), scene('later', 999)],
        mentions: [
          { sceneId: 'undated', entityId: 'a' },
          { sceneId: 'later', entityId: 'b' },
        ],
      }),
    ).toEqual([]);
  });

  it('is only a notice for places and things, and a warning for people', () => {
    const findings = run({
      entities: [thing('city', 0, 100), person('mira', 0, 100)],
      scenes: [scene('s', 500)],
      mentions: [
        { sceneId: 's', entityId: 'city' },
        { sceneId: 's', entityId: 'mira' },
      ],
    });
    expect(findings.map((f) => [f.entityIds[0], f.severity])).toEqual([
      ['mira', 'warning'],
      ['city', 'notice'],
    ]);
  });

  it('ignores mentions of entries or scenes it does not know', () => {
    expect(
      rules({
        entities: [person('a', 0, 10)],
        scenes: [scene('s', 500)],
        mentions: [
          { sceneId: 's', entityId: 'ghost-entity' },
          { sceneId: 'ghost-scene', entityId: 'a' },
        ],
      }),
    ).toEqual([]);
  });

  it('gives a key that changes when the scenes behind it change, so a dismissal does not hide new problems', () => {
    const base = {
      entities: [person('mira', 0, 1000)],
      scenes: [scene('s1', 1500), scene('s2', 1600)],
    };
    const one = run({ ...base, mentions: [{ sceneId: 's1', entityId: 'mira' }] })[0]!;
    const same = run({ ...base, mentions: [{ sceneId: 's1', entityId: 'mira' }] })[0]!;
    const two = run({
      ...base,
      mentions: [
        { sceneId: 's1', entityId: 'mira' },
        { sceneId: 's2', entityId: 'mira' },
      ],
    })[0]!;
    expect(one.key).toBe(same.key);
    expect(two.key).not.toBe(one.key);
    expect(one.key.startsWith('after_end:mira:')).toBe(true);
  });
});

describe('narrators', () => {
  it('reports a narrator outside their life once, as a narrator, not also as a mention', () => {
    const findings = run({
      entities: [person('mira', 100, 1000)],
      scenes: [
        scene('s1', 1200, { povId: 'mira' }),
        scene('s2', 50, { povId: 'mira' }),
        scene('s3', 500, { povId: 'mira' }),
      ],
      mentions: [
        { sceneId: 's1', entityId: 'mira' },
        { sceneId: 's2', entityId: 'mira' },
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: 'pov_outside_life',
      severity: 'warning',
      sceneIds: ['s1', 's2'],
      days: [100, 1000],
    });
  });

  it('is quiet when the narrator is alive for every scene', () => {
    expect(
      rules({
        entities: [person('mira', 100, 1000)],
        scenes: [scene('s1', 100, { povId: 'mira' }), scene('s2', 1000, { povId: 'mira' })],
      }),
    ).toEqual([]);
  });

  it('notes a narrator in two places on one day, but not the same place or other days', () => {
    const findings = run({
      entities: [person('mira'), thing('docks'), thing('palace')],
      scenes: [
        scene('a', 10, { povId: 'mira', locationId: 'docks' }),
        scene('b', 10, { povId: 'mira', locationId: 'palace' }),
        scene('c', 11, { povId: 'mira', locationId: 'docks' }),
        scene('d', 20, { povId: 'mira', locationId: 'docks' }),
        scene('e', 20, { povId: 'mira', locationId: 'docks' }),
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: 'two_places',
      severity: 'notice',
      entityIds: ['mira', 'docks', 'palace'],
      sceneIds: ['a', 'b'],
      days: [10],
    });
  });

  it('does not mix up two narrators on the same day', () => {
    expect(
      rules({
        entities: [person('a'), person('b'), thing('x'), thing('y')],
        scenes: [
          scene('1', 5, { povId: 'a', locationId: 'x' }),
          scene('2', 5, { povId: 'b', locationId: 'y' }),
        ],
      }),
    ).toEqual([]);
  });
});

describe('families', () => {
  it('flags a parent born after, or on the same day as, their child', () => {
    const findings = run({
      entities: [person('dad', 5000), person('kid', 4000), person('twin', 5000)],
      links: [link('l1', 'parent_of', 'dad', 'kid'), link('l2', 'parent_of', 'dad', 'twin')],
    });
    expect(findings.map((f) => [f.rule, f.linkIds[0], f.entityIds])).toEqual([
      ['parent_after_child', 'l1', ['dad', 'kid']],
      ['parent_after_child', 'l2', ['dad', 'twin']],
    ]);
  });

  it('flags a child born more than a year after the parent ended, but allows a posthumous birth within it', () => {
    const entities = [person('dad', 0, 1000)];
    expect(
      rules({
        entities: [...entities, person('late', 1000 + YEAR + 1)],
        links: [link('l', 'parent_of', 'dad', 'late')],
      }),
    ).toEqual(['child_after_parent_end']);
    expect(
      rules({
        entities: [...entities, person('posthumous', 1000 + YEAR)],
        links: [link('l', 'parent_of', 'dad', 'posthumous')],
      }),
    ).toEqual([]);
  });

  it('is quiet about a normal family, and about missing dates and other links', () => {
    expect(
      rules({
        entities: [person('dad', 0, 3000), person('kid', 1000), person('mystery')],
        links: [
          link('a', 'parent_of', 'dad', 'kid'),
          link('b', 'parent_of', 'dad', 'mystery'),
          link('c', 'sibling_of', 'kid', 'dad'),
          link('d', 'parent_of', 'dad', 'not-an-entity'),
        ],
      }),
    ).toEqual([]);
  });
});

describe('links outside someone’s life', () => {
  it('flags a link that starts before one end began or after it ended', () => {
    const findings = run({
      entities: [person('a', 100, 500), person('b', 0, 9999)],
      links: [
        link('before', 'spouse_of', 'a', 'b', 50),
        link('after', 'spouse_of', 'a', 'b', 600),
        link('ok', 'spouse_of', 'a', 'b', 300),
        link('open', 'spouse_of', 'a', 'b', null),
      ],
    });
    expect(findings.map((f) => [f.rule, f.linkIds[0], f.entityIds[0]])).toEqual([
      ['link_outside_life', 'after', 'a'],
      ['link_outside_life', 'before', 'a'],
    ]);
    expect(findings[0]!.days).toEqual([600, 100, 500]);
  });

  it('reports each end separately when both are wrong', () => {
    const findings = run({
      entities: [person('a', 100), person('b', 200)],
      links: [link('l', 'ally_of', 'a', 'b', 10)],
    });
    expect(findings.map((f) => f.entityIds[0]).sort()).toEqual(['a', 'b']);
  });
});

describe('two owners', () => {
  it('flags overlapping ownership of one item by different owners', () => {
    const findings = run({
      entities: [person('a'), person('b'), thing('sword')],
      links: [
        link('1', 'owns', 'a', 'sword', 100, 500),
        link('2', 'owns', 'b', 'sword', 400, null),
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: 'two_owners',
      severity: 'warning',
      entityIds: ['sword', 'a', 'b'],
      linkIds: ['1', '2'],
      days: [400, 500],
    });
  });

  it('accepts ownership that is handed on, even on the same boundary day being distinct', () => {
    expect(
      rules({
        entities: [person('a'), person('b'), thing('sword')],
        links: [
          link('1', 'owns', 'a', 'sword', null, 500),
          link('2', 'owns', 'b', 'sword', 501, null),
        ],
      }),
    ).toEqual([]);
  });

  it('flags two open-ended owners, and treats the same owner twice as fine', () => {
    expect(
      rules({
        entities: [person('a'), person('b'), thing('sword')],
        links: [link('1', 'owns', 'a', 'sword'), link('2', 'owns', 'b', 'sword')],
      }),
    ).toEqual(['two_owners']);
    expect(
      rules({
        entities: [person('a'), thing('sword')],
        links: [link('1', 'owns', 'a', 'sword'), link('2', 'owns', 'a', 'sword', 5)],
      }),
    ).toEqual([]);
  });

  it('keeps different items apart', () => {
    expect(
      rules({
        entities: [person('a'), person('b'), thing('sword'), thing('shield')],
        links: [link('1', 'owns', 'a', 'sword'), link('2', 'owns', 'b', 'shield')],
      }),
    ).toEqual([]);
  });
});

// A map 1000 by 500 pixels whose width is 400 mi: x is 400 mi across, y is 200 mi down.
const north = (extra: Partial<ContinuityMap> = {}): ContinuityMap => ({
  id: 'north',
  name: 'Map of the North',
  width: 1000,
  height: 500,
  scale: {
    width: 400,
    unit: 'mi',
    modes: [
      { name: 'On foot', perDay: 24 },
      { name: 'Horse', perDay: 40 },
    ],
  },
  ...extra,
});
const pin = (
  entityId: string,
  x: number,
  y = 0.5,
  extra: Partial<ContinuityMapFeature> = {},
): ContinuityMapFeature => ({
  mapId: 'north',
  entityId,
  kind: 'pin',
  points: [[x, y]],
  fromDay: null,
  toDay: null,
  ...extra,
});

describe('travel too fast', () => {
  // Brightwater at x 0.1 and Ironhold at x 0.5 are 160 mi apart: 4 days on a 40 mi/day horse.
  const base = (gap: number, extra: Partial<ContinuityInput> = {}): Partial<ContinuityInput> => ({
    entities: [person('kestrel'), thing('brightwater'), thing('ironhold')],
    scenes: [
      scene('a', 12, { povId: 'kestrel', locationId: 'brightwater' }),
      scene('b', 12 + gap, { povId: 'kestrel', locationId: 'ironhold' }),
    ],
    maps: [north()],
    mapFeatures: [pin('brightwater', 0.1), pin('ironhold', 0.5)],
    ...extra,
  });

  it('flags a trip that the days between the scenes cannot cover, as a notice', () => {
    const [finding, ...rest] = run(base(1));
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      rule: 'too_fast_travel',
      severity: 'notice',
      entityIds: ['kestrel', 'brightwater', 'ironhold'],
      sceneIds: ['a', 'b'],
      days: [12, 13],
      travel: {
        mapId: 'north',
        mapName: 'Map of the North',
        unit: 'mi',
        paceName: 'Horse',
        perDay: 40,
        gapDays: 1,
      },
    });
    expect(finding!.travel!.distance).toBeCloseTo(160);
    expect(finding!.travel!.travelDays).toBeCloseTo(4);
    expect(rules(base(3))).toEqual(['too_fast_travel']);
  });

  it('accepts exactly enough time, and more', () => {
    expect(rules(base(4))).toEqual([]);
    expect(rules(base(5))).toEqual([]);
    expect(rules(base(100))).toEqual([]);
  });

  it('uses the fastest pace, so a slower one is never the reason', () => {
    // Only the foot pace (24 a day, 6.7 days) would flag a 5-day gap; the map has a horse.
    expect(rules(base(5))).toEqual([]);
    const footOnly = north({
      scale: { width: 400, unit: 'mi', modes: [{ name: 'On foot', perDay: 24 }] },
    });
    expect(rules(base(5, { maps: [footOnly] }))).toEqual(['too_fast_travel']);
    // Orders of the paces and nonsense paces do not matter.
    const messy = north({
      scale: {
        width: 400,
        unit: 'mi',
        modes: [
          { name: 'Ship', perDay: 100 },
          { name: 'Broken', perDay: 0 },
          { name: 'On foot', perDay: 24 },
        ],
      },
    });
    expect(rules(base(1, { maps: [messy] }))).toEqual(['too_fast_travel']);
    expect(rules(base(2, { maps: [messy] }))).toEqual([]);
  });

  it('says nothing without a scale, without a pace, or with a useless scale', () => {
    expect(rules(base(1, { maps: [north({ scale: null })] }))).toEqual([]);
    expect(
      rules(base(1, { maps: [north({ scale: { width: 400, unit: 'mi', modes: [] } })] })),
    ).toEqual([]);
    expect(
      rules(
        base(1, {
          maps: [
            north({ scale: { width: 0, unit: 'mi', modes: [{ name: 'Horse', perDay: 40 }] } }),
          ],
        }),
      ),
    ).toEqual([]);
    expect(rules(base(1, { maps: [north({ width: 0 })] }))).toEqual([]);
    expect(rules(base(1, { maps: [], mapFeatures: [] }))).toEqual([]);
  });

  it('needs both places on the same map', () => {
    const other = north({ id: 'south', name: 'Map of the South' });
    expect(
      rules(
        base(1, {
          maps: [north(), other],
          mapFeatures: [pin('brightwater', 0.1), pin('ironhold', 0.5, 0.5, { mapId: 'south' })],
        }),
      ),
    ).toEqual([]);
    // One place with no pin at all.
    expect(rules(base(1, { mapFeatures: [pin('brightwater', 0.1)] }))).toEqual([]);
  });

  it('takes the most generous of several maps, and names it', () => {
    // On the big map the same two places are 8 times as far apart; on the small one, 1 day.
    const small = north({
      id: 'small',
      name: 'Small map',
      scale: { width: 40, unit: 'mi', modes: [{ name: 'Horse', perDay: 40 }] },
    });
    const features = [
      pin('brightwater', 0.1),
      pin('ironhold', 0.5),
      pin('brightwater', 0.1, 0.5, { mapId: 'small' }),
      pin('ironhold', 0.5, 0.5, { mapId: 'small' }),
    ];
    // Gap 1: the small map says 0.4 days, enough, so nothing is flagged.
    expect(rules(base(1, { maps: [north(), small], mapFeatures: features }))).toEqual([]);
    // Without it the big map flags.
    expect(rules(base(1, { maps: [north()], mapFeatures: features }))).toEqual(['too_fast_travel']);
    // Two maps that both fail: the quicker one is the one named.
    const slowSmall = north({
      id: 'slow',
      name: 'Slow map',
      scale: { width: 800, unit: 'mi', modes: [{ name: 'Horse', perDay: 40 }] },
    });
    const both = [
      pin('brightwater', 0.1),
      pin('ironhold', 0.5),
      pin('brightwater', 0.1, 0.5, { mapId: 'slow' }),
      pin('ironhold', 0.5, 0.5, { mapId: 'slow' }),
    ];
    const [f] = run(base(1, { maps: [slowSmall, north()], mapFeatures: both }));
    expect(f!.travel!.mapName).toBe('Map of the North');
  });

  it('uses the nearest pins when a place is drawn more than once on a map', () => {
    const features = [pin('brightwater', 0.1), pin('ironhold', 0.5), pin('ironhold', 0.12)];
    // The second Ironhold pin is 8 mi away: under a day.
    expect(rules(base(1, { mapFeatures: features }))).toEqual([]);
  });

  it('uses pins that hold on the day of each scene', () => {
    const late = pin('ironhold', 0.12, 0.5, { fromDay: 100 });
    expect(
      rules(base(1, { mapFeatures: [pin('brightwater', 0.1), pin('ironhold', 0.5), late] })),
    ).toEqual(['too_fast_travel']);
    const early = pin('ironhold', 0.12, 0.5, { toDay: 20 });
    expect(
      rules(base(1, { mapFeatures: [pin('brightwater', 0.1), pin('ironhold', 0.5), early] })),
    ).toEqual([]);
    // A place not on the map on the day it is needed cannot be judged.
    const gone = [pin('brightwater', 0.1), pin('ironhold', 0.5, 0.5, { toDay: 5 })];
    expect(rules(base(1, { mapFeatures: gone }))).toEqual([]);
  });

  it('measures an area from its middle, and ignores labels and roads', () => {
    const square: [number, number][] = [
      [0.4, 0.4],
      [0.6, 0.4],
      [0.6, 0.6],
      [0.4, 0.6],
    ];
    const region = {
      mapId: 'north',
      entityId: 'ironhold',
      kind: 'region',
      points: square,
      fromDay: null,
      toDay: null,
    };
    expect(rules(base(1, { mapFeatures: [pin('brightwater', 0.1), region] }))).toEqual([
      'too_fast_travel',
    ]);
    expect(
      rules(base(1, { mapFeatures: [pin('brightwater', 0.1), { ...region, kind: 'label' }] })),
    ).toEqual([]);
    expect(
      rules(base(1, { mapFeatures: [pin('brightwater', 0.1), { ...region, kind: 'path' }] })),
    ).toEqual([]);
  });

  it('uses the map’s real shape, not just its width', () => {
    // 0.5 down a 200 mi tall map is 100 mi; with the same x the trip is 2.5 days, not 0.
    const features = [pin('brightwater', 0.1, 0.1), pin('ironhold', 0.1, 0.6)];
    const [f] = run(base(1, { mapFeatures: features }));
    expect(f!.travel!.distance).toBeCloseTo(100);
    expect(f!.travel!.travelDays).toBeCloseTo(2.5);
  });

  it('only compares a narrator’s consecutive appearances, in date order', () => {
    // Scenes given out of order: day 5 Brightwater, day 6 Ironhold (too fast), day 40 Brightwater (fine).
    const findings = run(
      base(1, {
        scenes: [
          scene('late', 40, { povId: 'kestrel', locationId: 'brightwater' }),
          scene('b', 6, { povId: 'kestrel', locationId: 'ironhold' }),
          scene('a', 5, { povId: 'kestrel', locationId: 'brightwater' }),
        ],
      }),
    );
    expect(findings.map((f) => f.days)).toEqual([[5, 6]]);
    // Day 5 to day 7 to day 8, where only the pair that is too close counts; day 5 and day 8
    // are never compared once there is a scene between.
    const chain = run(
      base(1, {
        entities: [person('kestrel'), thing('brightwater'), thing('ironhold'), thing('mill')],
        scenes: [
          scene('a', 5, { povId: 'kestrel', locationId: 'brightwater' }),
          scene('m', 7, { povId: 'kestrel', locationId: 'mill' }),
          scene('b', 8, { povId: 'kestrel', locationId: 'ironhold' }),
        ],
        mapFeatures: [pin('brightwater', 0.1), pin('ironhold', 0.5), pin('mill', 0.3)],
      }),
    );
    // Brightwater to the mill is 80 mi (2 days, 2 days given): fine. Mill to Ironhold is 80 mi in 1 day.
    expect(chain.map((f) => [f.entityIds[1], f.entityIds[2]])).toEqual([['mill', 'ironhold']]);
  });

  it('does not double report a same-day pair, and skips days that are two places', () => {
    const sameDay = run(base(0));
    expect(sameDay.map((f) => f.rule)).toEqual(['two_places']);
    // A day that is itself two places breaks the chain: no pair is made from or to it.
    const messy = run(
      base(1, {
        scenes: [
          scene('a', 12, { povId: 'kestrel', locationId: 'brightwater' }),
          scene('b', 13, { povId: 'kestrel', locationId: 'ironhold' }),
          scene('c', 13, { povId: 'kestrel', locationId: 'brightwater' }),
        ],
      }),
    );
    expect(messy.map((f) => f.rule)).toEqual(['two_places']);
  });

  it('ignores scenes with no date, no place, no narrator, the same place, or a trashed place', () => {
    const only = (scenes: ContinuityScene[], extra: Partial<ContinuityInput> = {}) =>
      rules(base(1, { scenes, ...extra }));
    const at = (
      id: string,
      day: number | null,
      place: string | null,
      pov: string | null = 'kestrel',
    ) => scene(id, day, { povId: pov, locationId: place });
    expect(only([at('a', 12, 'brightwater'), at('b', null, 'ironhold')])).toEqual([]);
    expect(only([at('a', 12, 'brightwater'), at('b', 13, null)])).toEqual([]);
    expect(only([at('a', 12, 'brightwater'), at('b', 13, 'ironhold', null)])).toEqual([]);
    expect(only([at('a', 12, 'brightwater'), at('b', 13, 'brightwater')])).toEqual([]);
    expect(only([at('a', 12, 'brightwater'), at('b', 13, 'nowhere')])).toEqual([]);
    // Two different narrators are not one traveller.
    expect(
      only([at('a', 12, 'brightwater', 'kestrel'), at('b', 13, 'ironhold', 'mira')], {
        entities: [person('kestrel'), person('mira'), thing('brightwater'), thing('ironhold')],
      }),
    ).toEqual([]);
  });

  it('keeps a stable key until the dates, places or the distance change', () => {
    const key = (input: Partial<ContinuityInput>) => run(input)[0]!.key;
    const k = key(base(1));
    expect(key(base(1))).toBe(k);
    // A pin nudged a little does not revive a dismissed finding...
    expect(key(base(1, { mapFeatures: [pin('brightwater', 0.1), pin('ironhold', 0.5003)] }))).toBe(
      k,
    );
    // ...nor does another scene for the same narrator that day and place (the finding is per pair).
    // But a different date, place, map or a real change in distance does.
    expect(key(base(2))).not.toBe(k);
    expect(key(base(1, { mapFeatures: [pin('brightwater', 0.1), pin('ironhold', 0.6)] }))).not.toBe(
      k,
    );
    expect(
      key(
        base(1, {
          maps: [
            north({ scale: { width: 800, unit: 'mi', modes: [{ name: 'Horse', perDay: 40 }] } }),
          ],
        }),
      ),
    ).not.toBe(k);
    expect(k).toMatch(/^too_fast_travel:kestrel:12:13:[0-9a-z]+$/);
  });

  it('writes the finding in words', () => {
    const ctx = {
      entityName: (id: string) =>
        ({ kestrel: 'Kestrel', brightwater: 'Brightwater', ironhold: 'Ironhold' })[id] ?? id,
      formatDay: (d: number) => `day ${d}`,
    };
    expect(describeFinding(run(base(1))[0]!, ctx)).toEqual({
      title: 'Kestrel may not have time to get from Brightwater to Ironhold',
      detail:
        'Kestrel is in Brightwater on day 12 and in Ironhold on day 13, 1 day apart. A straight line of 160 mi takes 4 days even at the fastest pace on Map of the North (Horse, 40 mi a day), and a real route is longer.',
    });
    expect(describeFinding(run(base(3))[0]!, ctx).detail).toContain('3 days apart');
  });
});

describe('parseLifespan', () => {
  it('reads numbers and short text', () => {
    expect(parseLifespan(120)).toBe(120);
    expect(parseLifespan('120 years')).toBe(120);
    expect(parseLifespan('about 300')).toBe(300);
    expect(parseLifespan('~70 years')).toBe(70);
    expect(parseLifespan('1,200 years')).toBe(1200);
    expect(parseLifespan('  80.5 yrs ')).toBe(80.5);
  });
  it('takes the top of a range, and reads decades, centuries and millennia', () => {
    expect(parseLifespan('70-90 years')).toBe(90);
    expect(parseLifespan('2 to 3 centuries')).toBe(300);
    expect(parseLifespan('5 decades')).toBe(50);
    expect(parseLifespan('a millennium or 2 millennia')).toBe(2000);
  });
  it('reads immortal species as never exceeded', () => {
    expect(parseLifespan('Immortal')).toBe(Infinity);
    expect(parseLifespan('ageless, but can be killed')).toBe(Infinity);
  });
  it('gives up on what it cannot read', () => {
    for (const value of [
      '',
      '   ',
      'long',
      'a few hundred years',
      'unknown',
      0,
      -5,
      NaN,
      Infinity,
      null,
      undefined,
      {},
      ['70'],
    ]) {
      expect(parseLifespan(value), String(value)).toBeNull();
    }
  });
});

describe('featureAnchor', () => {
  it('takes a pin’s point and an area’s centroid, and nothing from other kinds', () => {
    expect(featureAnchor('pin', [[0.2, 0.3]])).toEqual([0.2, 0.3]);
    const [x, y] = featureAnchor('region', [
      [0, 0],
      [0.4, 0],
      [0.4, 0.2],
      [0, 0.2],
    ])!;
    expect(x).toBeCloseTo(0.2);
    expect(y).toBeCloseTo(0.1);
    // A wide, thin L-shape: the centroid is not the average of its corners.
    const [lx, ly] = featureAnchor('region', [
      [0, 0],
      [1, 0],
      [1, 0.1],
      [0.1, 0.1],
      [0.1, 1],
      [0, 1],
    ])!;
    expect(lx).toBeCloseTo(0.2868, 3);
    expect(ly).toBeCloseTo(0.2868, 3);
    // Flat shapes fall back to the average of the corners; either winding works.
    expect(
      featureAnchor('region', [
        [0, 0],
        [1, 1],
      ]),
    ).toEqual([0.5, 0.5]);
    const cw = featureAnchor('region', [
      [0, 0],
      [0, 0.2],
      [0.4, 0.2],
      [0.4, 0],
    ])!;
    expect(cw[0]).toBeCloseTo(0.2);
    expect(featureAnchor('label', [[0.1, 0.1]])).toBeNull();
    expect(
      featureAnchor('path', [
        [0.1, 0.1],
        [0.2, 0.2],
      ]),
    ).toBeNull();
    expect(featureAnchor('pin', [])).toBeNull();
  });
});

describe('older than their kind lives', () => {
  // A 360-day year. Aldric is an elf; elves live about 300 years.
  const elf = (extra: Partial<ContinuityInput> = {}): Partial<ContinuityInput> => ({
    entities: [person('aldric', 0, null), thing('elf')],
    links: [link('l', 'of_species', 'aldric', 'elf')],
    lifespans: [{ entityId: 'elf', value: '300 years' }],
    ...extra,
  });
  const seenAt = (day: number) => ({
    scenes: [scene('s9', day, { title: 'Chapter 9' })],
    mentions: [{ sceneId: 's9', entityId: 'aldric' }],
  });

  it('flags a person older than the lifespan by the latest scene that shows them', () => {
    const [f, ...rest] = run(elf(seenAt(412 * YEAR + 10)));
    expect(rest).toEqual([]);
    expect(f).toMatchObject({
      rule: 'outlives_lifespan',
      severity: 'warning',
      entityIds: ['aldric', 'elf'],
      sceneIds: ['s9'],
      linkIds: [],
      days: [0, 412 * YEAR + 10],
      lifespan: { ageYears: 412, lifespanYears: 300, atEnd: false },
    });
  });

  it('is strict: exactly the lifespan is fine, a full year more is not', () => {
    expect(rules(elf(seenAt(300 * YEAR)))).toEqual([]);
    expect(rules(elf(seenAt(301 * YEAR - 1)))).toEqual([]);
    expect(rules(elf(seenAt(301 * YEAR)))).toEqual(['outlives_lifespan']);
    // A lifespan with a fraction counts as it is: 301 whole years is under 301.5.
    expect(
      rules(elf({ ...seenAt(301 * YEAR), lifespans: [{ entityId: 'elf', value: 301.5 }] })),
    ).toEqual([]);
    expect(
      rules(elf({ ...seenAt(301 * YEAR), lifespans: [{ entityId: 'elf', value: 300.5 }] })),
    ).toEqual(['outlives_lifespan']);
  });

  it('counts from their start date, not from zero', () => {
    const born = 1000 * YEAR;
    expect(
      rules(
        elf({ entities: [person('aldric', born), thing('elf')], ...seenAt(born + 250 * YEAR) }),
      ),
    ).toEqual([]);
    expect(
      rules(
        elf({ entities: [person('aldric', born), thing('elf')], ...seenAt(born + 350 * YEAR) }),
      ),
    ).toEqual(['outlives_lifespan']);
  });

  it('uses the latest scene whether they narrate it or are mentioned in it', () => {
    const narrated = elf({
      scenes: [
        scene('early', 10),
        scene('narrated', 400 * YEAR, { povId: 'aldric', title: 'Narrated' }),
        scene('mention', 100 * YEAR),
      ],
      mentions: [
        { sceneId: 'early', entityId: 'aldric' },
        { sceneId: 'mention', entityId: 'aldric' },
      ],
    });
    const [f] = run(narrated);
    expect(f!.sceneIds).toEqual(['narrated']);
    expect(f!.lifespan!.ageYears).toBe(400);
    // Scenes without a date are not "latest" anything.
    expect(
      rules(elf({ scenes: [scene('x', null)], mentions: [{ sceneId: 'x', entityId: 'aldric' }] })),
    ).toEqual([]);
  });

  it('reads a dead person’s age at their end date, whatever the scenes say', () => {
    const dead = (endYears: number) =>
      elf({ entities: [person('aldric', 0, endYears * YEAR), thing('elf')] });
    const [f] = run(dead(350));
    expect(f).toMatchObject({
      sceneIds: [],
      days: [0, 350 * YEAR],
      lifespan: { ageYears: 350, lifespanYears: 300, atEnd: true },
    });
    expect(rules(dead(300))).toEqual([]);
    // Scenes long after the death are the other rules' business, not this one's.
    expect(rules({ ...dead(200), ...seenAt(900 * YEAR) })).toEqual(['after_end']);
  });

  it('says nothing without enough to go on', () => {
    const late = seenAt(900 * YEAR);
    // No start date.
    expect(rules(elf({ entities: [person('aldric'), thing('elf')], ...late }))).toEqual([]);
    // Never shown in a dated scene and no end date.
    expect(rules(elf({}))).toEqual([]);
    // Not tied to a species.
    expect(rules(elf({ links: [], ...late }))).toEqual([]);
    // Other kinds of link are not a species.
    expect(rules(elf({ links: [link('l', 'member_of', 'aldric', 'elf')], ...late }))).toEqual([]);
    // Species without a lifespan, or with one that cannot be read.
    expect(rules(elf({ lifespans: [], ...late }))).toEqual([]);
    expect(rules(elf({ lifespans: [{ entityId: 'elf', value: '' }], ...late }))).toEqual([]);
    expect(rules(elf({ lifespans: [{ entityId: 'elf', value: 'a long time' }], ...late }))).toEqual(
      [],
    );
    expect(rules(elf({ lifespans: [{ entityId: 'elf', value: 'immortal' }], ...late }))).toEqual(
      [],
    );
    // A species that has been deleted.
    expect(rules(elf({ entities: [person('aldric', 0)], ...late }))).toEqual([]);
    // A broken calendar.
    expect(rules(elf({ daysPerYear: 0, ...late }))).toEqual([]);
  });

  it('is only for people', () => {
    expect(
      rules(elf({ entities: [thing('aldric', 0), thing('elf')], ...seenAt(900 * YEAR) })),
    ).toEqual([]);
  });

  it('holds someone of two species to the longer lifespan, and needs both to state one', () => {
    const half = (extra: Partial<ContinuityInput>) =>
      elf({
        entities: [person('aldric', 0), thing('elf'), thing('human')],
        links: [
          link('l1', 'of_species', 'aldric', 'elf'),
          link('l2', 'of_species', 'aldric', 'human'),
        ],
        lifespans: [
          { entityId: 'elf', value: 300 },
          { entityId: 'human', value: 70 },
        ],
        ...seenAt(200 * YEAR),
        ...extra,
      });
    expect(rules(half({}))).toEqual([]);
    expect(rules(half(seenAt(350 * YEAR)))).toEqual(['outlives_lifespan']);
    expect(run(half(seenAt(350 * YEAR)))[0]!.entityIds).toEqual(['aldric', 'elf']);
    expect(
      rules(half({ ...seenAt(350 * YEAR), lifespans: [{ entityId: 'human', value: 70 }] })),
    ).toEqual([]);
  });

  it('keeps a stable key until the facts behind it change', () => {
    const key = (days: number, lifespan: unknown = '300 years') =>
      run(elf({ ...seenAt(days), lifespans: [{ entityId: 'elf', value: lifespan }] }))[0]!.key;
    const k = key(412 * YEAR);
    expect(key(412 * YEAR)).toBe(k);
    // The text of the lifespan is not the fact, its value is.
    expect(key(412 * YEAR, 300)).toBe(k);
    expect(key(500 * YEAR)).not.toBe(k);
    expect(key(412 * YEAR, '200 years')).not.toBe(k);
    expect(k).toMatch(/^outlives_lifespan:aldric:elf:[0-9a-z]+$/);
  });

  it('writes the finding in words, for a scene and for an end date', () => {
    const names: Record<string, string> = { aldric: 'Aldric', elf: 'Elf' };
    const ctx = {
      entityName: (id: string) => names[id] ?? id,
      formatDay: (d: number) => `day ${d}`,
      sceneTitle: (id: string) => (id === 's9' ? 'Chapter 9' : id),
    };
    expect(describeFinding(run(elf(seenAt(412 * YEAR)))[0]!, ctx)).toEqual({
      title: 'Aldric is older than their species lives',
      detail: `Aldric is 412 years old by “Chapter 9”, set day ${412 * YEAR}, the last day the story shows them, but their species, Elf, lives about 300 years.`,
    });
    const dead = run(elf({ entities: [person('aldric', 0, 301 * YEAR), thing('elf')] }))[0]!;
    expect(describeFinding(dead, ctx).detail).toBe(
      `Aldric was 301 years old at their end date, day ${301 * YEAR}, but their species, Elf, lives about 300 years.`,
    );
  });

  it('is dismissable-shaped: keys pass the key rules and sort after the older rules', () => {
    const findings = run({
      ...elf(seenAt(412 * YEAR)),
      entities: [person('aldric', 0, null), thing('elf'), person('mira', 0, 10)],
      scenes: [scene('s9', 412 * YEAR), scene('late', 500)],
      mentions: [
        { sceneId: 's9', entityId: 'aldric' },
        { sceneId: 'late', entityId: 'mira' },
      ],
    });
    expect(findings.map((f) => f.rule)).toEqual(['after_end', 'outlives_lifespan']);
    for (const f of findings) expect(f.key).toMatch(/^[a-z_]+:[A-Za-z0-9:_-]+$/);
  });
});

describe('ordering, determinism and wording', () => {
  const messy = (): Partial<ContinuityInput> => ({
    entities: [person('mira', 0, 100), thing('city', 0, 100), person('dad', 50), person('kid', 10)],
    scenes: [scene('s', 500)],
    mentions: [
      { sceneId: 's', entityId: 'city' },
      { sceneId: 's', entityId: 'mira' },
    ],
    links: [link('p', 'parent_of', 'dad', 'kid')],
  });

  it('lists warnings before notices, rules in a fixed order, and always the same way', () => {
    const findings = run(messy());
    expect(findings.map((f) => f.severity)).toEqual(['warning', 'warning', 'notice']);
    expect(findings.map((f) => f.rule)).toEqual(['after_end', 'parent_after_child', 'after_end']);
    expect(JSON.stringify(run(messy()))).toBe(JSON.stringify(findings));
    expect(new Set(findings.map((f) => f.key)).size).toBe(findings.length);
  });

  it('describes each rule in words using the names and dates it is given', () => {
    const names: Record<string, string> = {
      mira: 'Mira',
      dad: 'Dad',
      kid: 'Kid',
      a: 'Ann',
      b: 'Bo',
      sword: 'The Sword',
      docks: 'Docks',
    };
    const ctx = {
      entityName: (id: string) => names[id] ?? id,
      formatDay: (d: number) => `day ${d}`,
    };
    const text = (input: Partial<ContinuityInput>) =>
      run(input).map((f) => describeFinding(f, ctx));

    expect(text(messy())[0]).toEqual({
      title: 'Mira appears after their end',
      detail: 'Their end date is day 100, but 1 scene set later mentions them.',
    });
    expect(text(messy())[1]).toEqual({
      title: 'Dad is a parent of Kid, but was born after them',
      detail: 'Dad starts day 50; Kid starts day 10.',
    });
    expect(
      text({
        entities: [person('a'), person('b'), thing('sword')],
        links: [
          link('1', 'owns', 'a', 'sword', 100, 500),
          link('2', 'owns', 'b', 'sword', 400, 900),
        ],
      })[0],
    ).toEqual({
      title: 'The Sword has two owners at once',
      detail: 'Ann and Bo both own it between day 400 and day 500.',
    });
    expect(
      text({
        entities: [person('mira'), thing('docks'), thing('palace')],
        scenes: [
          scene('a', 10, { povId: 'mira', locationId: 'docks' }),
          scene('b', 10, { povId: 'mira', locationId: 'palace' }),
        ],
      })[0]!.title,
    ).toBe('Mira is in two places on day 10');
    const labelled = run({
      entities: [person('a', 100, 500), person('b')],
      links: [link('l', 'spouse_of', 'a', 'b', 600)],
    })[0]!;
    expect(describeFinding(labelled, ctx, new Map([['l', 'spouse of']]))).toEqual({
      title: 'A link starts outside the life of Ann',
      detail: 'Ann spouse of Bo is dated from day 600, but Ann runs day 100 to day 500.',
    });
  });

  it('copes with empty input', () => {
    expect(run({})).toEqual([]);
  });

  it('hashes the same text the same way, and different text differently', () => {
    expect(shortHash('a,b')).toBe(shortHash('a,b'));
    expect(shortHash('a,b')).not.toBe(shortHash('a,c'));
    expect(shortHash('')).toMatch(/^[0-9a-z]+$/);
  });

  it('copes with a thousand scenes and mentions quickly', () => {
    const entities = Array.from({ length: 300 }, (_, i) => person(`e${i}`, 0, 1000));
    const scenes = Array.from({ length: 1000 }, (_, i) => scene(`s${i}`, i * 3));
    const mentions = scenes.flatMap((s, i) => [
      { sceneId: s.id, entityId: `e${i % 300}` },
      { sceneId: s.id, entityId: `e${(i * 7) % 300}` },
    ]);
    const started = Date.now();
    const findings = run({ entities, scenes, mentions });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(findings.length).toBeGreaterThan(0);
  });
});
