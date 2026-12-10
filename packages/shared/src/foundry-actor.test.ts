/* eslint-disable @typescript-eslint/no-explicit-any -- actor data is read back as plain JSON */
import { describe, expect, it } from 'vitest';
import {
  crNumber,
  parseConditions,
  parseCreatureType,
  parseDamageParts,
  parseDamageTraits,
  parseLanguages,
  parseSenses,
  parseSpeed,
  statBlockToNpc,
  unmappedHtml,
} from './foundry-actor';
import { SRD_MONSTERS, findSrdMonster } from './srd-monsters';
import {
  ABILITY_KEYS,
  abilityModifier,
  blankStatBlock,
  proficiencyForCr,
  saveBonus,
  skillBonus,
  SKILL_ABILITIES,
  statBlockSchema,
  type SkillKey,
  type StatBlock,
} from './stat-block';

const id = (key: string) => `id:${key}`;
const build = (block: StatBlock) => statBlockToNpc(block, { id });
const srd = (key: string) => build(findSrdMonster(key)!.statBlock);
const withFeatures = (extra: Partial<StatBlock>): StatBlock =>
  statBlockSchema.parse({ ...blankStatBlock(), ...extra });
const activitiesOf = (item: { system: Record<string, unknown> }) =>
  Object.values(item.system.activities as Record<string, any>);

const SKILL_5E: Record<string, SkillKey> = {
  acr: 'acrobatics',
  ani: 'animal_handling',
  arc: 'arcana',
  ath: 'athletics',
  dec: 'deception',
  his: 'history',
  ins: 'insight',
  itm: 'intimidation',
  inv: 'investigation',
  med: 'medicine',
  nat: 'nature',
  prc: 'perception',
  prf: 'performance',
  per: 'persuasion',
  rel: 'religion',
  slt: 'sleight_of_hand',
  ste: 'stealth',
  sur: 'survival',
};

describe('statBlockToNpc: numbers', () => {
  it('maps a goblin warrior', () => {
    const npc = srd('goblin_warrior');
    const s = npc.system as any;
    expect(s.abilities.dex).toMatchObject({ value: 15, proficient: 0 });
    expect(s.attributes.ac).toMatchObject({ calc: 'natural', flat: 15 });
    expect(s.attributes.hp).toMatchObject({ value: 10, max: 10, formula: '3d6' });
    expect(s.attributes.movement).toMatchObject({ walk: '30', units: 'ft' });
    expect(s.attributes.senses).toMatchObject({ ranges: { darkvision: 60 }, units: 'ft' });
    expect(s.traits.size).toBe('sm');
    expect(s.traits.languages.value).toEqual(['common', 'goblin']);
    expect(s.details).toMatchObject({
      alignment: 'Chaotic Neutral',
      cr: 0.25,
      type: { value: 'fey', subtype: 'Goblinoid', swarm: '', custom: '' },
    });
    // Stealth with expertise: value 2, so the system adds twice the proficiency bonus.
    expect(s.skills.ste).toMatchObject({ value: 2, ability: 'dex' });
    expect(s.skills.ste.bonuses.check).toBe('');
    expect(s.source).toEqual({ custom: 'SRD 5.2.1' });
    expect(npc.tokenSize).toBe(1);
  });

  it('turns every SRD monster into numbers the system will work out the same', () => {
    for (const monster of SRD_MONSTERS) {
      const block = monster.statBlock;
      const s = build(block).system as any;
      const pb = proficiencyForCr(block.cr);
      for (const key of ABILITY_KEYS) {
        const a = s.abilities[key];
        expect(a.value).toBe(block.abilities[key]);
        const made = abilityModifier(a.value) + a.proficient * pb + Number(a.bonuses.save || 0);
        expect(made, `${monster.key} ${key} save`).toBe(saveBonus(block, key));
      }
      for (const [short, skill] of Object.entries(SKILL_5E)) {
        const entry = s.skills[short];
        if (!entry) {
          expect(
            block.skills.some((x) => x.skill === skill),
            `${monster.key} ${skill} listed`,
          ).toBe(false);
          continue;
        }
        const made =
          abilityModifier(block.abilities[SKILL_ABILITIES[skill]]) +
          entry.value * pb +
          Number(entry.bonuses.check || 0);
        expect(made, `${monster.key} ${skill}`).toBe(skillBonus(block, skill));
      }
      expect(s.attributes.ac.flat).toBe(block.ac);
      expect(s.attributes.hp.max).toBe(block.hp);
      expect(s.attributes.hp.formula).toBe(block.hpFormula);
      expect(s.details.cr).toBe(crNumber(block.cr));
    }
  });

  it('keeps a proficiency bonus or save that differs from the table, by adjusting the bonus', () => {
    const block = withFeatures({
      cr: '1',
      proficiencyBonus: 4,
      abilities: { str: 10, dex: 14, con: 10, int: 10, wis: 10, cha: 10 },
      saves: [
        { ability: 'dex', bonus: null },
        { ability: 'str', bonus: 9 },
      ],
      skills: [{ skill: 'stealth', expertise: false, bonus: 11 }],
      initiative: 5,
    });
    const npc = build(block);
    const s = npc.system as any;
    // The system works out +2 for a CR 1 creature; the stat block says +4, so +2 is added.
    expect(s.abilities.dex).toMatchObject({ proficient: 1, bonuses: { save: '2' } });
    expect(s.abilities.str).toMatchObject({ proficient: 1, bonuses: { save: '7' } });
    expect(s.skills.ste.bonuses.check).toBe('7');
    expect(s.attributes.init.bonus).toBe('3');
    expect(npc.unmapped.map((u) => u.label)).toContain('Proficiency bonus');
  });

  it('notes an XP that is not the table value', () => {
    const npc = build(withFeatures({ cr: '0', xpOverride: 10 }));
    expect(npc.unmapped.find((u) => u.label === 'XP')?.text).toContain('10');
  });

  it('maps an adult red dragon: defences, speeds, senses and legendary numbers', () => {
    const npc = srd('adult_red_dragon');
    const s = npc.system as any;
    expect(s.attributes.movement).toMatchObject({ walk: '40', climb: '40', fly: '80' });
    expect(s.attributes.senses.ranges).toEqual({ blindsight: 60, darkvision: 120 });
    expect(s.traits.di.value).toEqual(['fire']);
    expect(s.traits.languages.value).toEqual(['common', 'draconic']);
    expect(s.resources.legact.max).toBe(3);
    expect(s.resources.legres.max).toBe(3);
    expect(s.traits.size).toBe('huge');
    expect(npc.tokenSize).toBe(3);
  });
});

