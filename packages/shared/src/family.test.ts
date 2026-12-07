import { describe, expect, it } from 'vitest';
import {
  FAMILY_NODE_H,
  FAMILY_NODE_W,
  deriveKin,
  extendedKinIds,
  kinRoles,
  layoutFamily,
  siblingsOfPerson,
  type FamilyLinks,
  type FamilyPerson,
} from './family';

const people = (...names: string[]): FamilyPerson[] => names.map((name) => ({ id: name, name }));
const links = (parts: Partial<FamilyLinks> = {}): FamilyLinks => ({
  parentOf: [],
  spouses: [],
  siblings: [],
  ...parts,
});
const p = (parentId: string, childId: string) => ({ parentId, childId });

/**
 *  Grandpa = Grandma
 *        |
 *   Dad = Mum    Aunt
 *      |  \
 *    Kid  Sib
 *      |
 *    Grandkid
 */
const family = () => ({
  folks: people('Grandpa', 'Grandma', 'Dad', 'Mum', 'Aunt', 'Kid', 'Sib', 'Grandkid'),
  links: links({
    parentOf: [
      p('Grandpa', 'Dad'),
      p('Grandma', 'Dad'),
      p('Grandpa', 'Aunt'),
      p('Grandma', 'Aunt'),
      p('Dad', 'Kid'),
      p('Mum', 'Kid'),
      p('Dad', 'Sib'),
      p('Mum', 'Sib'),
      p('Kid', 'Grandkid'),
    ],
    spouses: [
      ['Grandpa', 'Grandma'],
      ['Dad', 'Mum'],
    ],
    siblings: [
      ['Kid', 'Sib'],
      ['Dad', 'Aunt'],
    ],
  }),
});

const at = (layout: ReturnType<typeof layoutFamily>) => new Map(layout.nodes.map((n) => [n.id, n]));

