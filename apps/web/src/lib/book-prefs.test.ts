import { describe, expect, it } from 'vitest';
import { defaultBookChoices, parseBookChoices } from './book-prefs';

const ID = '6f1f8f0e-9d3a-4a40-8a3e-0c9a5b8f2b11';

describe('remembered book choices', () => {
  it('starts from the world name and the rulebook style', () => {
    const choices = defaultBookChoices('Aerth');
    expect(choices).toMatchObject({
      title: 'Aerth',
      style: 'rulebook',
      audience: 'gm',
      groupByType: true,
    });
    expect(choices.entryIds).toEqual([]);
    expect(parseBookChoices(null, 'Aerth')).toEqual(choices);
  });

  it('reads what was saved', () => {
    const saved = JSON.stringify({
      title: 'My book',
      style: 'plain',
      audience: 'player',
      paper: 'letter',
      entryIds: [ID],
      licences: { srd52: true, copyrightLine: 'Me' },
    });
    const choices = parseBookChoices(saved, 'Aerth');
    expect(choices).toMatchObject({
      title: 'My book',
      style: 'plain',
      audience: 'player',
      paper: 'letter',
    });
    expect(choices.entryIds).toEqual([ID]);
    expect(choices.licences.srd52).toBe(true);
    expect(choices.licences.copyrightLine).toBe('Me');
    // What was not saved keeps its default.
    expect(choices.groupByType).toBe(true);
  });

  it('falls back to the defaults for anything unreadable', () => {
    const defaults = defaultBookChoices('Aerth');
    expect(parseBookChoices('not json', 'Aerth')).toEqual(defaults);
    expect(parseBookChoices('{"style":"comic"}', 'Aerth')).toEqual(defaults);
    expect(parseBookChoices('{"entryIds":["nope"]}', 'Aerth')).toEqual(defaults);
    expect(parseBookChoices('[]', 'Aerth')).toEqual(defaults);
  });
});
