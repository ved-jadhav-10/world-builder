import type { TableRowInput } from './schemas/tables';

/**
 * Ready-made tables a GM can add with one click. Each example is one main table plus the small
 * tables it chains to or learns names from. They only use the plain table syntax, so the GM can
 * read, change or delete them like any table of their own.
 */

export interface ExampleTable {
  name: string;
  description: string;
  rows: TableRowInput[];
}

export interface TableExample {
  key: string;
  title: string;
  /** Plain words about what it makes and what it needs from the world. */
  summary: string;
  /** The first table is the one to roll; the others are the ones it uses. */
  tables: ExampleTable[];
}

const rows = (...texts: (string | [number, string])[]): TableRowInput[] =>
  texts.map((text) =>
    typeof text === 'string' ? { weight: 1, text } : { weight: text[0], text: text[1] },
  );

const names = (...list: string[]): TableRowInput[] => list.map((text) => ({ weight: 1, text }));

export const TABLE_EXAMPLES: readonly TableExample[] = [
  {
    key: 'encounter-by-terrain',
    title: 'Encounter by terrain',
    summary:
      'Asks for the terrain, counts the creatures with dice and picks Creature entries tagged with that terrain (tag your creatures forest, swamp, hills and so on).',
    tables: [
      {
        name: 'Encounter by terrain',
        description:
          'Asks for a terrain, then picks Creature entries tagged with it. Tag your creatures with the terrain they live in.',
        rows: rows(
          [
            3,
            '{{ask: Terrain | forest, swamp, hills, desert, mountains, coast}}[[1d4]] {{entry: Creature #$Terrain}} on the move',
          ],
          [2, 'A lone {{entry: Creature #$Terrain}}, hunting.'],
          [2, 'A pack of [[2d4]] {{entry: Creature #$Terrain}} circling the camp.'],
          [1, 'Fresh tracks of [[1d6]] {{entry: Creature #$Terrain}}, a few hours old.'],
          [1, 'A quiet stretch of {{$Terrain}}. Nothing comes.'],
        ),
      },
    ],
  },
  {
    key: 'tavern',
    title: 'Tavern with a made-up name',
    summary:
      'A tavern named after a new name in the style of the innkeeper names, with a keeper and something it is known for.',
    tables: [
      {
        name: 'Tavern',
        description: 'A tavern with a name made up from the names in Innkeeper names.',
        rows: rows(
          "{{name: Innkeeper names}}'s {{Tavern place}}, kept by {{name: Innkeeper names}}. Known for {{Tavern speciality}}.",
          'The {{Tavern sign}}, a loud house run by {{name: Innkeeper names}}. Known for {{Tavern speciality}}.',
          "{{name: Innkeeper names}}'s {{Tavern place}}: quiet, with {{Tavern speciality}} and a regular who never speaks.",
        ),
      },
      {
        name: 'Tavern place',
        description: 'Part of the Tavern example.',
        rows: names('Rest', 'Arms', 'Hearth', 'Cup', 'Lantern', 'Table'),
      },
      {
        name: 'Tavern sign',
        description: 'Part of the Tavern example.',
        rows: names(
          'Gilded Goose',
          'Drowned Rat',
          'Green Lantern',
          'Broken Wheel',
          'Sleeping Dragon',
          'Salted Anchor',
        ),
      },
      {
        name: 'Tavern speciality',
        description: 'Part of the Tavern example.',
        rows: names(
          'its pepper stew',
          'a very sour cider',
          'a roaring fire in every season',
          'songs on market days',
          'a cat that takes bets',
          'rooms with no questions asked',
        ),
      },
      {
        name: 'Innkeeper names',
        description: 'The names the Tavern example learns from. Replace them with your own.',
        rows: names(
          'Marta',
          'Bertram',
          'Elsbeth',
          'Corwin',
          'Hilda',
          'Osric',
          'Tamsin',
          'Garrick',
          'Winifred',
          'Alaric',
          'Brenna',
          'Dunstan',
        ),
      },
    ],
  },
  {
    key: 'npc-by-culture',
    title: 'NPC by culture',
    summary:
      'Asks which culture, then makes a new name in the style of that culture’s names, with a job and a quirk. Add your own cultures by adding a table called “<Culture> names” and a choice in the question.',
    tables: [
      {
        name: 'NPC by culture',
        description:
          'Asks for a culture (Elvish, Dwarven, Human or Halfling), then makes a name from the table “<Culture> names”.',
        rows: rows(
          '{{ask: Culture | Elvish, Dwarven, Human, Halfling}}{{name: $Culture names}} ({{$Culture}}), {{NPC job}}. {{NPC quirk}}.',
          '{{name: $Culture names}} ({{$Culture}}), {{NPC job}}. First impression: {{NPC quirk}}.',
        ),
      },
      {
        name: 'NPC job',
        description: 'Part of the NPC example.',
        rows: names(
          'a ferry keeper',
          'a guard captain, tired',
          'an herbalist',
          'a travelling tinker',
          'a scribe for hire',
          'a retired soldier',
        ),
      },
      {
        name: 'NPC quirk',
        description: 'Part of the NPC example.',
        rows: names(
          'Hums while thinking',
          'Never forgets a face',
          'Distrusts anyone in a hurry',
          'Collects small keys',
          'Tells every story twice',
          'Always has a second plan',
        ),
      },
      {
        name: 'Elvish names',
        description: 'The names the NPC example learns from. Replace them with your own.',
        rows: names(
          'Aelindra',
          'Faelar',
          'Silvanis',
          'Thalion',
          'Elowen',
          'Caelith',
          'Naerune',
          'Ilyana',
          'Vaelis',
          'Myrelle',
        ),
      },
      {
        name: 'Dwarven names',
        description: 'The names the NPC example learns from. Replace them with your own.',
        rows: names(
          'Thorgrim',
          'Dagna',
          'Brokk',
          'Hilde',
          'Durin',
          'Gunnvar',
          'Brunhild',
          'Kazrik',
          'Torvald',
          'Helga',
        ),
      },
      {
        name: 'Human names',
        description: 'The names the NPC example learns from. Replace them with your own.',
        rows: names(
          'Mirelda',
          'Tobias',
          'Cassian',
          'Rowan',
          'Isolde',
          'Edmund',
          'Petra',
          'Lucan',
          'Ysolde',
          'Marcus',
        ),
      },
      {
        name: 'Halfling names',
        description: 'The names the NPC example learns from. Replace them with your own.',
        rows: names(
          'Pip',
          'Rosamund',
          'Bartlebee',
          'Tansy',
          'Cosmo',
          'Marigold',
          'Fenwick',
          'Dilly',
          'Perrin',
          'Hazel',
        ),
      },
    ],
  },
];

export const findTableExample = (key: string): TableExample | undefined =>
  TABLE_EXAMPLES.find((example) => example.key === key);