describe('layoutFamily', () => {
  it('puts each generation on its own row, parents above children', () => {
    const { folks, links: l } = family();
    const nodes = at(layoutFamily('Kid', folks, l));
    const gen = (id: string) => nodes.get(id)!.generation;
    expect([gen('Grandpa'), gen('Grandma')]).toEqual([0, 0]);
    expect([gen('Dad'), gen('Mum'), gen('Aunt')]).toEqual([1, 1, 1]);
    expect([gen('Kid'), gen('Sib')]).toEqual([2, 2]);
    expect(gen('Grandkid')).toBe(3);
    expect(nodes.get('Grandpa')!.y).toBeLessThan(nodes.get('Dad')!.y);
    expect(nodes.get('Dad')!.y).toBeLessThan(nodes.get('Kid')!.y);
    // Same generation, same height.
    expect(nodes.get('Kid')!.y).toBe(nodes.get('Sib')!.y);
  });

  it('gives the same rows whichever person it is centred on', () => {
    const { folks, links: l } = family();
    const fromKid = at(layoutFamily('Kid', folks, l));
    const fromGrandpa = at(layoutFamily('Grandpa', folks, l));
    for (const id of ['Dad', 'Kid', 'Grandkid']) {
      expect(fromGrandpa.get(id)!.generation).toBe(fromKid.get(id)!.generation);
    }
  });

  it('keeps couples side by side', () => {
    const { folks, links: l } = family();
    const layout = layoutFamily('Kid', folks, l);
    const nodes = at(layout);
    for (const [a, b] of [
      ['Grandpa', 'Grandma'],
      ['Dad', 'Mum'],
    ] as const) {
      const gap = Math.abs(nodes.get(a)!.x - nodes.get(b)!.x);
      expect(gap).toBeLessThan(FAMILY_NODE_W + 30);
      expect(gap).toBeGreaterThanOrEqual(FAMILY_NODE_W);
    }
    expect(layout.couples).toHaveLength(2);
  });

  it('never overlaps two people on a row', () => {
    const { folks, links: l } = family();
    const layout = layoutFamily('Kid', folks, l);
    for (const a of layout.nodes) {
      for (const b of layout.nodes) {
        if (a.id >= b.id || a.generation !== b.generation) continue;
        expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(FAMILY_NODE_W);
      }
    }
  });

  it('centres children under their parents', () => {
    const { folks, links: l } = family();
    const nodes = at(layoutFamily('Kid', folks, l));
    const parents = (nodes.get('Dad')!.x + nodes.get('Mum')!.x) / 2;
    const kids = (nodes.get('Kid')!.x + nodes.get('Sib')!.x) / 2;
    expect(Math.abs(parents - kids)).toBeLessThan(FAMILY_NODE_W);
  });

  it('puts everyone inside the reported size', () => {
    const { folks, links: l } = family();
    const layout = layoutFamily('Kid', folks, l);
    for (const n of layout.nodes) {
      expect(n.x - FAMILY_NODE_W / 2).toBeGreaterThanOrEqual(0);
      expect(n.x + FAMILY_NODE_W / 2).toBeLessThanOrEqual(layout.width);
      expect(n.y - FAMILY_NODE_H / 2).toBeGreaterThanOrEqual(0);
      expect(n.y + FAMILY_NODE_H / 2).toBeLessThanOrEqual(layout.height);
    }
  });

  it('is deterministic', () => {
    const { folks, links: l } = family();
    expect(layoutFamily('Kid', folks, l)).toEqual(layoutFamily('Kid', folks, l));
  });

  it('draws a sibling line only where the siblings share no parent in the picture', () => {
    const { folks, links: l } = family();
    const layout = layoutFamily('Kid', folks, l);
    // Kid and Sib share Dad and Mum; Dad and Aunt share Grandpa and Grandma. No lines needed.
    expect(layout.siblingLinks).toEqual([]);
    const orphans = layoutFamily('A', people('A', 'B'), links({ siblings: [['A', 'B']] }));
    expect(orphans.siblingLinks).toEqual([{ a: 'A', b: 'B' }]);
  });

  it('places a spouse who married in, with no parents of their own', () => {
    const layout = layoutFamily(
      'Dad',
      people('Dad', 'Mum', 'Kid'),
      links({
        parentOf: [p('Dad', 'Kid'), p('Mum', 'Kid')],
        spouses: [['Dad', 'Mum']],
      }),
    );
    const nodes = at(layout);
    expect(nodes.get('Dad')!.generation).toBe(nodes.get('Mum')!.generation);
    expect(nodes.get('Kid')!.generation).toBe(nodes.get('Dad')!.generation + 1);
  });

  it('handles several spouses in a row', () => {
    const layout = layoutFamily(
      'A',
      people('A', 'B', 'C'),
      links({
        spouses: [
          ['A', 'B'],
          ['A', 'C'],
        ],
      }),
    );
    expect(layout.couples).toHaveLength(2);
    const xs = layout.nodes.map((n) => n.x).sort((a, b) => a - b);
    expect(xs[1]! - xs[0]!).toBeGreaterThanOrEqual(FAMILY_NODE_W);
    expect(xs[2]! - xs[1]!).toBeGreaterThanOrEqual(FAMILY_NODE_W);
  });

  it('survives a loop of parents, a person who is their own parent and links to strangers', () => {
    const layout = layoutFamily(
      'A',
      people('A', 'B', 'C'),
      links({
        parentOf: [p('A', 'B'), p('B', 'C'), p('C', 'A'), p('A', 'A'), p('A', 'Nobody')],
        spouses: [
          ['A', 'A'],
          ['A', 'Nobody'],
        ],
        siblings: [['B', 'Nobody']],
      }),
    );
    expect(layout.nodes).toHaveLength(3);
    for (const n of layout.nodes) expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true);
    // Only links between people in the picture are kept.
    expect(layout.parentLinks.every((l) => l.parentId !== l.childId)).toBe(true);
  });

  it('draws people the walk cannot reach, rather than losing them', () => {
    const layout = layoutFamily('A', people('A', 'Loner'), links());
    expect(layout.nodes.map((n) => n.id).sort()).toEqual(['A', 'Loner']);
  });

  it('copes with no people, and with a focus that is not in the family', () => {
    expect(layoutFamily('x', [], links()).nodes).toEqual([]);
    expect(layoutFamily('missing', people('A'), links()).nodes).toHaveLength(1);
  });
});

