import { escapeXml } from './manuscript-html';
import { plainTextToHtml } from './foundry-html';
import {
  ABILITY_KEYS,
  abilityModifier,
  initiativeBonus,
  proficiencyForCr,
  saveBonus,
  skillBonus,
  SKILL_ABILITIES,
  statBlockProficiency,
  statBlockXp,
  xpForCr,
  type AbilityKey,
  type SkillKey,
  type StatBlock,
  type StatBlockFeature,
} from './stat-block';

/*
 * A stat block as an NPC actor of Foundry's dnd5e system, with its traits and actions as embedded
 * feature items. Only builds plain data; foundry.ts wraps it into documents.
 *
 * Targeted data model: dnd5e 5.3.3 (release-5.3.3 of github.com/foundryvtt/dnd5e, the last 5.x;
 * compatibility minimum Foundry 13.347, verified 14). Read from module/data of that release:
 * - actor/npc.mjs and actor/templates (common, creature, attributes, traits, details): abilities
 *   {value, proficient, bonuses.check/save}, skills {value 0|1|2, bonuses.check}, attributes.ac
 *   {calc, flat}, attributes.hp {value, max, formula}, attributes.movement, attributes.senses
 *   {ranges, units, special}, attributes.init.bonus, traits {size, di, dr, dv, ci, languages},
 *   details {alignment, type, cr, biography.value}, resources.legact / legres.max;
 * - item/feat.mjs with the activities template and uses field, and activity/attack, save and
 *   utility data with the damage part field (number, denomination, bonus, types, custom).
 * The proficiency bonus and XP are worked out by the system from the Challenge Rating, so what a
 * stat block says differently is added to the bonus formulas and kept in the description.
 * Newer 6.x releases changed some of this for Foundry 14 only; 5.3.3 is also read by 6.x's
 * migrations, so the documents still load there.
 */

export const DND5E_TARGET_VERSION = '5.3.3';
export const DND5E_MINIMUM_VERSION = '5.0.0';

// ---- Small helpers ----------------------------------------------------------------------------

const MINUS = /[−–]/g;
/** Text as written, with the spaces tidied: custom fields keep their own quotes and dashes. */
const norm = (text: string) => text.replace(/\s+/g, ' ').trim();
/** For matching only: lower case, plain apostrophes and minus signs. */
const lower = (text: string) => norm(text).replace(MINUS, '-').replace(/[‘’]/g, "'").toLowerCase();
const stripEnd = (text: string) => text.replace(/[\s.;,]+$/g, '');

/** A formula for a bonus: "2", "-1", or "" for none. */
const bonusFormula = (n: number) => (n === 0 ? '' : String(n));

const SIZE_KEYS: Record<string, { key: string; token: number }> = {
  tiny: { key: 'tiny', token: 0.5 },
  small: { key: 'sm', token: 1 },
  medium: { key: 'med', token: 1 },
  large: { key: 'lg', token: 2 },
  huge: { key: 'huge', token: 3 },
  gargantuan: { key: 'grg', token: 4 },
};

const CREATURE_TYPES = [
  'aberration',
  'beast',
  'celestial',
  'construct',
  'dragon',
  'elemental',
  'fey',
  'fiend',
  'giant',
  'humanoid',
  'monstrosity',
  'ooze',
  'plant',
  'undead',
];

const SKILL_KEYS_5E: Record<SkillKey, string> = {
  acrobatics: 'acr',
  animal_handling: 'ani',
  arcana: 'arc',
  athletics: 'ath',
  deception: 'dec',
  history: 'his',
  insight: 'ins',
  intimidation: 'itm',
  investigation: 'inv',
  medicine: 'med',
  nature: 'nat',
  perception: 'prc',
  performance: 'prf',
  persuasion: 'per',
  religion: 'rel',
  sleight_of_hand: 'slt',
  stealth: 'ste',
  survival: 'sur',
};

