import { describe, expect, it } from 'vitest';
import { kankaToNotes, looksLikeKanka, type KankaFile } from './kanka-import';
import { mapProperties, parseMarkdownNote } from './markdown-import';
import type { FieldDefinition } from './schemas/entity-type';

/* The fixture is laid out as Kanka's export writes it, see __fixtures__/kanka/README.md. */

type Fs = {
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean };
  readFileSync(path: string, encoding: 'utf8'): string;
};
const load = <T>(name: string) => import(name) as Promise<T>;
const { readdirSync, statSync, readFileSync } = await load<Fs>('node:fs');
const { fileURLToPath } = await load<{ fileURLToPath(url: string): string }>('node:url');
const root = fileURLToPath(
  (import.meta as unknown as { url: string }).url.replace(/[^/]*$/, '__fixtures__/kanka'),
);

function readFolder(folder: string, prefix = ''): KankaFile[] {
  return readdirSync(folder).flatMap((name) => {
    const path = `${folder}/${name}`;
    if (statSync(path).isDirectory()) return readFolder(path, `${prefix}${name}/`);
    return name.endsWith('.json')
      ? [{ path: `${prefix}${name}`, content: readFileSync(path, 'utf8') }]
      : [];
  });
}

const files = readFolder(root);
const result = kankaToNotes(files);
const note = (name: string) => {
  const found = result.notes.find((candidate) => candidate.path.endsWith(`/${name}.md`));
  if (!found) throw new Error(`no note called ${name}`);
  return found;
};
const parsed = (name: string) => parseMarkdownNote(note(name).path, note(name).content);