/**
 *   Gran = Gramps
 *     |        \
 *    Mum = Dad  Aunt = Uncle-in-law     Aunt2 (Gran only: Gran + other father)
 *       |             |                      |
 *      Me          Cousin, Cousin2        Half-cousin
 */
const wide = () =>
  links({
    parentOf: [
      p('Gran', 'Mum'),
      p('Gramps', 'Mum'),
      p('Gran', 'Aunt'),
      p('Gramps', 'Aunt'),
      p('Gran', 'Aunt2'),
      p('Other', 'Aunt2'),
      p('Mum', 'Me'),
      p('Dad', 'Me'),
      p('Aunt', 'Cousin'),
      p('Aunt', 'Cousin2'),
      p('Aunt2', 'HalfCousin'),
    ],
    spouses: [
      ['Gran', 'Gramps'],
      ['Mum', 'Dad'],
      ['Aunt', 'InLaw'],
    ],
  });

describe('siblingsOfPerson', () => {
  it('finds siblings from shared parents, with no "sibling of" link at all', () => {
    const l = links({ parentOf: [p('M', 'A'), p('M', 'B'), p('F', 'A'), p('F', 'B')] });
    expect(siblingsOfPerson('A', l)).toEqual({ full: ['B'], half: [] });
  });

  it('calls those who share one parent half-siblings when each has another parent', () => {
    const l = links({ parentOf: [p('M', 'A'), p('M', 'B'), p('F1', 'A'), p('F2', 'B')] });
    expect(siblingsOfPerson('A', l)).toEqual({ full: [], half: ['B'] });
    expect(siblingsOfPerson('B', l)).toEqual({ full: [], half: ['A'] });
  });

  it('does not take a parent who is simply not recorded as a different parent', () => {
    const l = links({ parentOf: [p('M', 'A'), p('M', 'B'), p('F', 'B')] });
    expect(siblingsOfPerson('A', l).full).toEqual(['B']);
  });

  it('trusts a "sibling of" link even when no parents are known', () => {
    const l = links({ siblings: [['A', 'B']] });
    expect(siblingsOfPerson('A', l)).toEqual({ full: ['B'], half: [] });
  });

  it('lists someone once when a link and shared parents both say so', () => {
    const l = links({ parentOf: [p('M', 'A'), p('M', 'B')], siblings: [['A', 'B']] });
    expect(siblingsOfPerson('A', l).full).toEqual(['B']);
  });

  it('is empty for someone with no parents and no links', () => {
    expect(siblingsOfPerson('A', links())).toEqual({ full: [], half: [] });
  });
});