const DAMAGE_TYPES = [
  'acid',
  'bludgeoning',
  'cold',
  'fire',
  'force',
  'lightning',
  'necrotic',
  'piercing',
  'poison',
  'psychic',
  'radiant',
  'slashing',
  'thunder',
];

const CONDITIONS = [
  'blinded',
  'charmed',
  'deafened',
  'diseased',
  'exhaustion',
  'frightened',
  'grappled',
  'incapacitated',
  'invisible',
  'paralyzed',
  'petrified',
  'poisoned',
  'prone',
  'restrained',
  'stunned',
  'unconscious',
];

const LANGUAGES: Record<string, string> = {
  common: 'common',
  'common sign language': 'sign',
  'sign language': 'sign',
  draconic: 'draconic',
  dwarvish: 'dwarvish',
  elvish: 'elvish',
  giant: 'giant',
  gnomish: 'gnomish',
  goblin: 'goblin',
  halfling: 'halfling',
  orc: 'orc',
  abyssal: 'abyssal',
  celestial: 'celestial',
  'deep speech': 'deep',
  "thieves' cant": 'cant',
  druidic: 'druidic',
  gith: 'gith',
  gnoll: 'gnoll',
  infernal: 'infernal',
  primordial: 'primordial',
  sylvan: 'sylvan',
  undercommon: 'undercommon',
  aarakocra: 'aarakocra',
};

const SENSES = ['blindsight', 'darkvision', 'tremorsense', 'truesight'];

/** "1/8" as the number dnd5e keeps. */
export function crNumber(cr: string): number {
  if (cr.includes('/')) {
    const [a, b] = cr.split('/').map(Number);
    return b ? (a ?? 0) / b : 0;
  }
  return Number(cr) || 0;
}

// ---- The parts of a stat block's text -----------------------------------------------------------

/** Movement from "30 ft., Fly 60 ft. (hover), Swim 30 ft."; what is not understood goes to `special`. */
export function parseSpeed(text: string) {
  const out: Record<string, unknown> = { units: 'ft' };
  const special: string[] = [];
  for (const raw of text.split(/[,;]/)) {
    const part = norm(raw);
    if (!part) continue;
    const m =
      /^(?:(walk|burrow|climb|fly|swim)\s+)?(\d+(?:\.\d+)?)\s*(?:ft\.?|feet|foot)?(?:\s*\((hover)\))?$/i.exec(
        part,
      );
    if (!m) {
      special.push(part);
      continue;
    }
    const kind = (m[1] ?? 'walk').toLowerCase();
    if (out[kind] !== undefined) {
      special.push(part);
      continue;
    }
    out[kind] = m[2]!;
    if (m[3]) out.hover = true;
  }
  if (special.length) out.special = special.join(', ');
  return { movement: out, unparsed: special };
}

/** Senses from "Blindsight 60 ft., Darkvision 120 ft. (unimpeded by magical Darkness)". */
export function parseSenses(text: string) {
  const ranges: Record<string, number> = {};
  const special: string[] = [];
  for (const raw of text.split(/[,;]/)) {
    const part = norm(raw);
    if (!part) continue;
    // Passive Perception is worked out from the skill, so it is not kept twice.
    if (/^passive perception\b/i.test(part)) continue;
    const m =
      /^(blindsight|darkvision|tremorsense|truesight)\s+(\d+)\s*(?:ft\.?|feet)?\s*(.*)$/i.exec(
        part,
      );
    if (!m || !SENSES.includes(m[1]!.toLowerCase()) || ranges[m[1]!.toLowerCase()] !== undefined) {
      special.push(part);
      continue;
    }
    ranges[m[1]!.toLowerCase()] = Number(m[2]);
    if (m[3]) special.push(`${m[1]} note: ${m[3]}`);
  }
  return { ranges, special };
}