describe('reading a Kanka export', () => {
  it('recognises an export by its info file or its module folders', () => {
    expect(looksLikeKanka(files)).toBe(true);
    expect(looksLikeKanka([{ path: 'info.json', content: '{"kanka_version":"4.2.0"}' }])).toBe(
      true,
    );
    expect(looksLikeKanka([{ path: 'wrap/characters/mira_12.json', content: '{}' }])).toBe(true);
    expect(looksLikeKanka([{ path: 'info.json', content: '{"version":1}' }])).toBe(false);
    expect(looksLikeKanka([{ path: 'data/rows_12.json', content: '{}' }])).toBe(false);
    expect(looksLikeKanka([])).toBe(false);
  });

  it('makes one note per entity, typed by its module, and leaves the rest out', () => {
    expect(result.notes.map((n) => n.path).sort()).toEqual(
      [
        'Campaign/Tides of Vesh.md',
        'Characters/Mira Vey.md',
        'Characters/Odo Karr.md',
        'Families/House Vey.md',
        'Items/Brass compass.md',
        'Locations/The Gilded Eel.md',
        'Locations/Vesh.md',
        'Maps/Vesh harbour.md',
        'Notes/Rules of the tide.md',
        'Organisations/Harbour Guild.md',
        'Quests/Find the lost ledger.md',
        'Races/Tidefolk.md',
        'Bestiary entries/Kraken.md',
      ].sort(),
    );
    const type = (name: string) => /^type: (.*)$/m.exec(note(name).content)![1];
    expect(type('Mira Vey')).toBe('Character');
    expect(type('Vesh')).toBe('Location');
    expect(type('Harbour Guild')).toBe('Faction');
    expect(type('House Vey')).toBe('Faction');
    expect(type('Brass compass')).toBe('Item');
    expect(type('Tidefolk')).toBe('Species');
    expect(type('Find the lost ledger')).toBe('Quest');
    expect(type('Rules of the tide')).toBe('Lore Article');
    // The tag is a tag, the conversation has no home, and settings and gallery are no entries.
    expect(result.notes.some((n) => /Harbour folk|Dockside/.test(n.path))).toBe(false);
  });

  it('turns Kanka mentions into links by name, however they were written', () => {
    const mira = parsed('Mira Vey');
    // [location:5011] in an editor anchor, [organisation:5020|text], [character:5002], [item:5050].
    expect(mira.links).toEqual(
      expect.arrayContaining(['The Gilded Eel', 'Harbour Guild', 'Odo Karr', 'Brass compass']),
    );
    expect(note('Mira Vey').content).toContain('[[Harbour Guild|harbour guild]]');
    expect(note('Brass compass').content).toContain('[[Odo Karr|Odo]]');
    // A mention of something not in the export keeps the words Kanka showed, and no link.
    expect(note('Mira Vey').content).toContain('especially the Pilot');
    expect(note('Mira Vey').content).not.toContain('99999');
    // An icon is dropped, a conversation (left out) keeps its shown words.
    expect(note('Rules of the tide').content).not.toContain('fa-solid');
    expect(note('Rules of the tide').content).toContain('the dockside chat');
  });

  it('reads entry HTML as Markdown: headings, lists, emphasis, links, tables and quotes', () => {
    const mira = note('Mira Vey').content;
    expect(mira).toContain('## Background');
    expect(mira).toContain('*business partners*');
    expect(mira).toContain('& neither will say why');
    expect(mira).toContain('- Never lends money');
    expect(mira).toContain('  - especially the Pilot');
    expect(mira).toContain('[ledger](https://example.com/ledger?a=1&b=2)');
    expect(mira).not.toContain('<');
    expect(mira).not.toContain('ledger.png');
    const rules = note('Rules of the tide').content;
    expect(rules).toContain('- Tide | Effect');
    expect(rules).toContain('- High | Piers are awash');
    expect(rules).toContain('1. No swimming');
    expect(rules).toContain('if tide < 2: hide()');
    expect(note('Odo Karr').content).toContain('> The tide keeps its own books.');
  });

  it('puts the subtype, columns and attributes into properties, and tags, aliases and summary into front-matter', () => {
    const mira = parsed('Mira Vey');
    expect(mira).toMatchObject({
      name: 'Mira Vey',
      typeHint: 'Character',
      aliases: ['The Barkeep'],
      tags: ['Harbour folk'],
      summary: 'Keeps the Eel and the books of the guild.',
    });
    const props = Object.fromEntries(mira.properties);
    expect(props).toMatchObject({
      Age: '41',
      Sex: 'Female',
      Pronouns: 'she/her',
      Hair: 'Grey, in a braid',
      Smuggler: 'Yes',
      Gold: '1200',
    });
    // Words the importer reads as something else (Type, Title) go in the article, not the list.
    expect(props.Type).toBeUndefined();
    expect(props.Title).toBeUndefined();
    expect(note('Mira Vey').content).toContain('- **Type:** NPC');
    expect(note('Mira Vey').content).toContain('- **Title:** Owner of the Gilded Eel');
    expect(parsed('Mira Vey').name).toBe('Mira Vey');

    // The same list fills matching fields of the type it becomes.
    const schema: FieldDefinition[] = [
      { key: 'age', label: 'Age', type: 'text' },
      {
        key: 'location_type',
        label: 'Kind',
        type: 'select',
        options: ['City', 'Building', 'Other'],
      },
    ];
    expect(mapProperties(mira.properties, schema).fields).toEqual({ age: '41' });
    const vesh = mapProperties(parsed('Vesh').properties, schema);
    expect(vesh.fields).toEqual({ location_type: 'City' });
    expect(vesh.rest).toContainEqual(['Population', '12,000']);
    // "Tavern" is not one of the options, so it is listed rather than changed.
    expect(mapProperties(parsed('The Gilded Eel').properties, schema).rest).toContainEqual([
      'Kind',
      'Tavern',
    ]);
  });

  it('lists parents, relations, memberships, families, inventory and the rest as links', () => {
    expect(note('The Gilded Eel').content).toContain('- **Parent location:** [[Vesh]]');
    const mira = note('Mira Vey').content;
    expect(mira).toContain('- **Business partner:** [[Odo Karr]]');
    expect(mira).toContain('- **Owes money to:** [[Odo Karr]]');
    expect(mira).toContain('- **Organisations:** [[Harbour Guild]] (Treasurer)');
    expect(mira).toContain('- **Families:** [[House Vey]]');
    expect(mira).toContain('- **Races:** [[Tidefolk]]');
    expect(mira).toContain('- **Locations:** [[Vesh]]');
    expect(mira).toContain('- **Inventory:** [[Brass compass]], Bar towel ×3');
    expect(mira).toContain('- **Links:** [Her ledger, online](https://example.com/mira/ledger)');
    expect(note('Harbour Guild').content).toContain(
      '- **Members:** [[Mira Vey]] (Treasurer), [[Odo Karr]] (Harbourmaster)',
    );
    expect(note('House Vey').content).toContain('- **Members:** [[Mira Vey]]');
    expect(note('Brass compass').content).toContain('- **Creators:** [[Odo Karr]]');
    expect(note('Find the lost ledger').content).toContain('- **Instigator:** [[Mira Vey]]');
    expect(note('Find the lost ledger').content).toContain(
      '- **Elements:** [[Odo Karr]] (Witness), A bribe of ten crowns (Cost)',
    );
    // Links in the list count as links of the note.
    expect(parsed('Harbour Guild').links).toEqual(
      expect.arrayContaining(['Mira Vey', 'Odo Karr', 'Vesh']),
    );
  });

  it('keeps traits, long attributes and posts as sections of the article, and drops empty sections', () => {
    const mira = note('Mira Vey').content;
    expect(mira).toContain('## Appearance\n\n- **Hair:** Grey, tied back.');
    expect(mira).toContain('## Personality\n\n- **Temper:** Patient until she is not.');
    expect(mira).toContain('## Last known plan\n\nLeave on the next tide.');
    expect(mira).toContain('## Rumours\n\nThey say Mira once sailed with [[Odo Karr|Odo]].');
    expect(mira).toContain('## GM notes');
    // A heading with nothing under it (an attribute section) is not written.
    expect(mira).not.toContain('## Secrets');
  });

  it('marks what was private, and says what could not come across', () => {
    expect(note('Odo Karr').content).toContain('Private in Kanka: Yes');
    expect(note('Mira Vey').content).not.toContain('Private in Kanka');
    const all = result.warnings.join('\n');
    expect(all).toContain('with no pins, layers, eras, months or dates: maps (1)');
    expect(all).toContain('conversations (1)');
    expect(all).toContain('Modules of your own (Bestiary entries) came in as lore articles');
    expect(all).toContain(
      'Pictures are not brought in (2 entries had a portrait, header or file, and 1 sat inside text)',
    );
    expect(all).toContain('Calendar dates (reminders) were left out: 1');
    expect(all).toContain('1 entry has a Kanka status');
    expect(all).toContain('the description of 1 of them was left out');
    expect(all).toContain('1 private entry and 1 limited post');
    expect(all).toMatch(/\d+ links? points? at something that is not in this export/);
  });

  it('reads an older export, where the row holds the entry and the parent', () => {
    const old = kankaToNotes([
      {
        path: 'locations/hill_21.json',
        content: JSON.stringify({
          id: 21,
          name: 'Hill',
          type: 'Hill',
          entry: '<p>High.</p>',
          location_id: null,
        }),
      },
      {
        path: 'locations/fort_22.json',
        content: JSON.stringify({
          id: 22,
          name: 'Fort',
          type: 'Fort',
          entry: '<p>On the hill.</p>',
          location_id: 21,
        }),
      },
      {
        path: 'characters/ann_5.json',
        content: JSON.stringify({
          id: 5,
          name: 'Ann',
          entry: '<p>Lives at the fort.</p>',
          location_id: 22,
          is_dead: 1,
        }),
      },
    ]);
    const fort = old.notes.find((n) => n.path === 'Locations/Fort.md')!;
    expect(fort.content).toContain('- **Parent location:** [[Hill]]');
    expect(fort.content).toContain('Kind: Fort');
    const ann = old.notes.find((n) => n.path === 'Characters/Ann.md')!;
    expect(ann.content).toContain('- **Locations:** [[Fort]]');
    expect(ann.content).toContain('Life status: Dead');
    expect(ann.content).toContain('Lives at the fort.');
  });

  it('renames a name that two modules share, skips unreadable files, and copes with a wrapper folder', () => {
    const entity = (id: number, name: string) =>
      JSON.stringify({ id, name, entity: { id: id + 1000, name, entry: `<p>${name}</p>` } });
    const out = kankaToNotes([
      { path: 'Export/info.json', content: '{"kanka_version":"4"}' },
      { path: 'Export/characters/vesh_1.json', content: '﻿' + entity(1, 'Vesh') },
      { path: 'Export/locations/vesh_2.json', content: entity(2, 'Vesh') },
      { path: 'Export/notes/broken_3.json', content: '{not json' },
    ]);
    expect(out.notes.map((n) => n.path)).toEqual([
      'Characters/Vesh.md',
      'Locations/Vesh (Location).md',
    ]);
    expect(out.warnings.join('\n')).toContain('1 name was used twice');
    expect(out.warnings.join('\n')).toContain('1 file in the export could not be read');
    expect(kankaToNotes([]).notes).toEqual([]);
  });
});
