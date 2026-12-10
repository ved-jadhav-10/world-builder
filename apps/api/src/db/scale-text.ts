/*
 * Made-up text for the scale-test world (scale-world.ts): names, sentences and articles of
 * believable length, all drawn from a seeded generator so the same seed writes the same world.
 */
import type { seeded, RichTextDoc } from '@atlas/shared';

export type Rand = ReturnType<typeof seeded>;

const WORDS = `
the of and to in was a that it for with as his her they had on at by from but not were this
which an have be one all their there when we out up so who been then she what into more could
no only over after before through about under between against during without within along
across behind beyond toward among upon until while because though although whether since
harbour tower ridge river valley forest marsh road gate wall bridge market temple cellar stair
lantern ledger oath debt storm tide salt iron silver amber ash stone glass thread bone smoke
rain frost ember dust mist shadow whisper rumour letter map chart compass blade shield banner
crown seal key lock door window fire candle bell song drum horn sail mast rope anchor net
captain pilot guard scribe merchant priest smuggler farmer widow stranger child elder envoy
quiet old broken hidden bright narrow heavy slow sharp pale deep wild distant ancient careful
sudden bitter gentle hollow cold warm dark grey green red black white golden crooked patient
walked turned looked carried waited opened closed counted broke kept lost found told asked
climbed crossed followed remembered refused answered gathered hid wore sold bought paid owed
morning evening night winter summer autumn spring dawn dusk midnight season year week hour
north south east west inner outer upper lower first last another every nothing something
people family house street square quarter district island coast shore cliff cave mine well
grain wool timber copper tin salt wine ale bread fish eel pie cheese honey oil wax pitch
law custom feast fast vigil trial pact truce war peace siege raid march retreat council
`
  .split(/\s+/)
  .filter(Boolean);

const SYLLABLES = `
al ar bel bran cal cor dar del dor el em fen gal gar hal har ia il ir jor kal kar la lin lor
mar mel mir nal nor ol or pel quin ran rel sal sar sel tal tar tor ul ur val ven vor wen wyn
xal yar zar zen ath eth oth an en on in un ae ei ou ai ra re ri ro ru ta te ti to tu na ne ni
no nu sha thi kha dra gri sku ven shi
`
  .split(/\s+/)
  .filter(Boolean);

const PLACE_ENDS = [
  'ford',
  'haven',
  'mere',
  'stead',
  'wick',
  'moor',
  'reach',
  'fall',
  'gate',
  'holm',
];
const PLACE_KINDS = [
  'Port',
  'Fort',
  'Mount',
  'Lake',
  'Isle of',
  'Cape',
  'Vale of',
  'Old',
  'New',
  'High',
];
const FACTION_ADJ = [
  'Silver',
  'Grey',
  'Crimson',
  'Hollow',
  'Iron',
  'Tidal',
  'Free',
  'Ninth',
  'Last',
  'Gilded',
];
const FACTION_NOUN = [
  'Guild',
  'Company',
  'Court',
  'Order',
  'Circle',
  'League',
  'Brotherhood',
  'Hand',
  'Watch',
  'Pact',
];
const ITEM_ADJ = [
  'Drowned',
  'Broken',
  'Shrouded',
  'Salt-cured',
  'Gilded',
  'Weeping',
  'Hollow',
  'Patient',
  'Quiet',
  'Ember',
];
const ITEM_NOUN = [
  'Compass',
  'Blade',
  'Lantern',
  'Crown',
  'Ledger',
  'Key',
  'Mirror',
  'Horn',
  'Chart',
  'Seal',
];
const TITLES = [
  'Dawn',
  'Embers',
  'Salt',
  'Glass',
  'Thread',
  'Tide',
  'Ash',
  'Frost',
  'Oath',
  'Lantern',
  'Wake',
  'Hollow',
];