/** Languages and telepathy; whatever is not one of the system's languages goes to `custom`. */
export function parseLanguages(text: string) {
  const value: string[] = [];
  const custom: string[] = [];
  const communication: Record<string, { value: number; units: string }> = {};
  for (const raw of text.split(/[,;]/)) {
    const part = stripEnd(norm(raw));
    if (!part || /^(none|—|-)$/i.test(part)) continue;
    const telepathy = /^telepathy\s+(\d+)\s*(?:ft\.?|feet)?$/i.exec(part);
    if (telepathy) {
      communication.telepathy = { value: Number(telepathy[1]), units: 'ft' };
      continue;
    }
    const key = LANGUAGES[lower(part)];
    if (key) {
      if (!value.includes(key)) value.push(key);
    } else custom.push(part);
  }
  return { value, custom: custom.join('; '), communication };
}

/** The damage qualifiers stat blocks print after a list of physical types. */
const BYPASS_PHRASES: [RegExp, string][] = [
  [/\bnon-?magical( attacks?| weapons?)?\b/g, 'mgc'],
  [/\b(?:that|which) (?:aren't|are not|isn't|is not) silvered\b|\bnon-?silvered\b/g, 'sil'],
  [/\b(?:that|which) (?:aren't|are not) adamantine\b|\bnon-?adamantine\b/g, 'ada'],
];

/**
 * Resistances, immunities or vulnerabilities from "Fire; Bludgeoning, Piercing, and Slashing from
 * nonmagical attacks". A group that holds anything but damage types and those phrases is kept as
 * text in `custom` whole, so nothing is turned into a wrong rule.
 */
export function parseDamageTraits(text: string) {
  const value: string[] = [];
  const bypasses: string[] = [];
  const custom: string[] = [];
  for (const raw of text.split(';')) {
    const group = lower(raw);
    if (!group) continue;
    let rest = group;
    const found: string[] = [];
    for (const [pattern, bypass] of BYPASS_PHRASES) {
      const next = rest.replace(pattern, ' ');
      if (next !== rest) {
        found.push(bypass);
        rest = next;
      }
    }
    rest = rest.replace(/\bfrom\b|\battacks?\b/g, ' ');
    const types: string[] = [];
    rest = rest.replace(/[a-z]+/g, (word) => {
      if (DAMAGE_TYPES.includes(word)) {
        types.push(word);
        return ' ';
      }
      return word === 'and' ? ' ' : word;
    });
    if (rest.replace(/[\s,]+/g, '') !== '' || types.length === 0) {
      custom.push(norm(raw));
      continue;
    }
    for (const type of types) if (!value.includes(type)) value.push(type);
    for (const bypass of found) if (!bypasses.includes(bypass)) bypasses.push(bypass);
  }
  return { value, bypasses, custom: custom.join('; ') };
}

/** Condition immunities from "Charmed, Exhaustion, Poisoned"; other words go to `custom`. */
export function parseConditions(text: string) {
  const value: string[] = [];
  const custom: string[] = [];
  for (const raw of text.split(/[,;]/)) {
    const part = stripEnd(norm(raw)).replace(/^and\s+/i, '');
    if (!part) continue;
    const key = lower(part);
    if (CONDITIONS.includes(key)) {
      if (!value.includes(key)) value.push(key);
    } else custom.push(part);
  }
  return { value, custom: custom.join('; ') };
}

/** "Fey (Goblinoid)", "Swarm of Tiny Beasts (Insect)", or something home-made. */
export function parseCreatureType(kind: string) {
  const text = norm(kind);
  const m =
    /^(?:swarm of (tiny|small|medium|large|huge|gargantuan) )?([^()]+?)\s*(?:\(([^)]*)\))?$/i.exec(
      text,
    );
  if (m) {
    const word = m[2]!.trim().toLowerCase();
    const type = CREATURE_TYPES.find((t) => word === t || word === `${t}s`);
    if (type) {
      return {
        value: type,
        subtype: m[3]?.trim() ?? '',
        swarm: m[1] ? SIZE_KEYS[m[1].toLowerCase()]!.key : '',
        custom: '',
      };
    }
  }
  return { value: 'custom', subtype: '', swarm: '', custom: text };
}

/** The first size named ("Medium or Small" is Medium), and whether there were others. */
export function parseSize(size: string) {
  const words = size.toLowerCase().match(/[a-z]+/g) ?? [];
  const found = words.find((word) => SIZE_KEYS[word]);
  return {
    size: SIZE_KEYS[found ?? 'medium']!,
    recognised: Boolean(found),
    several: words.length > 1,
  };
}

// ---- Features as items --------------------------------------------------------------------------

type Slot = 'trait' | 'action' | 'bonus' | 'reaction' | 'legendary';

export interface ParsedDamagePart {
  number: number | null;
  denomination: number | null;
  bonus: string;
  types: string[];
  custom: { enabled: boolean; formula: string };
}

/** One dice term plus an optional flat bonus: "1d6 + 2" gives 1, 6, "2". Anything odder is a custom formula. */
function damagePart(expression: string, typeWord: string | undefined): ParsedDamagePart {
  const clean = expression.replace(/\s+/g, '').replace(MINUS, '-');
  const type = typeWord?.toLowerCase() ?? '';
  const known = DAMAGE_TYPES.includes(type);
  const simple = /^(\d+)d(\d+)(?:([+-])(\d+))?$/.exec(clean);
  if (simple && known) {
    return {
      number: Number(simple[1]),
      denomination: Number(simple[2]),
      bonus: simple[3] ? `${simple[3] === '-' ? '-' : ''}${simple[4]}` : '',
      types: [type],
      custom: { enabled: false, formula: '' },
    };
  }
  const flat = /^\d+$/.test(clean);
  if (flat && known) {
    return {
      number: null,
      denomination: null,
      bonus: clean,
      types: [type],
      custom: { enabled: false, formula: '' },
    };
  }
  return {
    number: null,
    denomination: null,
    bonus: '',
    types: known ? [type] : [],
    custom: { enabled: true, formula: clean },
  };
}

// "5 (1d6 + 2) Slashing damage", "12 (2d8 + 3) Fire damage" or "7 Fire damage".
const DAMAGE =
  /(\d+)\s*\(([^)]*?\d+d\d+[^)]*?)\)\s+([A-Za-z]+)\s+damage|(?<![\d(d+-])(\d+)\s+([A-Za-z]+)\s+damage/g;

/**
 * The damage dice in a stretch of text. A part that only applies in some case ("plus 2 (1d4)
 * Slashing damage if the attack roll had Advantage") is left out: it stays in the description.
 */
export function parseDamageParts(text: string): { parts: ParsedDamagePart[]; skipped: number } {
  const parts: ParsedDamagePart[] = [];
  let skipped = 0;
  for (const m of text.matchAll(DAMAGE)) {
    const after = text.slice((m.index ?? 0) + m[0].length);
    const clause = /^[^.]*/.exec(after)?.[0] ?? '';
    if (/^[^,;]*\b(if|when|while|against|on a)\b/i.test(clause)) {
      skipped++;
      continue;
    }
    parts.push(m[2] !== undefined ? damagePart(m[2], m[3]) : damagePart(m[4]!, m[5]));
  }
  return { parts, skipped };
}

const ATTACK =
  /(melee(?: or ranged)?|ranged)(?:\s+(weapon|spell))?\s+attack(?: roll)?:\s*([+-]\d+)|([+-]\d+)\s+to hit,\s*(?:reach|range)/i;
const SAVE =
  /(strength|dexterity|constitution|intelligence|wisdom|charisma)\s+saving throw:\s*DC\s*(\d+)/i;

const ABILITY_BY_NAME: Record<string, AbilityKey> = {
  strength: 'str',
  dexterity: 'dex',
  constitution: 'con',
  intelligence: 'int',
  wisdom: 'wis',
  charisma: 'cha',
};

/** The activation cost of a legendary action: "Tail Swipe (Costs 2 Actions)". */
const legendaryCost = (name: string) => {
  const m = /\(costs?\s+(\d+)\s+actions?\)/i.exec(name);
  return m ? Number(m[1]) : 1;
};

export interface NpcItem {
  /** Key for the id: unique within the actor. */
  key: string;
  name: string;
  type: 'feat';
  sort: number;
  img: string;
  system: Record<string, unknown>;
}

export interface NpcBuild {
  system: Record<string, unknown>;
  img: string | null;
  tokenSize: number;
  items: NpcItem[];
  /** Parts of the stat block the system has no field for (or that could not be read), in words. */
  unmapped: { label: string; text: string }[];
}

const FEATURE_IMG = 'systems/dnd5e/icons/svg/items/feature.svg';

function featureItem(
  feature: StatBlockFeature,
  slot: Slot,
  activityId: (key: string) => string,
  itemKey: string,
  notes: { label: string; text: string }[],
): NpcItem {
  const text = feature.text;
  // Read from a copy with plain minus signs (the SRD prints real ones); the description keeps the text.
  const plain = text.replace(MINUS, '-');
  const activities: Record<string, unknown> = {};
  let sort = 0;
  const activation =
    slot === 'trait'
      ? null
      : {
          type: slot === 'bonus' ? 'bonus' : slot,
          value: slot === 'legendary' ? legendaryCost(feature.name) : null,
          override: false,
        };

  const attack = ATTACK.exec(plain);
  if (attack && activation) {
    const kindWord = (attack[1] ?? 'melee').toLowerCase();
    const ranged = kindWord === 'ranged';
    const hit = /\bHit:/i.exec(plain);
    const { parts, skipped } = parseDamageParts(
      hit ? plain.slice(hit.index, sentenceEnd(plain, hit.index)) : '',
    );
    if (skipped) {
      notes.push({
        label: feature.name,
        text: 'Damage that only applies in some cases is in the description, not rolled by the attack.',
      });
    }
    const reach = /reach\s+(\d+)\s*ft/i.exec(plain);
    const range = /range\s+(\d+)(?:\s*\/\s*\d+)?\s*ft/i.exec(plain);
    const id = activityId(`${itemKey}:attack`);
    activities[id] = {
      _id: id,
      type: 'attack',
      name: '',
      sort: (sort += 100_000),
      activation,
      attack: {
        ability: '',
        bonus: String(Number(attack[3] ?? attack[4])),
        critical: { threshold: null },
        flat: true,
        type: {
          value: ranged ? 'ranged' : 'melee',
          classification: (attack[2] ?? '').toLowerCase() === 'spell' ? 'spell' : 'weapon',
        },
      },
      damage: { critical: { bonus: '' }, includeBase: false, parts },
      range:
        reach || range
          ? { override: true, value: (reach ?? range)![1]!, units: 'ft', special: '' }
          : { override: false },
      description: { chatFlavor: '' },
    };
  }

  const save = SAVE.exec(plain);
  if (save && activation) {
    const from = plain.search(/\bFailure:/i);
    const to = plain.search(/\bSuccess:/i);
    const failure = from >= 0 ? plain.slice(from, to > from ? to : undefined) : '';
    const { parts } = parseDamageParts(failure);
    const id = activityId(`${itemKey}:save`);
    activities[id] = {
      _id: id,
      type: 'save',
      name: '',
      sort: (sort += 100_000),
      activation,
      save: {
        ability: [ABILITY_BY_NAME[save[1]!.toLowerCase()]!],
        dc: { calculation: '', formula: save[2]! },
      },
      damage: { onSave: /\bSuccess:\s*Half damage/i.test(plain) ? 'half' : 'none', parts },
      description: { chatFlavor: '' },
    };
  }

  // An action with nothing to roll still gets an activity, so it sits under Actions, Bonus Actions,
  // Reactions or Legendary Actions on the sheet and can be used to post its text.
  if (activation && Object.keys(activities).length === 0) {
    const id = activityId(`${itemKey}:use`);
    activities[id] = {
      _id: id,
      type: 'utility',
      name: '',
      sort: sort + 100_000,
      activation,
      roll: { formula: '', name: '', prompt: false, visible: false },
      description: { chatFlavor: '' },
    };
  }

  // "(Recharge 5-6)" and "(3/Day)" in the name become limited uses.
  const recharge = /\(recharge\s+(\d)(?:\s*[-–]\s*6)?\)/i.exec(feature.name);
  const perDay = /\((\d+)\s*\/\s*day\b/i.exec(feature.name);
  const uses = recharge
    ? {
        spent: 0,
        max: '1',
        recovery: [{ period: 'recharge', type: 'recoverAll', formula: recharge[1]! }],
      }
    : perDay
      ? {
          spent: 0,
          max: perDay[1]!,
          recovery: [{ period: 'day', type: 'recoverAll', formula: '' }],
        }
      : { spent: 0, max: '', recovery: [] };

  return {
    key: itemKey,
    name: feature.name,
    type: 'feat',
    sort: 0,
    img: FEATURE_IMG,
    system: {
      description: { value: plainTextToHtml(text), chat: '' },
      type: { value: 'monster', subtype: '' },
      activities,
      uses,
      properties: [],
      requirements: '',
    },
  };
}

/** Where the sentence that starts at `from` ends: the next full stop followed by a space or the end. */
function sentenceEnd(text: string, from: number): number {
  const m = /\.(?=\s|$)/.exec(text.slice(from));
  return m ? from + m.index : text.length;
}

// ---- The actor ----------------------------------------------------------------------------------

/**
 * The NPC actor data for a stat block. `id` makes the id of an embedded document from a key, so a
 * new export keeps the ids of the last one.
 */
export function statBlockToNpc(
  block: StatBlock,
  options: { id: (key: string) => string; img?: string | null },
): NpcBuild {
  const unmapped: NpcBuild['unmapped'] = [];
  const note = (label: string, text: string) => {
    if (text.trim()) unmapped.push({ label, text: text.trim() });
  };

  // What the system works out itself, so differences are added to the bonuses.
  const expectedPb = proficiencyForCr(block.cr);
  const pb = statBlockProficiency(block);

  const abilities: Record<string, unknown> = {};
  for (const key of ABILITY_KEYS) {
    const mod = abilityModifier(block.abilities[key]);
    const proficient = block.saves.some((save) => save.ability === key);
    const target = saveBonus(block, key);
    const made = mod + (proficient ? expectedPb : 0);
    abilities[key] = {
      value: block.abilities[key],
      proficient: proficient ? 1 : 0,
      bonuses: { check: '', save: bonusFormula(target - made) },
    };
  }

  const skills: Record<string, unknown> = {};
  for (const entry of block.skills) {
    const level = entry.expertise ? 2 : 1;
    const mod = abilityModifier(block.abilities[SKILL_ABILITIES[entry.skill]]);
    const made = mod + expectedPb * level;
    skills[SKILL_KEYS_5E[entry.skill]] = {
      value: level,
      ability: SKILL_ABILITIES[entry.skill],
      bonuses: { check: bonusFormula(skillBonus(block, entry.skill) - made), passive: '' },
    };
  }

  const speed = parseSpeed(block.speed);
  if (speed.unparsed.length) note('Speed', speed.unparsed.join(', '));
  const senses = parseSenses(block.senses);
  if (senses.special.length) note('Senses', senses.special.join('; '));
  const languages = parseLanguages(block.languages);
  if (languages.custom) note('Languages', languages.custom);
  const dr = parseDamageTraits(block.damageResistances);
  const di = parseDamageTraits(block.damageImmunities);
  const dv = parseDamageTraits(block.damageVulnerabilities);
  const ci = parseConditions(block.conditionImmunities);
  if (dr.custom) note('Damage resistances', dr.custom);
  if (di.custom) note('Damage immunities', di.custom);
  if (dv.custom) note('Damage vulnerabilities', dv.custom);
  if (ci.custom) note('Condition immunities', ci.custom);

  const size = parseSize(block.size);
  if (!size.recognised || size.several) note('Size', block.size);
  const type = parseCreatureType(block.kind);
  if (type.value === 'custom') note('Creature type', block.kind);

  note('Armor class', block.acNote);
  note('Gear', block.gear);
  if (pb !== expectedPb) {
    note(
      'Proficiency bonus',
      `+${pb} (the Challenge Rating gives +${expectedPb}); saves and skills were adjusted to match.`,
    );
  }
  if (statBlockXp(block) !== xpForCr(block.cr)) {
    note('XP', `${statBlockXp(block)} (the Challenge Rating gives ${xpForCr(block.cr)}).`);
  }
  if (block.legendaryIntro) note('Legendary actions', block.legendaryIntro);
  note('Source', block.source);

  const dex = abilityModifier(block.abilities.dex);
  const initDiff = initiativeBonus(block) - dex;

  const legendaryUses =
    /legendary action uses?:\s*(\d+)/i.exec(block.legendaryIntro) ??
    /(\d+)\s+legendary actions?/i.exec(block.legendaryIntro);
  const legres = block.traits
    .map((t) => /legendary resistance\s*\((\d+)\s*\/\s*day/i.exec(t.name))
    .find(Boolean);

  // Legendary actions can only be used with uses to spend. When the text does not say how many,
  // the usual three are assumed, and the description says so.
  const legendaryTotal = legendaryUses
    ? Number(legendaryUses[1])
    : block.legendaryActions.length
      ? 3
      : 0;
  if (!legendaryUses && block.legendaryActions.length) {
    note('Legendary action uses', '3 a round were assumed; the stat block does not say.');
  }

  const system: Record<string, unknown> = {
    abilities,
    skills,
    attributes: {
      ac: { calc: 'natural', flat: block.ac, formula: '' },
      hp: { value: block.hp, max: block.hp, temp: 0, tempmax: 0, formula: block.hpFormula },
      init: { ability: '', bonus: bonusFormula(initDiff) },
      movement: speed.movement,
      senses: {
        ranges: senses.ranges,
        units: 'ft',
        special: senses.special.join('; '),
      },
    },
    details: {
      alignment: block.alignment,
      type,
      cr: crNumber(block.cr),
      biography: { value: '', public: '' },
    },
    traits: {
      size: size.size.key,
      di: { value: di.value, bypasses: di.bypasses, custom: di.custom },
      dr: { value: dr.value, bypasses: dr.bypasses, custom: dr.custom },
      dv: { value: dv.value, bypasses: dv.bypasses, custom: dv.custom },
      ci: { value: ci.value, custom: ci.custom },
      languages: {
        value: languages.value,
        custom: languages.custom,
        communication: languages.communication,
      },
    },
    resources: {
      legact: { max: legendaryTotal, spent: 0 },
      legres: { max: legres ? Number(legres[1]) : 0, spent: 0 },
    },
    source: { custom: block.source },
  };

  const items: NpcItem[] = [];
  const groups: [StatBlockFeature[], Slot][] = [
    [block.traits, 'trait'],
    [block.actions, 'action'],
    [block.bonusActions, 'bonus'],
    [block.reactions, 'reaction'],
    [block.legendaryActions, 'legendary'],
  ];
  for (const [list, slot] of groups) {
    list.forEach((feature, index) => {
      const key = `${slot}:${index}`;
      items.push(featureItem(feature, slot, options.id, key, unmapped));
    });
  }
  items.forEach((item, index) => {
    item.sort = (index + 1) * 100_000;
  });

  return {
    system,
    img: options.img ?? null,
    tokenSize: size.size.token,
    items,
    unmapped,
  };
}

/** The part of the actor's description that lists what the system could not hold as fields. */
export function unmappedHtml(unmapped: { label: string; text: string }[]): string {
  if (unmapped.length === 0) return '';
  return `<h2>From the stat block</h2><ul>${unmapped
    .map((item) => `<li><strong>${escapeXml(item.label)}:</strong> ${escapeXml(item.text)}</li>`)
    .join('')}</ul>`;
}