describe('deriveKin', () => {
  it('finds parents, aunts and uncles, their spouses and first cousins', () => {
    const kin = deriveKin('Me', wide());
    expect(kin.parents).toEqual(['Dad', 'Mum']);
    expect(kin.auntsUncles).toEqual(['Aunt']);
    expect(kin.halfAuntsUncles).toEqual(['Aunt2']);
    expect(kin.auntUncleSpouses).toEqual(['InLaw']);
    expect(kin.cousins).toEqual(['Cousin', 'Cousin2', 'HalfCousin']);
    expect(kin.siblings).toEqual([]);
    expect(extendedKinIds(kin).sort()).toEqual(
      ['Aunt', 'Aunt2', 'Cousin', 'Cousin2', 'HalfCousin', 'InLaw'].sort(),
    );
  });

  it('finds aunts on the father’s side the same way', () => {
    const l = links({
      parentOf: [p('G', 'Dad'), p('G', 'Uncle'), p('Dad', 'Me'), p('Uncle', 'Cuz')],
    });
    const kin = deriveKin('Me', l);
    expect(kin.auntsUncles).toEqual(['Uncle']);
    expect(kin.cousins).toEqual(['Cuz']);
  });

  it('finds an aunt who is only linked as a sibling of a parent', () => {
    const kin = deriveKin('Me', links({ parentOf: [p('Mum', 'Me')], siblings: [['Mum', 'Aunt']] }));
    expect(kin.auntsUncles).toEqual(['Aunt']);
  });

  it('keeps the focus person’s own siblings as siblings, not as cousins', () => {
    const l = links({
      parentOf: [p('G', 'Mum'), p('G', 'Aunt'), p('Mum', 'Me'), p('Mum', 'Sis'), p('Aunt', 'Cuz')],
    });
    const kin = deriveKin('Me', l);
    expect(kin.siblings).toEqual(['Sis']);
    expect(kin.cousins).toEqual(['Cuz']);
  });

  it('knows a half-sibling from a whole one', () => {
    const l = links({
      parentOf: [
        p('M', 'Me'),
        p('F', 'Me'),
        p('M', 'Full'),
        p('F', 'Full'),
        p('M', 'Half'),
        p('X', 'Half'),
      ],
    });
    const kin = deriveKin('Me', l);
    expect(kin.siblings).toEqual(['Full']);
    expect(kin.halfSiblings).toEqual(['Half']);
  });

  it('handles missing parents: nobody is invented', () => {
    const kin = deriveKin('Me', links({ parentOf: [p('Kid', 'GrandKid')] }));
    expect(kin).toEqual({
      parents: [],
      siblings: [],
      halfSiblings: [],
      auntsUncles: [],
      halfAuntsUncles: [],
      auntUncleSpouses: [],
      cousins: [],
    });
    // One parent known, who has no parents and no siblings: still no aunts.
    expect(deriveKin('Me', links({ parentOf: [p('Mum', 'Me')] })).auntsUncles).toEqual([]);
  });

  it('shows a person once even when two paths reach them', () => {
    // Cuz is a child of two aunts (one on each side), and also named a sibling of Mum.
    const l = links({
      parentOf: [
        p('G1', 'Mum'),
        p('G1', 'AuntA'),
        p('G2', 'Dad'),
        p('G2', 'AuntB'),
        p('Mum', 'Me'),
        p('Dad', 'Me'),
        p('AuntA', 'Cuz'),
        p('AuntB', 'Cuz'),
      ],
      siblings: [['Mum', 'AuntA']],
    });
    const kin = deriveKin('Me', l);
    const all = Object.values(kin).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(kin.cousins).toEqual(['Cuz']);
    expect(kin.auntsUncles).toEqual(['AuntA', 'AuntB']);
  });

  it('counts someone who is a whole sibling of one parent and half of the other as whole', () => {
    const l = links({
      parentOf: [p('G', 'Mum'), p('G', 'Aunt'), p('H', 'Dad'), p('Mum', 'Me'), p('Dad', 'Me')],
      siblings: [['Dad', 'Aunt']],
    });
    const kin = deriveKin('Me', l);
    expect(kin.auntsUncles).toEqual(['Aunt']);
    expect(kin.halfAuntsUncles).toEqual([]);
  });

  it('survives loops, self-links, a person who is their own aunt and links to strangers', () => {
    const l = links({
      parentOf: [
        p('A', 'B'),
        p('B', 'C'),
        p('C', 'A'),
        p('A', 'A'),
        p('Me', 'Me'),
        p('Mum', 'Me'),
        p('Me', 'Mum'),
        p('Mum', 'Aunt'),
        p('Aunt', 'Mum'),
        p('Aunt', 'Cuz'),
        p('Cuz', 'Aunt'),
        p('Nobody', 'Cuz'),
      ],
      spouses: [
        ['Aunt', 'Aunt'],
        ['Aunt', 'Mum'],
      ],
      siblings: [
        ['Me', 'Me'],
        ['Mum', 'Aunt'],
        ['Aunt', 'Ghost'],
      ],
    });
    const kin = deriveKin('Me', l);
    const all = Object.values(kin).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(all).not.toContain('Me');
    // Mum is a parent, so she is never also named an aunt; her own descendants are not kin lines.
    expect(kin.auntsUncles).not.toContain('Mum');
    expect(deriveKin('A', l).parents).toEqual(['C']);
  });

  it('never names a person’s own descendants as their cousins', () => {
    const l = links({
      parentOf: [p('G', 'Mum'), p('G', 'Aunt'), p('Mum', 'Me'), p('Aunt', 'Me2'), p('Me', 'Me2')],
    });
    expect(deriveKin('Me', l).cousins).toEqual([]);
  });

  it('answers quickly on a big, tangled family', () => {
    const parentOf: { parentId: string; childId: string }[] = [];
    for (let i = 1; i < 400; i++) {
      parentOf.push(p(`n${Math.floor(i / 2)}`, `n${i}`), p(`n${Math.floor(i / 3)}`, `n${i}`));
    }
    const started = Date.now();
    deriveKin('n150', links({ parentOf }));
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('shows nothing through a parent who is missing from the data (a hidden person)', () => {
    // Gran is hidden from this viewer, so the links to and from her are gone before this runs:
    // there is no way from Me up to Gran, and so no aunt and no cousin.
    const visibleOnly = links({
      parentOf: wide().parentOf.filter((l) => l.parentId !== 'Gran' && l.parentId !== 'Gramps'),
      spouses: [
        ['Mum', 'Dad'],
        ['Aunt', 'InLaw'],
      ],
    });
    const kin = deriveKin('Me', visibleOnly);
    expect(kin.auntsUncles).toEqual([]);
    expect(kin.halfAuntsUncles).toEqual([]);
    expect(kin.cousins).toEqual([]);
    expect(kin.auntUncleSpouses).toEqual([]);
  });

  it('labels each person once with kinRoles', () => {
    const roles = kinRoles(deriveKin('Me', wide()));
    expect(roles.get('Mum')).toBe('parent');
    expect(roles.get('Aunt')).toBe('aunt-uncle');
    expect(roles.get('Aunt2')).toBe('half-aunt-uncle');
    expect(roles.get('InLaw')).toBe('aunt-uncle-spouse');
    expect(roles.get('Cousin')).toBe('cousin');
    expect(roles.get('Me')).toBeUndefined();
  });
});

describe('layoutFamily with the extended family', () => {
  const folks = people(
    'Gran',
    'Gramps',
    'Other',
    'Mum',
    'Dad',
    'Aunt',
    'Aunt2',
    'InLaw',
    'Me',
    'Cousin',
    'Cousin2',
    'HalfCousin',
  );

  it('puts aunts beside the parents and cousins beside the focus person, without overlap', () => {
    const layout = layoutFamily('Me', folks, wide());
    const n = at(layout);
    expect(n.get('Aunt')!.generation).toBe(n.get('Mum')!.generation);
    expect(n.get('Aunt2')!.generation).toBe(n.get('Mum')!.generation);
    expect(n.get('Cousin')!.generation).toBe(n.get('Me')!.generation);
    expect(n.get('HalfCousin')!.generation).toBe(n.get('Me')!.generation);
    expect(n.get('Gran')!.generation).toBeLessThan(n.get('Mum')!.generation);
    expect(n.get('InLaw')!.generation).toBe(n.get('Aunt')!.generation);
    for (const row of new Set(layout.nodes.map((x) => x.y))) {
      const xs = layout.nodes
        .filter((x) => x.y === row)
        .map((x) => x.x)
        .sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i++)
        expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(FAMILY_NODE_W);
    }
    // Cousins hang under their own parent, not under the focus person's parents.
    expect(Math.abs(n.get('Cousin')!.x - n.get('Aunt')!.x)).toBeLessThan(
      Math.abs(n.get('Cousin')!.x - n.get('Mum')!.x),
    );
  });
});