describe('statBlockToNpc: actions as items', () => {
  const dragon = srd('adult_red_dragon');
  const item = (name: string) => dragon.items.find((i) => i.name === name)!;

  it('gives an attack its bonus, reach and damage parts from the dice in the text', () => {
    const [activity] = activitiesOf(item('Rend'));
    expect(activity.type).toBe('attack');
    expect(activity.attack).toMatchObject({
      bonus: '14',
      flat: true,
      type: { value: 'melee', classification: 'weapon' },
    });
    expect(activity.range).toMatchObject({ override: true, value: '10', units: 'ft' });
    expect(activity.activation).toMatchObject({ type: 'action' });
    expect(activity.damage.parts).toEqual([
      expect.objectContaining({ number: 1, denomination: 10, bonus: '8', types: ['slashing'] }),
      expect.objectContaining({ number: 2, denomination: 4, bonus: '', types: ['fire'] }),
    ]);
    expect(item('Rend').type).toBe('feat');
    expect(item('Rend').system.description).toMatchObject({
      value: expect.stringContaining('Melee Attack Roll: +14'),
    });
  });

  it('gives a saving throw its DC, its half damage and the recharge', () => {
    const breath = item('Fire Breath (Recharge 5–6)');
    const [activity] = activitiesOf(breath);
    expect(activity.type).toBe('save');
    expect(activity.save).toEqual({ ability: ['dex'], dc: { calculation: '', formula: '21' } });
    expect(activity.damage.onSave).toBe('half');
    expect(activity.damage.parts[0]).toMatchObject({
      number: 17,
      denomination: 6,
      types: ['fire'],
    });
    expect(breath.system.uses).toMatchObject({
      max: '1',
      recovery: [{ period: 'recharge', formula: '5' }],
    });
  });

  it('keeps an action with nothing to roll as a utility activity, and a trait with none', () => {
    const [multi] = activitiesOf(item('Multiattack'));
    expect(multi.type).toBe('utility');
    expect(multi.activation.type).toBe('action');
    const trait = item('Legendary Resistance (3/Day, or 4/Day in Lair)');
    expect(activitiesOf(trait)).toEqual([]);
    expect(trait.system.uses).toMatchObject({ max: '3', recovery: [{ period: 'day' }] });
  });

  it('does not make an attack of a spellcasting line that says "to hit with spell attacks"', () => {
    const spellcasting = item('Spellcasting');
    expect(activitiesOf(spellcasting).map((a) => a.type)).toEqual(['utility']);
  });

  it('marks legendary actions and bonus actions and reactions', () => {
    const legendary = dragon.items.filter((i) =>
      activitiesOf(i).some((a) => a.activation?.type === 'legendary'),
    );
    expect(legendary.map((i) => i.name)).toContain('Pounce');
    expect(activitiesOf(legendary[0]!)[0].activation.value).toBe(1);
    const goblin = srd('goblin_warrior');
    const nimble = goblin.items.find((i) => i.name.startsWith('Nimble Escape'))!;
    expect(activitiesOf(nimble)[0].activation.type).toBe('bonus');
  });

  it('leaves a conditional extra damage part to the description and says so', () => {
    const goblin = srd('goblin_warrior');
    const scimitar = goblin.items.find((i) => i.name === 'Scimitar')!;
    const [activity] = activitiesOf(scimitar);
    expect(activity.damage.parts).toHaveLength(1);
    expect(activity.damage.parts[0]).toMatchObject({ number: 1, denomination: 6, bonus: '2' });
    expect(goblin.unmapped.map((u) => u.label)).toContain('Scimitar');
    expect(scimitar.system.description).toMatchObject({
      value: expect.stringContaining('plus 2 (1d4) Slashing damage if the attack roll had'),
    });
  });

  it('gives every item its own id key, the activities their ids, and a sort order', () => {
    const keys = dragon.items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(dragon.items.map((i) => i.sort)).toEqual(dragon.items.map((_, n) => (n + 1) * 100_000));
    for (const i of dragon.items) {
      for (const [key, activity] of Object.entries(i.system.activities as Record<string, any>)) {
        expect(activity._id).toBe(key);
      }
    }
  });
});