export const makeText = (rand: Rand) => {
  const pick = <T>(list: readonly T[]): T => list[rand(list.length)]!;
  const chance = (p: number) => rand(1000) < p * 1000;
  const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  const between = (low: number, high: number) => low + rand(high - low + 1);

  const syllableWord = () =>
    cap(Array.from({ length: between(2, 3) }, () => pick(SYLLABLES)).join(''));

  /** Names are unique across the world, so a mention always means one entry. */
  const taken = new Set<string>();
  const unique = (make: () => string) => {
    for (let attempt = 0; attempt < 12; attempt++) {
      const name = make();
      if (!taken.has(name.toLowerCase())) {
        taken.add(name.toLowerCase());
        return name;
      }
    }
    for (let n = 2; ; n++) {
      const name = `${make()} ${n}`;
      if (!taken.has(name.toLowerCase())) {
        taken.add(name.toLowerCase());
        return name;
      }
    }
  };

  const nameFor = (typeKey: string): string =>
    unique(() => {
      switch (typeKey) {
        case 'location':
          return chance(0.5)
            ? `${syllableWord()}${pick(PLACE_ENDS)}`
            : `${pick(PLACE_KINDS)} ${syllableWord()}`;
        case 'faction':
          return `The ${pick(FACTION_ADJ)} ${pick(FACTION_NOUN)} of ${syllableWord()}`;
        case 'item':
          return `${pick(ITEM_ADJ)} ${pick(ITEM_NOUN)} of ${syllableWord()}`;
        case 'event':
          return `The ${cap(pick(WORDS))} ${pick(['Riots', 'Accord', 'Siege', 'Fire', 'Winter', 'Crossing'])} of ${syllableWord()}`;
        case 'culture':
        case 'species':
        case 'religion':
        case 'language':
          return `${syllableWord()}${pick(['ish', 'ine', 'ari', 'ese', 'ite'])}`;
        default:
          return `${syllableWord()} ${syllableWord()}`;
      }
    });

  /** A nickname for an alias: unique like names. */
  const alias = () =>
    unique(() => `${pick(['Old', 'Red', 'Quiet', 'Lame', 'Young', 'Black'])} ${syllableWord()}`);

  const sentence = (names: readonly string[] = []) => {
    const words = Array.from({ length: between(8, 18) }, () => pick(WORDS));
    if (names.length > 0 && chance(0.35)) words.splice(rand(words.length), 0, pick(names));
    return cap(words.join(' ')) + (chance(0.1) ? '!' : '.');
  };

  const paragraph = (sentences: number, names: readonly string[] = []) =>
    Array.from({ length: sentences }, () => sentence(names)).join(' ');

  const title = () => `${pick(TITLES)} and ${pick(TITLES)}`;

  const textNode = (text: string) => ({ type: 'text', text });
  const block = (text: string) => ({ type: 'paragraph', content: [textNode(text)] });

  /** An article of about `words` words (a sentence is about 13), with names woven in. */
  const article = (
    words: number,
    names: readonly string[],
    options: { secret?: boolean; headings?: boolean } = {},
  ): RichTextDoc => {
    const content: unknown[] = [];
    let remaining = words;
    while (remaining > 0) {
      const sentences = between(2, 5);
      if (options.headings && content.length > 0 && chance(0.15)) {
        content.push({
          type: 'heading',
          attrs: { level: 2 },
          content: [textNode(cap(`${pick(WORDS)} ${pick(WORDS)}`))],
        });
      }
      content.push(block(paragraph(sentences, names)));
      remaining -= sentences * 13;
    }
    if (options.secret) {
      content.splice(rand(content.length + 1), 0, {
        type: 'secretBlock',
        content: [block(paragraph(2, names))],
      });
    }
    return { type: 'doc', content };
  };

  /** A body length drawn like a real world's: many stubs, some articles, a few long pieces. */
  const articleLength = () => {
    const roll = rand(100);
    if (roll < 25) return 0;
    if (roll < 65) return between(40, 140);
    if (roll < 92) return between(180, 420);
    return between(600, 1200);
  };

  return {
    pick,
    chance,
    between,
    cap,
    nameFor,
    alias,
    sentence,
    paragraph,
    title,
    block,
    article,
    articleLength,
    word: () => pick(WORDS),
  };
};

export type TextMaker = ReturnType<typeof makeText>;
