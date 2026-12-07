import { describe, expect, it } from 'vitest';
import { layoutGraph } from './graph-layout';

const ids = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `n${i}` }));
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

describe('layoutGraph', () => {
  it('handles nothing, one node and two nodes', () => {
    expect(layoutGraph([], [])).toEqual([]);
    expect(layoutGraph([{ id: 'a' }], [], { width: 400, height: 200 })).toEqual([
      { id: 'a', x: 200, y: 100 },
    ]);
    const two = layoutGraph(ids(2), [{ sourceId: 'n0', targetId: 'n1' }]);
    expect(two).toHaveLength(2);
    expect(dist(two[0]!, two[1]!)).toBeGreaterThan(10);
  });

  it('is deterministic: the same data always gives the same picture', () => {
    const nodes = ids(30);
    const edges = nodes.slice(1).map((n, i) => ({ sourceId: nodes[i]!.id, targetId: n.id }));
    expect(layoutGraph(nodes, edges)).toEqual(layoutGraph(nodes, edges));
  });

  it('keeps every node inside the frame, with no NaN, even with odd input', () => {
    const nodes = ids(40);
    const edges = [
      ...nodes.slice(1).map((n) => ({ sourceId: 'n0', targetId: n.id })),
      { sourceId: 'n3', targetId: 'n3' }, // a loop
      { sourceId: 'n4', targetId: 'missing' }, // an edge to nothing
      { sourceId: 'n0', targetId: 'n1' }, // a repeat
    ];
    const placed = layoutGraph(nodes, edges, { width: 800, height: 500 });
    expect(placed).toHaveLength(40);
    for (const p of placed) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(800);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(500);
    }
  });

  it('does not stack nodes on top of one another', () => {
    const nodes = ids(60);
    const edges = nodes.slice(1).map((n, i) => ({ sourceId: nodes[i % 5]!.id, targetId: n.id }));
    const placed = layoutGraph(nodes, edges);
    let closest = Infinity;
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++)
        closest = Math.min(closest, dist(placed[i]!, placed[j]!));
    }
    expect(closest).toBeGreaterThan(8);
  });

  it('draws linked nodes nearer than unlinked ones, and separates clusters', () => {
    // Two triangles with no link between them.
    const nodes = ids(6);
    const edges = [
      ['n0', 'n1'],
      ['n1', 'n2'],
      ['n0', 'n2'],
      ['n3', 'n4'],
      ['n4', 'n5'],
      ['n3', 'n5'],
    ].map(([sourceId, targetId]) => ({ sourceId: sourceId!, targetId: targetId! }));
    const at = new Map(layoutGraph(nodes, edges).map((p) => [p.id, p]));
    const within = (dist(at.get('n0')!, at.get('n1')!) + dist(at.get('n3')!, at.get('n4')!)) / 2;
    const across = (dist(at.get('n0')!, at.get('n3')!) + dist(at.get('n1')!, at.get('n5')!)) / 2;
    expect(within).toBeLessThan(across);
  });

  it('puts the hub of a star in the middle of its leaves', () => {
    const nodes = ids(9);
    const edges = nodes.slice(1).map((n) => ({ sourceId: 'n0', targetId: n.id }));
    const placed = layoutGraph(nodes, edges, { width: 600, height: 600, pinnedId: 'n0' });
    const hub = placed[0]!;
    const meanX = placed.slice(1).reduce((s, p) => s + p.x, 0) / 8;
    const meanY = placed.slice(1).reduce((s, p) => s + p.y, 0) / 8;
    expect(Math.abs(hub.x - meanX)).toBeLessThan(60);
    expect(Math.abs(hub.y - meanY)).toBeLessThan(60);
  });

  it('copes with a few hundred nodes quickly', () => {
    const nodes = ids(250);
    const edges = nodes
      .slice(1)
      .map((n, i) => ({ sourceId: nodes[Math.floor(i / 3)]!.id, targetId: n.id }));
    const started = Date.now();
    layoutGraph(nodes, edges, { iterations: 200 });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  describe('with fixed nodes', () => {
    const star = () => {
      const nodes = ids(12);
      const edges = nodes.slice(1).map((n) => ({ sourceId: 'n0', targetId: n.id }));
      return { nodes, edges };
    };

    it('leaves a fixed node exactly where it was put, even outside the frame', () => {
      const { nodes, edges } = star();
      const fixed = { n3: { x: 123.5, y: 456.25 }, n5: { x: -400, y: 2000 } };
      const placed = layoutGraph(nodes, edges, { fixed });
      const at = new Map(placed.map((p) => [p.id, p]));
      expect(at.get('n3')).toEqual({ id: 'n3', x: 123.5, y: 456.25 });
      expect(at.get('n5')).toEqual({ id: 'n5', x: -400, y: 2000 });
    });

    it('keeps the others inside the frame, finite and apart from each other', () => {
      const { nodes, edges } = star();
      const placed = layoutGraph(nodes, edges, {
        width: 800,
        height: 500,
        fixed: { n1: { x: 100, y: 100 }, n2: { x: 700, y: 400 } },
      });
      expect(placed).toHaveLength(12);
      for (const p of placed.filter((q) => q.id !== 'n1' && q.id !== 'n2')) {
        expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(800);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(500);
      }
      let closest = Infinity;
      for (let i = 0; i < placed.length; i++)
        for (let j = i + 1; j < placed.length; j++)
          closest = Math.min(closest, dist(placed[i]!, placed[j]!));
      expect(closest).toBeGreaterThan(5);
    });

    it('is deterministic', () => {
      const { nodes, edges } = star();
      const fixed = { n4: { x: 200, y: 300 } };
      expect(layoutGraph(nodes, edges, { fixed })).toEqual(layoutGraph(nodes, edges, { fixed }));
    });

    it('holds a fixed node in place of the centre, even when it is the pinned one', () => {
      const { nodes, edges } = star();
      const placed = layoutGraph(nodes, edges, {
        pinnedId: 'n0',
        fixed: { n0: { x: 150, y: 120 } },
      });
      expect(placed[0]).toEqual({ id: 'n0', x: 150, y: 120 });
    });

    it('draws the nodes linked to a fixed one near it, and does not shuffle the rest', () => {
      // A long chain: moving the middle one far away must not send the far ends flying.
      const nodes = ids(9);
      const edges = nodes.slice(1).map((n, i) => ({ sourceId: nodes[i]!.id, targetId: n.id }));
      const before = new Map(layoutGraph(nodes, edges).map((p) => [p.id, p]));
      const target = { x: before.get('n4')!.x + 30, y: before.get('n4')!.y - 30 };
      const after = new Map(
        layoutGraph(nodes, edges, { fixed: { n4: target } }).map((p) => [p.id, p]),
      );
      expect(after.get('n4')).toEqual({ id: 'n4', ...target });
      // Its neighbours stay close to it, and the ends of the chain barely move.
      expect(dist(after.get('n3')!, after.get('n4')!)).toBeLessThan(400);
      expect(dist(before.get('n0')!, after.get('n0')!)).toBeLessThan(120);
      expect(dist(before.get('n8')!, after.get('n8')!)).toBeLessThan(120);
    });

    it('pulls a linked node toward a fixed one dragged to the corner', () => {
      const nodes = ids(8);
      const edges = [{ sourceId: 'n0', targetId: 'n1' }];
      const placed = new Map(
        layoutGraph(nodes, edges, { fixed: { n0: { x: 70, y: 70 } } }).map((p) => [p.id, p]),
      );
      const linked = dist(placed.get('n0')!, placed.get('n1')!);
      const others = [2, 3, 4, 5, 6, 7].map((i) => dist(placed.get('n0')!, placed.get(`n${i}`)!));
      expect(linked).toBeLessThan(Math.max(...others));
    });

    it('ignores fixed ids that are not in the picture and non-finite positions', () => {
      const { nodes, edges } = star();
      expect(
        layoutGraph(nodes, edges, {
          fixed: { gone: { x: 5, y: 5 }, n2: { x: Number.NaN, y: 1 } },
        }),
      ).toEqual(layoutGraph(nodes, edges));
    });

    it('handles one node, and every node fixed', () => {
      expect(layoutGraph([{ id: 'a' }], [], { fixed: { a: { x: 12, y: 34 } } })).toEqual([
        { id: 'a', x: 12, y: 34 },
      ]);
      const two = layoutGraph(ids(2), [{ sourceId: 'n0', targetId: 'n1' }], {
        fixed: { n0: { x: 1, y: 2 }, n1: { x: 3, y: 4 } },
      });
      expect(two).toEqual([
        { id: 'n0', x: 1, y: 2 },
        { id: 'n1', x: 3, y: 4 },
      ]);
    });

    it('still copes with a few hundred nodes quickly', () => {
      const nodes = ids(250);
      const edges = nodes
        .slice(1)
        .map((n, i) => ({ sourceId: nodes[Math.floor(i / 3)]!.id, targetId: n.id }));
      const started = Date.now();
      layoutGraph(nodes, edges, { iterations: 200, fixed: { n10: { x: 50, y: 50 } } });
      expect(Date.now() - started).toBeLessThan(8000);
    });
  });
});
