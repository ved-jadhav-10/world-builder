import { describe, expect, it } from 'vitest';
import type { EntityType } from '@atlas/shared';
import {
  answersToSend,
  canLeaveBlank,
  defaultSaveType,
  entryLink,
  questionsAnswered,
  rollerKind,
  rowProblems,
} from './roll-helpers';

describe('answersToSend', () => {
  it('trims and leaves blank answers out', () => {
    expect(answersToSend({ Culture: ' Elvish ', Mood: '  ', Terrain: '' })).toEqual({
      Culture: 'Elvish',
    });
  });
});

describe('questions', () => {
  const free = { name: 'Name', choices: null };
  const pick = { name: 'Culture', choices: ['Elvish'] };
  it('lets a question with choices stay blank, and not one without', () => {
    expect(canLeaveBlank(pick)).toBe(true);
    expect(canLeaveBlank(free)).toBe(false);
    expect(canLeaveBlank({ name: 'x', choices: [] })).toBe(false);
  });
  it('is ready when every free question has an answer', () => {
    expect(questionsAnswered([free, pick], {})).toBe(false);
    expect(questionsAnswered([free, pick], { Name: ' Bo ' })).toBe(true);
    expect(questionsAnswered([pick], {})).toBe(true);
    expect(questionsAnswered([], {})).toBe(true);
  });
});

describe('rowProblems', () => {
  it('is quiet for good rows and speaks plainly about bad ones', () => {
    expect(rowProblems('[[2d6]] {{entry: Creature #forest}} {{name: Elvish names}}')).toEqual([]);
    expect(rowProblems('[[2x6]]')).toHaveLength(1);
    expect(rowProblems('{{entry: }}')[0]).toMatch(/kind of entry/);
    expect(rowProblems('{{ask: Culture')[0]).toMatch(/\}\}/);
  });
});

describe('defaultSaveType and entryLink', () => {
  const type = (id: string, key: string) => ({ id, key }) as EntityType;
  it('prefers lore articles, then the first type', () => {
    expect(defaultSaveType([type('a', 'character'), type('b', 'lore_article')])).toBe('b');
    expect(defaultSaveType([type('a', 'character')])).toBe('a');
    expect(defaultSaveType([])).toBe('');
  });
  it('links inside the world', () => {
    expect(entryLink('/w/aerth', 'x1')).toBe('/w/aerth/e/x1');
  });
});

describe('rollerKind', () => {
  const who = (role: string, audience: string, previewing = false, canEdit = false) =>
    rollerKind({ role, audience, previewing, canEdit });
  it('lets the GM and co-GMs roll in their own view', () => {
    expect(who('owner', 'gm', false, true)).toBe('gm');
    expect(who('editor', 'gm', false, true)).toBe('gm');
  });
  it('lets a player roll', () => {
    expect(who('player', 'player')).toBe('player');
  });
  it('does not let readers, commenters or a preview roll', () => {
    expect(who('reader', 'reader')).toBeNull();
    expect(who('commenter', 'reader')).toBeNull();
    // A GM previewing as a player is read-only, however they are looking.
    expect(who('owner', 'player', true, false)).toBeNull();
    expect(who('editor', 'reader', true, false)).toBeNull();
  });
});
