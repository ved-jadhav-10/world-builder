import { describe, expect, it } from 'vitest';
import { hypsometricColor, shadeTable, tintAt, tintTables } from './height-colors';

describe('hypsometricColor', () => {
  it('is blue under water and lighter towards the shore', () => {
    const deep = hypsometricColor(0, 0.2);
    const shallow = hypsometricColor(0.19 * 65535, 0.2);
    expect(deep[2]).toBeGreaterThan(deep[0]);
    expect(shallow[0] + shallow[1] + shallow[2]).toBeGreaterThan(deep[0] + deep[1] + deep[2]);
  });

  it('runs green at the shore to near white at the top', () => {
    const shore = hypsometricColor(0.21 * 65535, 0.2);
    expect(shore[1]).toBeGreaterThan(shore[0]);
    expect(shore[1]).toBeGreaterThan(shore[2]);
    const top = hypsometricColor(65535, 0.2);
    expect(Math.min(...top)).toBeGreaterThan(230);
  });

  it('changes smoothly across the land', () => {
    let previous = hypsometricColor(0.2 * 65535 + 1, 0.2);
    for (let v = 0.22; v <= 1; v += 0.01) {
      const color = hypsometricColor(v * 65535, 0.2);
      const jump = Math.max(...color.map((c, i) => Math.abs(c - previous[i]!)));
      expect(jump).toBeLessThan(40);
      previous = color;
    }
  });

  it('moves the shore with the sea level', () => {
    const at = 0.4 * 65535;
    expect(hypsometricColor(at, 0.2)[1]).toBeGreaterThan(hypsometricColor(at, 0.6)[1] - 200);
    expect(hypsometricColor(at, 0.6)[2]).toBeGreaterThan(hypsometricColor(at, 0.6)[0]);
  });
});

describe('tintAt', () => {
  it('uses the water table up to sea level and the land table above it', () => {
    const tables = tintTables(0.2);
    const alphaOf = (packed: number) => packed >>> 24;
    expect(alphaOf(tintAt(tables, 0))).toBeLessThan(alphaOf(tintAt(tables, 65535)));
    expect(alphaOf(tintAt(tables, tables.sea))).toBe(alphaOf(tintAt(tables, 0)));
    expect(alphaOf(tintAt(tables, tables.sea + 1))).toBe(alphaOf(tintAt(tables, 65535)));
  });
});

describe('shadeTable', () => {
  it('leaves lit cells alone and tints the darkest towards ink', () => {
    const table = shadeTable();
    const rgb = (packed: number): [number, number, number] => [
      packed & 255,
      (packed >> 8) & 255,
      (packed >> 16) & 255,
    ];
    expect(rgb(table[255]!)).toEqual([255, 255, 255]);
    const [r, g, b] = rgb(table[0]!);
    expect(b).toBeGreaterThan(r);
    expect(r).toBeLessThan(60);
    expect(g).toBeLessThan(60);
    expect(table[128]! >>> 24).toBe(255);
  });
});
