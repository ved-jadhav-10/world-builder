/*
 * How the heavy pure computations behave at the size of the scale-test world (Milestone 92):
 * ten thousand names, scenes of about a thousand words, thousands of links. A plain timer, not a
 * test, so the normal test run stays quick:
 *
 *   pnpm --filter @atlas/api exec tsx src/db/scale-timing.ts
 *
 * The data is generated here, seeded, so the numbers compare from one run to the next.
 */
import {
  analyzeWords,
  buildMentionMatcher,
  checkContinuity,
  clusterPins,
  countMentions,
  layoutGraph,
  seeded,
  type ContinuityInput,
} from '@atlas/shared';

const rand = seeded(92);
const pick = <T>(list: readonly T[]) => list[rand(list.length)]!;
const WORDS =
  'the of and to in was a that it for with harbour tower ridge river valley forest marsh road gate wall bridge market temple cellar stair lantern ledger oath debt storm tide salt iron silver amber ash stone glass thread bone smoke rain frost ember dust mist shadow whisper walked turned looked carried waited opened closed counted just really suddenly slowly quietly'.split(
    ' ',
  );
const SYLLABLES =
  'al ar bel bran cal cor dar del dor el fen gal har ia il jor kal la lin mar mel'.split(' ');
const word = () => pick(SYLLABLES) + pick(SYLLABLES) + pick(SYLLABLES);

function time<T>(label: string, run: () => T, times = 3): T {
  let result!: T;
  const taken: number[] = [];
  for (let i = 0; i < times; i++) {
    const start = performance.now();
    result = run();
    taken.push(performance.now() - start);
  }
  console.info(
    `${label.padEnd(54)} ${Math.min(...taken)
      .toFixed(0)
      .padStart(7)} ms (best of ${times})`,
  );
  return result;
}

// Ten thousand unique names, many sharing first words ("The …", "Port …"), as a real world has.
const sources = Array.from({ length: 10_000 }, (_, i) => {
  const first = i % 5 === 0 ? 'The' : i % 7 === 0 ? 'Port' : word();
  return {
    id: `e${i}`,
    name: `${first} ${word()} ${i}`,
    aliases: i % 4 === 0 ? [`${word()}${i}`] : [],
  };
});
const scene = () =>
  Array.from({ length: 1000 }, (_, i) =>
    i % 90 === 0 ? pick(sources).name : i % 37 === 0 ? `${pick(WORDS)}.` : pick(WORDS),
  ).join(' ');
const scenes = Array.from({ length: 200 }, scene);

const matcher = time('mention matcher: build over 10,000 names', () =>
  buildMentionMatcher(sources),
);
time('mention matcher: read 200 scenes of 1,000 words', () => countMentions(matcher, scenes));

// The matcher this replaced, one pattern of every name, tried on a few scenes for comparison.
function legacyMatcher() {
  const owners = new Map<string, string>();
  for (const source of sources) {
    for (const raw of [source.name, ...source.aliases]) owners.set(raw.toLowerCase(), source.id);
  }
  const terms = [...owners.keys()].sort((a, b) => b.length - a.length);
  const pattern = terms
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'))
    .join('|');
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`, 'giu');
}
const legacy = time('legacy matcher: build the pattern', legacyMatcher, 1);
time(
  'legacy matcher: read 3 scenes of 1,000 words',
  () => scenes.slice(0, 3).map((s) => [...s.matchAll(legacy)].length),
  1,
);

const text = scenes.join('\n\n');
time('word check: 200,000 words', () =>
  analyzeWords(text, { ignore: new Set(['harbour']), watch: ['ledger'] }),
);

// Pins as a map draws them: 5,000 on one map, in towns, at three zoom levels.
const pins = Array.from({ length: 5000 }, (_, i) => {
  const town = rand(60);
  const cx = ((town * 37) % 100) / 100;
  const cy = ((town * 61) % 100) / 100;
  const jitter = () => (rand(1000) - 500) / 50_000;
  return {
    id: `p${i}`,
    point: [Math.min(1, Math.max(0, cx + jitter())), Math.min(1, Math.max(0, cy + jitter()))] as [
      number,
      number,
    ],
  };
});
for (const zoom of [1, 3, 5]) {
  const size = 256 * 2 ** zoom;
  time(`pin clusters: 5,000 pins at zoom ${zoom}`, () =>
    clusterPins(pins, { width: size, height: size }, 34),
  );
}

const nodes = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}` }));
const edges = Array.from({ length: 900 }, () => ({
  sourceId: `n${rand(300)}`,
  targetId: `n${rand(300)}`,
}));
time('graph layout: 300 nodes, 900 links', () => layoutGraph(nodes, edges));

const input: ContinuityInput = {
  entities: Array.from({ length: 10_000 }, (_, i) => ({
    id: `e${i}`,
    name: `Entry ${i}`,
    kind: i % 3 === 0 ? ('person' as const) : ('other' as const),
    startDay: i % 5 === 0 ? rand(100_000) : null,
    endDay: i % 11 === 0 ? 100_000 + rand(50_000) : null,
  })),
  scenes: Array.from({ length: 2000 }, (_, i) => ({
    id: `s${i}`,
    title: `Scene ${i}`,
    povId: `e${rand(10_000)}`,
    locationId: `e${rand(10_000)}`,
    day: rand(150_000),
  })),
  mentions: Array.from({ length: 14_000 }, () => ({
    sceneId: `s${rand(2000)}`,
    entityId: `e${rand(10_000)}`,
  })),
  links: Array.from({ length: 20_000 }, (_, i) => ({
    id: `l${i}`,
    sourceId: `e${rand(10_000)}`,
    targetId: `e${rand(10_000)}`,
    type: pick(['parent_of', 'spouse_of', 'member_of', 'located_in', 'owns']),
    label: 'linked',
    fromDay: i % 9 === 0 ? rand(100_000) : null,
    toDay: null,
  })),
  daysPerYear: 360,
  maps: [],
  mapFeatures: [],
  lifespans: [],
};
time('continuity: 10,000 entries, 2,000 scenes, 20,000 links', () => checkContinuity(input));
