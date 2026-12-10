import { describe, expect, it } from 'vitest';
import { nextImportBatch, type ManuscriptImportNodeInput } from './manuscript-import';
import {
  groupToNotes,
  parseXml,
  planToImportNodes,
  readScrivener,
  ScrivenerError,
  withNotes,
  type ScrivenerFile,
  type ScrivenerProject,
} from './scrivener-import';
import { parseMarkdownNote } from './markdown-import';

/* The fixtures are real projects, see __fixtures__/scrivener/README.md. */

type Fs = {
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean };
  readFileSync(path: string, encoding: 'utf8'): string;
};
const load = <T>(name: string) => import(name) as Promise<T>;
const { readdirSync, statSync, readFileSync } = await load<Fs>('node:fs');
const { fileURLToPath } = await load<{ fileURLToPath(url: string): string }>('node:url');
const root = fileURLToPath(
  (import.meta as unknown as { url: string }).url.replace(/[^/]*$/, '__fixtures__/scrivener'),
);

function walk(dir: string, prefix: string, out: ScrivenerFile[]) {
  for (const name of readdirSync(dir)) {
    const path = `${dir}/${name}`;
    if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`, out);
    else if (/\.(scrivx|rtf|txt|styles|xml)$/i.test(name)) {
      out.push({ path: `${prefix}${name}`, text: readFileSync(path, 'utf8') });
    }
  }
}
const fixture = (name: string): ScrivenerFile[] => {
  const files: ScrivenerFile[] = [];
  walk(`${root}/${name}`, `${name}/`, files);
  return files;
};

const rtf = (text: string) => `{\\rtf1\\ansi\\ansicpg1252 ${text}}`;

/** A small project made by hand, in Scrivener 3's layout. */
function project(binder: string, docs: Record<string, string> = {}, extra = ''): ScrivenerFile[] {
  const files: ScrivenerFile[] = [
    {
      path: 'Book.scriv/Book.scrivx',
      text: `<?xml version="1.0"?><ScrivenerProject Version="2.0"><Binder>${binder}</Binder>${extra}</ScrivenerProject>`,
    },
  ];
  for (const [path, text] of Object.entries(docs)) {
    files.push({ path: `Book.scriv/Files/Data/${path}`, text });
  }
  return files;
}
const item = (uuid: string, type: string, title: string, children = '', meta = '') =>
  `<BinderItem UUID="${uuid}" Type="${type}"><Title>${title}</Title>${
    meta ? `<MetaData>${meta}</MetaData>` : ''
  }${children ? `<Children>${children}</Children>` : ''}</BinderItem>`;
const doc = (uuid: string, title: string, meta = '', kids = '') =>
  item(uuid, 'Text', title, kids, meta);
const text = (uuid: string, body: string) => ({ [`${uuid}/content.rtf`]: rtf(body) });

const titles = (p: ScrivenerProject) =>
  p.manuscript?.nodes.map((node) => `${node.kind}:${node.title}`) ?? [];

describe('parseXml', () => {
  it('reads elements, attributes, text and entities, and ignores comments and DOCTYPEs', () => {
    const root = parseXml(
      '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "boom">]><!-- c --><a x="1 &amp; 2"><b>Tom &amp; Jerry &#233; &lt;3</b><c/><![CDATA[<raw>]]></a>',
    );
    const a = root.children[0]!;
    expect(a.attrs.x).toBe('1 & 2');
    expect(a.children[0]!.text).toBe('Tom & Jerry é <3');
    expect(a.children[1]!.name).toBe('c');
    expect(a.text).toBe('<raw>');
  });

  it('does not expand entities declared in a DOCTYPE', () => {
    const root = parseXml('<!DOCTYPE x [<!ENTITY a "boom boom">]><r>&a;</r>');
    expect(root.children[0]!.text).toBe('&a;');
  });

  it('survives broken markup and refuses absurd nesting', () => {
    expect(() => parseXml('<a><b></a></b><c')).not.toThrow();
    expect(() => parseXml('<a x="unclosed><b/>')).not.toThrow();
    expect(() => parseXml('<a>'.repeat(5000))).toThrow(ScrivenerError);
  });
});

describe('readScrivener: real projects', () => {
  it('reads a Scrivener 3 short story: scenes under the Manuscript folder', () => {
    const result = readScrivener(fixture('Corn.scriv'));
    expect(result.version).toBe(3);
    expect(result.name).toBe('Corn');
    const plan = result.manuscript!;
    expect(plan.bookTitle).toBe('Corn');
    // Scenes with no chapter above them are put in one chapter, named for the folder.
    expect(titles(result)).toEqual([
      'chapter:Manuscript',
      'scene:Opening',
      'scene:Shelly & Marcus setup',
      'scene:Shelly & Corn meet',
      'scene:S&C Falling',
      'scene:S&C Getting intimate',
      "scene:Daddy's letter arrives",
      "scene:Shelly's house, Corn vs Kelly",
      'scene:Motel confrontation',
      'scene:Closing',
    ]);
    expect(plan.scenes).toBe(9);
    expect(plan.chapters).toBe(1);
    expect(plan.words).toBeGreaterThan(2000);
    const opening = plan.nodes.find((node) => node.title === 'Opening')!;
    expect(opening.body?.content?.length).toBe(4);
    expect(JSON.stringify(opening.body)).toContain('Corn Henks');
  });

  it('leaves the Trash, the research PDF and the empty template folders out, and says so', () => {
    const result = readScrivener(fixture('Corn.scriv'));
    expect(result.skipped.trash).toBe(7);
    expect(result.skipped.pdfs).toBe(1);
    expect(JSON.stringify(result.manuscript)).not.toContain('To Quiet Her');
    // Folders called Characters and Places hold nothing in this project, so they make no group.
    expect(result.groups.map((group) => group.title)).toEqual([
      'Notes',
      'Template Sheets',
      'Documents outside any folder',
    ]);
    expect(result.groups.every((group) => group.suggestedTypeKey === '')).toBe(true);
  });

  it('keeps a document that has no title, naming it from its text', () => {
    const result = readScrivener(fixture('Crit 2.scriv'));
    expect(result.manuscript!.nodes[1]!.title).toMatch(/^Blood was coming from her lip/);
    expect(result.manuscript!.nodes[1]!.title.length).toBeLessThanOrEqual(64);
  });

  it('reads Scrivener 2 (Files/Docs): synopsis, nested folders, labels and statuses', () => {
    const result = readScrivener(fixture('paperStarter.scriv'));
    expect(result.version).toBe(2);
    const plan = result.manuscript!;
    // "Readme" is a document with documents under it: a chapter whose own text is its first scene.
    expect(titles(result)).toEqual([
      'chapter:Draft',
      'scene:meta-data',
      'chapter:Readme',
      'scene:Readme',
      'scene:About this Scrivener template',
      'chapter:Draft 2',
      'scene:Abstract',
      'scene:Introduction',
      'scene:The Problem',
      'scene:My Idea',
      'scene:The Bloody Details',
      'scene:Related work',
      'scene:Conclusions and further work',
    ]);
    const abstract = plan.nodes.find((node) => node.title === 'Abstract')!;
    expect(abstract.summary).toMatch(/^4 sentences/);
    // A scene with only a synopsis (no text file in Scrivener 2) is kept.
    const problem = plan.nodes.find((node) => node.title === 'The Problem')!;
    expect(problem.body).toBeNull();
    expect(problem.summary).not.toBe('');
    // The template's documents outside the Draft come as one group, with labels as tags.
    const group = result.groups[0]!;
    expect(group.title).toBe('Documents outside any folder');
    expect(group.docs).toHaveLength(15);
    const encodings = group.docs.find((entry) => entry.title === 'Proprietary encodings')!;
    expect(encodings.tags).toEqual(['Initial thoughts', 'Under construction']);
    const nested = group.docs.find((entry) => entry.title === '-ise/ -ize')!;
    expect(nested.folder).toBe('MMD cheat sheet / Proper English');
  });

  it('makes Markdown notes with front-matter the entry importer reads', () => {
    const result = readScrivener(fixture('paperStarter.scriv'));
    const notes = groupToNotes(result.groups[0]!, 'lore_article');
    expect(notes).toHaveLength(15);
    const encodings = notes.find((note) => note.path.endsWith('/Proprietary encodings.md'))!;
    const parsed = parseMarkdownNote(encodings.path, encodings.content);
    expect(parsed.name).toBe('Proprietary encodings');
    expect(parsed.typeHint).toBe('lore_article');
    expect(parsed.tags).toEqual(['Initial thoughts', 'Under construction']);
    expect(parsed.body).not.toBeNull();
  });
});

describe('readScrivener: how the binder becomes parts, chapters and scenes', () => {
  const draft = (children: string) => item('D', 'DraftFolder', 'Draft', children);

  it('makes parts of folders that hold folders, and chapters of folders that hold documents', () => {
    const files = project(
      draft(
        item(
          'P1',
          'Folder',
          'Part One',
          item('C1', 'Folder', 'Arrival', doc('S1', 'Docks') + doc('S2', 'Market')) +
            item('C2', 'Folder', 'Departure', doc('S3', 'Gate')),
        ) +
          item('C3', 'Folder', 'Interlude', doc('S4', 'Quiet')) +
          doc('S5', 'A loose scene'),
      ),
      {
        ...text('S1', 'Docks text.'),
        ...text('S2', 'Market text.'),
        ...text('S3', 'Gate text.'),
        ...text('S4', 'Quiet text.'),
        ...text('S5', 'Loose text.'),
      },
    );
    const result = readScrivener(files);
    expect(titles(result)).toEqual([
      'part:Part One',
      'chapter:Arrival',
      'scene:Docks',
      'scene:Market',
      'chapter:Departure',
      'scene:Gate',
      'chapter:Interlude',
      'scene:Quiet',
      'chapter:Draft',
      'scene:A loose scene',
    ]);
    const nodes = result.manuscript!.nodes;
    expect(nodes.map((node) => node.parent)).toEqual([-1, 0, 1, 1, 0, 4, -1, 6, -1, 8]);
    expect(result.manuscript).toMatchObject({ parts: 1, chapters: 4, scenes: 5, flattened: 0 });
  });

  it('puts documents that sit loose in a part into a chapter of their own', () => {
    const files = project(
      draft(
        item(
          'P1',
          'Folder',
          'Part One',
          item('C1', 'Folder', 'Arrival', doc('S1', 'Docks')) + doc('S2', 'Stray'),
        ),
      ),
      { ...text('S1', 'a'), ...text('S2', 'b') },
    );
    expect(titles(readScrivener(files))).toEqual([
      'part:Part One',
      'chapter:Arrival',
      'scene:Docks',
      'chapter:Scenes',
      'scene:Stray',
    ]);
  });

  it('flattens folders nested deeper than a chapter into scenes named for them', () => {
    const files = project(
      draft(
        item(
          'P1',
          'Folder',
          'Part One',
          item(
            'C1',
            'Folder',
            'Arrival',
            doc('S1', 'Docks') +
              item('F1', 'Folder', 'Market day', doc('S2', 'Stalls') + doc('S3', 'Thief')),
          ),
        ),
      ),
      { ...text('S1', 'a'), ...text('S2', 'b'), ...text('S3', 'c') },
    );
    const result = readScrivener(files);
    expect(titles(result)).toEqual([
      'part:Part One',
      'chapter:Arrival',
      'scene:Docks',
      'scene:Market day: Stalls',
      'scene:Market day: Thief',
    ]);
    expect(result.manuscript!.flattened).toBe(2);
  });

  it('turns a document with documents under it into a chapter that opens with its own text', () => {
    const files = project(
      draft(doc('C1', 'Chapter One', '', doc('S1', 'First') + doc('S2', 'Second'))),
      { ...text('C1', 'Opening words.'), ...text('S1', 'a'), ...text('S2', 'b') },
    );
    expect(titles(readScrivener(files))).toEqual([
      'chapter:Chapter One',
      'scene:Chapter One',
      'scene:First',
      'scene:Second',
    ]);
  });

  it('leaves out empty documents and folders with nothing in them, and counts them', () => {
    const files = project(
      draft(
        item('C1', 'Folder', 'Empty chapter', doc('S1', 'Blank')) +
          item('C2', 'Folder', 'Real', doc('S2', 'Words') + doc('S3', 'Also blank')) +
          item('C3', 'Folder', 'Nothing at all'),
      ),
      { ...text('S2', 'Some words here.'), ...text('S3', '\\par') },
    );
    const result = readScrivener(files);
    expect(titles(result)).toEqual(['chapter:Real', 'scene:Words']);
    expect(result.skipped.empty).toBe(2);
    expect(result.skipped.emptyFolders).toBe(2);
  });

  it('keeps the order of the binder', () => {
    const ids = ['A', 'B', 'C', 'D'];
    const files = project(
      draft(item('C1', 'Folder', 'Ch', ids.map((id) => doc(id, `Scene ${id}`)).join(''))),
      Object.assign({}, ...ids.map((id) => text(id, `Text ${id}`))),
    );
    expect(titles(readScrivener(files)).slice(1)).toEqual(ids.map((id) => `scene:Scene ${id}`));
  });

  it('reports a project with no Draft folder, or with only empty documents', () => {
    expect(
      readScrivener(project(doc('S1', 'Only research'), text('S1', 'x'))).warnings.join(' '),
    ).toContain('no Draft');
    const empty = readScrivener(project(draft(doc('S1', 'Blank'))));
    expect(empty.manuscript).toBeNull();
    expect(empty.warnings.join(' ')).toContain('no text');
  });

  it('counts pictures, PDFs and web pages left out of the manuscript', () => {
    const files = project(
      draft(
        item(
          'C1',
          'Folder',
          'Ch',
          doc('S1', 'Words') +
            item('I1', 'Image', 'Map') +
            item('I2', 'PDF', 'Doc') +
            item('I3', 'WebPage', 'Site'),
        ),
      ),
      text('S1', 'Words'),
    );
    expect(readScrivener(files).skipped).toMatchObject({ pictures: 1, pdfs: 1, webPages: 1 });
  });
});

describe('readScrivener: notes, synopsis and the rest of the binder', () => {
  const binder =
    item('D', 'DraftFolder', 'Draft', item('C1', 'Folder', 'One', doc('S1', 'Scene'))) +
    item(
      'R',
      'ResearchFolder',
      'Research',
      doc('R1', 'Salt tax') + item('I1', 'Image', 'Picture') + item('I2', 'PDF', 'Scan'),
    ) +
    item(
      'H1',
      'Folder',
      'Characters',
      doc('K1', 'Mira Vey', '<LabelID>1</LabelID><StatusID>2</StatusID>'),
    ) +
    item('H2', 'Folder', 'Places', item('H3', 'Folder', 'Cities', doc('K2', 'Vesh'))) +
    item('H4', 'Folder', 'Odds and ends', doc('K3', 'Scrap')) +
    item('T', 'TrashFolder', 'Trash', doc('X1', 'Dropped') + doc('X2', 'Also dropped')) +
    item('TT', 'TemplateFolder', 'Templates', doc('X3', 'A sheet'));
  const settings =
    '<LabelSettings><Labels><Label ID="-1">No Label</Label><Label ID="1">Hero</Label></Labels></LabelSettings><StatusSettings><StatusItems><Status ID="-1">No Status</Status><Status ID="2">Draft</Status></StatusItems></StatusSettings>';
  const files = project(
    binder,
    {
      ...text('S1', 'Scene text.'),
      'S1/synopsis.txt': 'She\narrives\tat   the docks.',
      'S1/notes.rtf': rtf('Check the tide tables.'),
      ...text('R1', 'Raised three times.'),
      ...text('K1', 'A tavern keeper.'),
      'K1/synopsis.txt': 'Runs the Eel.',
      ...text('K2', 'A harbour city.'),
      ...text('K3', 'Misc.'),
      ...text('X1', 'trash text'),
    },
    settings,
  );
  const result = readScrivener(files);

  it('puts the synopsis in the scene summary, whitespace tidied', () => {
    expect(result.manuscript!.nodes[1]!.summary).toBe('She arrives at the docks.');
  });

  it('keeps a notes page in a block only the GM sees, at the end of the scene', () => {
    const body = result.manuscript!.nodes[1]!.body!;
    const content = body.content as { type: string; content?: { type: string }[] }[];
    expect(content.map((block) => block.type)).toEqual(['paragraph', 'secretBlock']);
    expect(JSON.stringify(content[1])).toContain('Notes from Scrivener');
    expect(JSON.stringify(content[1])).toContain('Check the tide tables.');
    expect(result.skipped.scenesWithNotes).toBe(1);
  });

  it('groups what is outside the Draft: research, Characters, Places, other folders', () => {
    expect(
      result.groups.map((group) => [
        group.title,
        group.kind,
        group.suggestedTypeKey,
        group.docs.length,
      ]),
    ).toEqual([
      ['Research', 'research', 'lore_article', 1],
      ['Characters', 'characters', 'character', 1],
      ['Places', 'places', 'location', 1],
      ['Odds and ends', 'other', '', 1],
    ]);
    expect(result.groups[2]!.docs[0]!.folder).toBe('Cities');
  });

  it('turns labels, statuses and keywords into tags, and skips the defaults', () => {
    expect(result.groups[1]!.docs[0]!.tags).toEqual(['Hero', 'Draft']);
    expect(result.groups[1]!.docs[0]!.summary).toBe('Runs the Eel.');
  });

  it('never reads the Trash or the templates, and counts them', () => {
    expect(JSON.stringify(result)).not.toContain('trash text');
    expect(result.skipped.trash).toBe(2);
    expect(result.skipped.templates).toBe(1);
  });

  it('counts the pictures and PDFs in research', () => {
    expect(result.skipped).toMatchObject({ pictures: 1, pdfs: 1 });
  });

  it('makes notes for a group with the chosen type, summary, tags and unique names', () => {
    const group = {
      ...result.groups[1]!,
      docs: [result.groups[1]!.docs[0]!, result.groups[1]!.docs[0]!],
    };
    const notes = groupToNotes(group, 'character');
    expect(notes.map((note) => note.path)).toEqual([
      'character/Mira Vey.md',
      'character/Mira Vey (2).md',
    ]);
    const parsed = parseMarkdownNote(notes[0]!.path, notes[0]!.content);
    expect(parsed).toMatchObject({
      name: 'Mira Vey',
      typeHint: 'character',
      summary: 'Runs the Eel.',
      tags: ['Hero', 'Draft'],
    });
  });

  it('puts an entry’s notes page under a heading in its article', () => {
    const withNotesDoc = {
      ...result.groups[0]!,
      docs: [{ ...result.groups[0]!.docs[0]!, notes: result.manuscript!.nodes[1]!.body }],
    };
    expect(groupToNotes(withNotesDoc, 'lore_article')[0]!.content).toContain(
      '## Notes from Scrivener',
    );
  });
});

describe('readScrivener: what it refuses', () => {
  it('says what to do about a Scrivener 1 project', () => {
    const error = (() => {
      try {
        readScrivener([{ path: 'Old.scriv/binder.scrivproj', text: '<x/>' }]);
      } catch (e) {
        return e as Error;
      }
    })();
    expect(error).toBeInstanceOf(ScrivenerError);
    expect(error!.message).toContain('Scrivener 1');
  });

  it('says so when there is no project in the upload', () => {
    expect(() => readScrivener([{ path: 'notes.txt', text: 'x' }])).toThrow(/No Scrivener project/);
    expect(() => readScrivener([])).toThrow(ScrivenerError);
  });

  it('refuses a .scrivx that has no binder', () => {
    expect(() =>
      readScrivener([{ path: 'A.scriv/A.scrivx', text: '<ScrivenerProject/>' }]),
    ).toThrow(/no binder/);
  });

  it('works wherever the project folder sits in the zip, and takes the shallowest .scrivx', () => {
    const files = project(
      item('D', 'DraftFolder', 'Draft', item('C', 'Folder', 'Ch', doc('S', 'Scene'))),
      text('S', 'Words'),
    );
    const nested = files.map((file) => ({ ...file, path: `Backup/${file.path}` }));
    const deeper: ScrivenerFile = {
      path: 'Backup/Book.scriv/Files/Workflow.scrivx',
      text: '<ScrivenerProject><Binder/></ScrivenerProject>',
    };
    expect(readScrivener([deeper, ...nested]).manuscript?.scenes).toBe(1);
    const bare = files.map((file) => ({ ...file, path: file.path.replace('Book.scriv/', '') }));
    expect(readScrivener(bare).manuscript?.scenes).toBe(1);
  });

  it('finds files whatever the case of the UUID folder, as Mac and Windows differ', () => {
    const files = project(
      item('ab12', 'DraftFolder', 'Draft', item('c', 'Folder', 'Ch', doc('AB12-CD', 'Scene'))),
      { 'ab12-cd/content.rtf': rtf('Words in lower case.') },
    );
    expect(readScrivener(files).manuscript?.scenes).toBe(1);
  });

  it('refuses a project nested impossibly deep instead of overflowing', () => {
    const deep = '<BinderItem Type="Folder"><Children>'.repeat(5000);
    expect(() => readScrivener(project(deep))).toThrow(ScrivenerError);
  });

  it('stops reading at the document limit instead of running away', () => {
    const many = Array.from({ length: 120 }, (_, i) => doc(`U${i}`, `S${i}`)).join('');
    const result = readScrivener(
      project(
        item('D', 'DraftFolder', 'Draft', item('C', 'Folder', 'Ch', many)),
        Object.fromEntries(
          Array.from({ length: 120 }, (_, i) => [`U${i}/content.rtf`, rtf(`Scene ${i}`)]),
        ),
      ),
    );
    expect(result.manuscript?.scenes).toBe(120);
  });
});

describe('withNotes, planToImportNodes and batching', () => {
  it('leaves a body alone when there is no side material', () => {
    const body = { type: 'doc' as const, content: [] };
    expect(withNotes(body, [])).toBe(body);
  });

  it('puts the annotations and footnotes in the same secret block', () => {
    const body = withNotes({ type: 'doc', content: [{ type: 'paragraph' }] }, [
      { heading: 'Annotations from the text', list: ['check this'] },
      { heading: 'Footnotes', list: ['a source'] },
    ]);
    const blocks = body!.content as { type: string }[];
    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'secretBlock']);
    expect(JSON.stringify(blocks[1])).toContain('check this');
  });

  it('lists the book first, parents by position, and lets the reader rename the book', () => {
    const result = readScrivener(fixture('paperStarter.scriv'));
    const nodes = planToImportNodes(result.manuscript!, '  My   Paper ');
    expect(nodes[0]).toMatchObject({ kind: 'book', title: 'My Paper', parentIndex: null });
    expect(nodes[1]).toMatchObject({ kind: 'chapter', parentIndex: 0 });
    expect(nodes[2]).toMatchObject({ kind: 'scene', parentIndex: 1 });
    for (const [index, node] of nodes.entries()) {
      if (index > 0) expect(node.parentIndex!).toBeLessThan(index);
      if (node.kind !== 'scene') expect(node.body).toBeNull();
    }
  });

  it('batches nodes so each request is small, naming parents by position or by ID', () => {
    const nodes: ManuscriptImportNodeInput[] = [
      { kind: 'book', title: 'B', parentIndex: null },
      { kind: 'chapter', title: 'C', parentIndex: 0 },
      ...Array.from({ length: 5 }, (_, i): ManuscriptImportNodeInput => ({
        kind: 'scene',
        title: `S${i}`,
        parentIndex: 1,
        body: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(1000) }] }],
        },
      })),
    ];
    const first = nextImportBatch(nodes, 0, [], 2800);
    expect(first.nodes.map((node) => node.title)).toEqual(['B', 'C', 'S0']);
    expect(first.nodes[2]).toMatchObject({ parentIndex: 1, parentId: null });
    const second = nextImportBatch(nodes, first.end, ['id-b', 'id-c', 'id-s0'], 2800);
    expect(second.nodes.map((node) => node.title)).toEqual(['S1', 'S2']);
    expect(second.nodes[0]).toMatchObject({ parentIndex: null, parentId: 'id-c' });
    // However small the limit, every batch takes at least one node, so it always finishes.
    const all = [];
    let at = 0;
    const ids: string[] = [];
    while (at < nodes.length) {
      const batch = nextImportBatch(nodes, at, ids, 1);
      all.push(batch.nodes.length);
      for (let k = 0; k < batch.nodes.length; k++) ids.push(`id${at + k}`);
      at = batch.end;
    }
    expect(all.every((count) => count === 1)).toBe(true);
  });
});