describe('statBlockToNpc: edge cases', () => {
  it('handles a bare, partial stat block', () => {
    const npc = build(blankStatBlock());
    const s = npc.system as any;
    expect(npc.items).toEqual([]);
    expect(s.attributes.hp).toMatchObject({ value: 4, formula: '1d8' });
    expect(s.attributes.movement).toMatchObject({ walk: '30' });
    expect(s.traits.languages).toMatchObject({ value: [], custom: '' });
    expect(s.skills).toEqual({});
    expect(s.resources.legact.max).toBe(0);
    expect(npc.unmapped).toEqual([]);
    expect(unmappedHtml(npc.unmapped)).toBe('');
  });

  it('puts odd dice text in a custom formula, keeps flat damage and real minus signs', () => {
    expect(parseDamageParts('Hit: 9 (1d6 + 2d4 + 1) Fire damage.').parts[0]).toMatchObject({
      number: null,
      bonus: '',
      types: ['fire'],
      custom: { enabled: true, formula: '1d6+2d4+1' },
    });
    expect(parseDamageParts('Hit: 7 Poison damage.').parts[0]).toMatchObject({
      number: null,
      bonus: '7',
      types: ['poison'],
    });
    expect(parseDamageParts('Hit: 3 (1d6 − 1) Cold damage.').parts[0]).toMatchObject({
      number: 1,
      denomination: 6,
      bonus: '-1',
    });
    // A type the system does not know keeps its formula and no type.
    expect(parseDamageParts('Hit: 5 (1d6 + 2) Sonic damage.').parts[0]).toMatchObject({
      types: [],
      custom: { enabled: true, formula: '1d6+2' },
    });
    expect(parseDamageParts('no dice here').parts).toEqual([]);
  });

  it('reads the older "to hit" wording and a ranged spell attack', () => {
    const npc = build(
      withFeatures({
        actions: [
          {
            name: 'Longbow',
            text: 'Ranged Weapon Attack: +6 to hit, range 150/600 ft., one target. Hit: 8 (1d8 + 4) piercing damage.',
          },
          {
            name: 'Firebolt',
            text: 'Ranged Spell Attack: +5 to hit, range 120 ft. Hit: 11 (2d10) Fire damage.',
          },
        ],
      }),
    );
    const [bow] = activitiesOf(npc.items[0]!);
    expect(bow.attack).toMatchObject({
      bonus: '6',
      type: { value: 'ranged', classification: 'weapon' },
    });
    expect(bow.range).toMatchObject({ value: '150' });
    expect(bow.damage.parts[0]).toMatchObject({ number: 1, denomination: 8, bonus: '4' });
    const [bolt] = activitiesOf(npc.items[1]!);
    expect(bolt.attack.type).toEqual({ value: 'ranged', classification: 'spell' });
  });

  it('puts what it cannot read in custom fields and in the description notes', () => {
    const npc = build(
      withFeatures({
        size: 'Medium or Small',
        kind: 'Wobbly Thing',
        speed: '30 ft., teleports 10 ft. at will',
        senses: 'Darkvision 60 ft.; feels the future',
        languages: 'Common, whispers of the deep',
        damageResistances: 'Bludgeoning from nonmagical attacks; Damage from spells',
        conditionImmunities: 'Charmed, Bewildered',
        gear: 'A cracked lantern',
        acNote: 'bark armor',
      }),
    );
    const s = npc.system as any;
    expect(s.traits.size).toBe('med');
    expect(s.details.type).toMatchObject({ value: 'custom', custom: 'Wobbly Thing' });
    expect(s.attributes.movement).toMatchObject({
      walk: '30',
      special: 'teleports 10 ft. at will',
    });
    expect(s.attributes.senses).toMatchObject({
      ranges: { darkvision: 60 },
      special: 'feels the future',
    });
    expect(s.traits.languages).toMatchObject({
      value: ['common'],
      custom: 'whispers of the deep',
    });
    expect(s.traits.dr).toMatchObject({
      value: ['bludgeoning'],
      bypasses: ['mgc'],
      custom: 'Damage from spells',
    });
    expect(s.traits.ci).toMatchObject({ value: ['charmed'], custom: 'Bewildered' });
    const labels = npc.unmapped.map((u) => u.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        'Speed',
        'Senses',
        'Languages',
        'Damage resistances',
        'Condition immunities',
        'Size',
        'Creature type',
        'Armor class',
        'Gear',
      ]),
    );
    const html = unmappedHtml(npc.unmapped);
    expect(html).toContain('<strong>Gear:</strong> A cracked lantern');
  });

  it('assumes three legendary uses when the text does not say, and says so', () => {
    const npc = build(
      withFeatures({
        legendaryActions: [{ name: 'Tail Swipe (Costs 2 Actions)', text: 'It sweeps.' }],
      }),
    );
    expect((npc.system as any).resources.legact.max).toBe(3);
    expect(npc.unmapped.map((u) => u.label)).toContain('Legendary action uses');
    expect(activitiesOf(npc.items[0]!)[0].activation).toMatchObject({
      type: 'legendary',
      value: 2,
    });
  });

  it('escapes text in the description notes', () => {
    const npc = build(withFeatures({ gear: '<script>alert(1)</script>' }));
    expect(unmappedHtml(npc.unmapped)).not.toContain('<script>');
  });
});

