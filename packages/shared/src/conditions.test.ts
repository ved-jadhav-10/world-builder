import { describe, expect, it } from 'vitest';
import {
  checkCondition,
  conditionVariables,
  evaluateCondition,
  parseCondition,
  type VariableValues,
} from './conditions';

const values: VariableValues = new Map<string, boolean | number | string>([
  ['war_started', true],
  ['peace', false],
  ['year', 3],
  ['faction', 'Red'],
  ['motto', ''],
  ['zero', 0],
  ['code', '7'],
]);

const run = (text: string) => {
  const result = checkCondition(text, values);
  if (!result.ok) throw new Error(`${text}: ${result.message}`);
  return result;
};
const shows = (text: string) => run(text).shows;

describe('reading conditions', () => {
  it('reads names, comparisons, and, or, not and brackets', () => {
    expect(shows('war_started')).toBe(true);
    expect(shows('peace')).toBe(false);
    expect(shows('not peace')).toBe(true);
    expect(shows('!peace')).toBe(true);
    expect(shows('NOT Peace')).toBe(true);
    expect(shows('year >= 3')).toBe(true);
    expect(shows('year > 3')).toBe(false);
    expect(shows('year<4')).toBe(true);
    expect(shows('year <= 2')).toBe(false);
    expect(shows('year = 3')).toBe(true);
    expect(shows('year == 3')).toBe(true);
    expect(shows('year != 3')).toBe(false);
    expect(shows('year <> 4')).toBe(true);
    expect(shows('faction = "Red"')).toBe(true);
    expect(shows("faction = 'red'")).toBe(true);
    expect(shows('faction != "Blue"')).toBe(true);
    expect(shows('war_started and year >= 3')).toBe(true);
    expect(shows('war_started && peace')).toBe(false);
    expect(shows('peace or year = 3')).toBe(true);
    expect(shows('peace || peace')).toBe(false);
  });

  it('gives and more weight than or, and lets brackets change that', () => {
    expect(shows('war_started or peace and peace')).toBe(true);
    expect(shows('(war_started or peace) and peace')).toBe(false);
    expect(shows('not (peace or year > 5)')).toBe(true);
    expect(shows('((year = 3))')).toBe(true);
    expect(shows('not not war_started')).toBe(true);
  });

  it('compares yes/no values with yes, no, true and false', () => {
    expect(shows('war_started = true')).toBe(true);
    expect(shows('war_started = yes')).toBe(true);
    expect(shows('peace = no')).toBe(true);
    expect(shows('peace != false')).toBe(false);
    expect(shows('war_started = "yes"')).toBe(true);
    expect(shows('war_started = 1')).toBe(false);
    expect(shows('true')).toBe(true);
    expect(shows('false')).toBe(false);
  });

  it('treats a bare number or text by whether it is empty or zero', () => {
    expect(shows('year')).toBe(true);
    expect(shows('zero')).toBe(false);
    expect(shows('faction')).toBe(true);
    expect(shows('motto')).toBe(false);
  });

  it('compares numbers kept as text with numbers, and negative numbers', () => {
    expect(shows('code = 7')).toBe(true);
    expect(shows('code > 6.5')).toBe(true);
    expect(shows('year > -1')).toBe(true);
    expect(shows('year = 3.0')).toBe(true);
    expect(shows('faction < "Zed"')).toBe(true);
    // A yes/no value has no order.
    expect(shows('war_started > 0')).toBe(false);
  });

  it('is not case-sensitive about names', () => {
    expect(shows('WAR_STARTED and Year = 3')).toBe(true);
  });
});

describe('unknown variables', () => {
  it('count as false, are reported once each, and never make a comparison true', () => {
    const result = run('ghost or ghost or year = 3');
    expect(result.shows).toBe(true);
    expect(result.unknown).toEqual(['ghost']);
    expect(shows('ghost')).toBe(false);
    expect(shows('ghost = 1')).toBe(false);
    expect(shows('ghost != 1')).toBe(false);
    expect(shows('ghost < 1')).toBe(false);
    expect(shows('not ghost')).toBe(true);
    expect(run('a = b').unknown).toEqual(['a', 'b']);
  });

  it('are reported even when the other side already decides it', () => {
    expect(run('war_started or nothing_here').unknown).toEqual(['nothing_here']);
    expect(run('peace and nothing_here').unknown).toEqual(['nothing_here']);
  });
});

describe('mistakes', () => {
  const message = (text: string) => {
    const parsed = parseCondition(text);
    if (parsed.ok) throw new Error(`${text} should not parse`);
    return parsed;
  };

  it('explains each kind of mistake in plain words', () => {
    expect(message('').message).toMatch(/Write a condition/);
    expect(message('   ').message).toMatch(/Write a condition/);
    expect(message('year >=').message).toMatch(/ends too soon/);
    expect(message('(year = 3').message).toMatch(/not closed/);
    expect(message('year = 3)').message).toMatch(/closing bracket with no opening/);
    expect(message('year = 3 faction').message).toMatch(/"and" or "or"/);
    expect(message('faction = "Red').message).toMatch(/closing "/);
    expect(message('and war_started').message).toMatch(/Expected a variable name/);
    expect(message('year = = 3').message).toMatch(/Expected a variable name/);
    expect(message('year # 3').message).toMatch(/don't understand "#"/);
    expect(message('year -1').message).toMatch(/don't understand "-"/);
    expect(message('()').message).toMatch(/nothing before it/);
  });

  it('says where the mistake is', () => {
    expect(message('year >= 3 war').position).toBe(10);
    expect(message('year # 3').position).toBe(5);
    expect(message('(a and b').position).toBe(0);
  });

  it('refuses very long or deeply nested conditions', () => {
    expect(message('a'.repeat(301)).message).toMatch(/at most 300/);
    expect(message(`${'('.repeat(40)}a${')'.repeat(40)}`).message).toMatch(/nested too deeply/);
    expect(message('not '.repeat(40) + 'a').message).toMatch(/nested too deeply/);
  });

  it('never runs anything: code-like text is only a mistake', () => {
    expect(parseCondition('process.exit(1)').ok).toBe(false);
    expect(parseCondition('constructor').ok).toBe(true);
    // An ordinary name that happens to be on Object's prototype is simply unknown.
    expect(checkCondition('constructor', values)).toEqual({
      ok: true,
      shows: false,
      unknown: ['constructor'],
    });
    expect(checkCondition('__proto__', values)).toEqual({
      ok: true,
      shows: false,
      unknown: ['__proto__'],
    });
  });
});

describe('what a condition mentions', () => {
  it('lists each variable once, lower case', () => {
    const parsed = parseCondition('War_started and (year > 2 or war_started = faction)');
    if (!parsed.ok) throw new Error('should parse');
    expect(conditionVariables(parsed.condition)).toEqual(['war_started', 'year', 'faction']);
    expect(evaluateCondition(parsed.condition, values).value).toBe(true);
  });
});
