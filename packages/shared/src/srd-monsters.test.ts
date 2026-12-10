import { describe, expect, it } from 'vitest';
import { SRD_52_STATEMENT } from './book-legal';
import {
  findSrdMonster,
  parseSrdStatBlock,
  SRD_ENTRY_NOTE,
  SRD_MONSTERS,
  srdEntryBody,
  srdSummary,
} from './srd-monsters';
import {
  averageOfDice,
  initiativeBonus,
  passivePerception,
  saveBonus,
  skillBonus,
  statBlockProficiency,
  statBlockXp,
  xpForCr,
} from './stat-block';

describe('the SRD 5.2.1 compendium', () => {
  it('is about forty creatures with unique keys and names', () => {
    expect(SRD_MONSTERS.length).toBeGreaterThanOrEqual(36);
    expect(SRD_MONSTERS.length).toBeLessThanOrEqual(50);
    expect(new Set(SRD_MONSTERS.map((m) => m.key)).size).toBe(SRD_MONSTERS.length);
    expect(new Set(SRD_MONSTERS.map((m) => m.name)).size).toBe(SRD_MONSTERS.length);
  });

  it('has only creatures that are in the SRD (no orcs, beholders or mind flayers)', () => {
    const names = SRD_MONSTERS.map((m) => m.name.toLowerCase());
    for (const banned of ['orc', 'beholder', 'mind flayer', 'displacer beast', 'owlbear cub']) {
      expect(
        names.some((n) => n === banned),
        banned,
      ).toBe(false);
    }
    for (const wanted of [
      'goblin warrior',
      'wolf',
      'zombie',
      'skeleton',
      'owlbear',
      'young red dragon',
      'adult red dragon',
    ]) {
      expect(names, wanted).toContain(wanted);
    }
  });

  it('is marked as from the SRD, and every block parses', () => {
    for (const monster of SRD_MONSTERS) {
      const block = parseSrdStatBlock(monster);
      expect(block.source, monster.name).toBe('SRD 5.2.1');
      expect(findSrdMonster(monster.key)).toBe(monster);
    }
  });

  it('agrees with itself: hit points match the dice, XP and proficiency match the CR', () => {
    for (const { name, statBlock: block } of SRD_MONSTERS) {
      expect(averageOfDice(block.hpFormula), `${name} hit points`).toBe(block.hp);
      // The proficiency bonus is the table's (the SRD prints PB for each); the XP too, but for CR 0.
      expect(block.proficiencyBonus, name).toBeNull();
      if (block.xpOverride === null) expect(statBlockXp(block), name).toBe(xpForCr(block.cr));
      // Every attack in the text has a bonus the dice tools can find.
      for (const action of block.actions) {
        if (/Attack Roll:/.test(action.text))
          expect(action.text, name).toMatch(/Attack Roll: [+−-]\d+/);
      }
    }
  });

  it('has the figures printed in the PDF for spot-checked creatures', () => {
    const goblin = findSrdMonster('goblin_warrior')!.statBlock;
    expect(goblin).toMatchObject({
      size: 'Small',
      kind: 'Fey (Goblinoid)',
      alignment: 'Chaotic Neutral',
      ac: 15,
      hp: 10,
      hpFormula: '3d6',
      speed: '30 ft.',
      cr: '1/4',
    });
    expect(initiativeBonus(goblin)).toBe(2);
    expect(skillBonus(goblin, 'stealth')).toBe(6);
    expect(passivePerception(goblin)).toBe(9);
    expect(goblin.gear).toBe('Leather Armor, Scimitar, Shield, Shortbow');
    expect(goblin.actions[0]?.text).toContain(
      'Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Slashing damage',
    );

    const owlbear = findSrdMonster('owlbear')!.statBlock;
    expect(owlbear).toMatchObject({ ac: 13, hp: 59, hpFormula: '7d10 + 21', cr: '3' });
    expect(owlbear.abilities).toEqual({ str: 20, dex: 12, con: 17, int: 3, wis: 12, cha: 7 });
    expect(passivePerception(owlbear)).toBe(15);
    expect(statBlockXp(owlbear)).toBe(700);

    const dragon = findSrdMonster('adult_red_dragon')!.statBlock;
    expect(dragon).toMatchObject({
      size: 'Huge',
      ac: 19,
      hp: 256,
      hpFormula: '19d12 + 133',
      cr: '17',
    });
    expect(dragon.abilities).toEqual({ str: 27, dex: 10, con: 25, int: 16, wis: 13, cha: 23 });
    // Initiative +12 (22); saves Dex +6 and Wis +7; Perception +13, passive 23; PB +6.
    expect(initiativeBonus(dragon)).toBe(12);
    expect(saveBonus(dragon, 'dex')).toBe(6);
    expect(saveBonus(dragon, 'wis')).toBe(7);
    expect(saveBonus(dragon, 'str')).toBe(8);
    expect(skillBonus(dragon, 'perception')).toBe(13);
    expect(passivePerception(dragon)).toBe(23);
    expect(statBlockProficiency(dragon)).toBe(6);
    expect(dragon.damageImmunities).toBe('Fire');
    expect(dragon.legendaryActions.map((a) => a.name)).toEqual([
      'Commanding Presence',
      'Fiery Rays',
      'Pounce',
    ]);
    expect(dragon.legendaryIntro).toContain('Legendary Action Uses: 3 (4 in Lair)');

    const zombie = findSrdMonster('zombie')!.statBlock;
    expect(zombie).toMatchObject({
      ac: 8,
      hp: 15,
      hpFormula: '2d8 + 6',
      cr: '1/4',
      damageImmunities: 'Poison',
      conditionImmunities: 'Exhaustion, Poisoned',
    });
    expect(saveBonus(zombie, 'wis')).toBe(0);

    const commoner = findSrdMonster('commoner')!.statBlock;
    expect(commoner.cr).toBe('0');
    expect(statBlockXp(commoner)).toBe(10);
  });

  it('has no hyphens left from the PDF line breaks', () => {
    for (const { name, statBlock: block } of SRD_MONSTERS) {
      const text = JSON.stringify(block);
      expect(text, name).not.toMatch(/[a-z]- [a-z]/);
      expect(text, name).not.toMatch(/System Reference/);
    }
  });

  it('makes the note and the entry body with the exact attribution sentence', () => {
    expect(SRD_ENTRY_NOTE).toBe(SRD_52_STATEMENT);
    expect(SRD_ENTRY_NOTE).toContain(
      'This work includes material from the System Reference Document 5.2.1 ("SRD 5.2.1") by Wizards of the Coast LLC',
    );
    expect(SRD_ENTRY_NOTE).toContain('https://creativecommons.org/licenses/by/4.0/legalcode');
    const body = srdEntryBody();
    expect(JSON.stringify(body)).toContain(SRD_52_STATEMENT.slice(0, 60));
    expect(body.type).toBe('doc');
  });

  it('writes a summary without the numbers', () => {
    const summary = srdSummary(findSrdMonster('goblin_warrior')!.statBlock);
    expect(summary).toBe('Small fey (goblinoid), chaotic neutral.');
    expect(summary).not.toMatch(/\d/);
  });
});