describe('the text readers', () => {
  it('reads challenge ratings', () => {
    expect(crNumber('1/8')).toBe(0.125);
    expect(crNumber('1/2')).toBe(0.5);
    expect(crNumber('17')).toBe(17);
    expect(crNumber('0')).toBe(0);
  });

  it('reads speeds', () => {
    expect(parseSpeed('5 ft., Fly 60 ft. (hover)').movement).toMatchObject({
      walk: '5',
      fly: '60',
      hover: true,
    });
    expect(parseSpeed('').movement).toEqual({ units: 'ft' });
    expect(parseSpeed('30 ft., 40 ft.').unparsed).toEqual(['40 ft.']);
  });

  it('reads senses, skipping a written passive Perception and keeping notes', () => {
    expect(
      parseSenses('Darkvision 120 ft. (unimpeded by magical Darkness); Passive Perception 14'),
    ).toEqual({
      ranges: { darkvision: 120 },
      special: ['Darkvision note: (unimpeded by magical Darkness)'],
    });
  });

  it('reads languages, telepathy and the thieves’ cant', () => {
    expect(parseLanguages('Common, Thieves’ Cant, Telepathy 120 ft.')).toEqual({
      value: ['common', 'cant'],
      custom: '',
      communication: { telepathy: { value: 120, units: 'ft' } },
    });
    expect(
      parseLanguages('Understands Common plus one other language but can’t speak').custom,
    ).toBe('Understands Common plus one other language but can’t speak');
    expect(parseLanguages('None').value).toEqual([]);
  });

  it('reads damage traits and conditions', () => {
    expect(parseDamageTraits('Acid, Bludgeoning, Cold, Fire, Piercing, Slashing')).toEqual({
      value: ['acid', 'bludgeoning', 'cold', 'fire', 'piercing', 'slashing'],
      bypasses: [],
      custom: '',
    });
    expect(
      parseDamageTraits(
        'Bludgeoning, Piercing, and Slashing from nonmagical attacks that aren’t Silvered',
      ),
    ).toEqual({
      value: ['bludgeoning', 'piercing', 'slashing'],
      bypasses: ['mgc', 'sil'],
      custom: '',
    });
    expect(parseConditions('Charmed, Exhaustion, and Poisoned').value).toEqual([
      'charmed',
      'exhaustion',
      'poisoned',
    ]);
  });

  it('reads creature types, plural and swarms', () => {
    expect(parseCreatureType('Humanoid')).toEqual({
      value: 'humanoid',
      subtype: '',
      swarm: '',
      custom: '',
    });
    expect(parseCreatureType('Swarm of Tiny Beasts')).toMatchObject({
      value: 'beast',
      swarm: 'tiny',
    });
    expect(parseCreatureType('Monstrosity (Shapechanger)')).toMatchObject({
      value: 'monstrosity',
      subtype: 'Shapechanger',
    });
  });
});
