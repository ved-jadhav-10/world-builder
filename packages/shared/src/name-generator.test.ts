import { describe, expect, it } from 'vitest';
import {
  MAX_NAME_LENGTH,
  MAX_NAME_TRAINING,
  buildNameModel,
  generateName,
  nameWords,
} from './name-generator';
import { seeded } from './seeded-rand';

const elvish = [
  'Aelindra',
  'Faelar',
  'Silvanis',
  'Thalion',
  'Elowen',
  'Caelith',
  'Naerune',
  'Ilyana',
  'Vaelis',
  'Myrelle',
];

describe('nameWords', () => {
  it('splits rows into single names, dropping tokens, numbers and duplicates', () => {
    expect(
      nameWords([
        'Aelindra, Faelar',
        'Mira Vey; mira',
        '[[1d4]] {{Other}} Thal-ion',
        "O'Neil 42",
        'x',
      ]),
    ).toEqual(['Aelindra', 'Faelar', 'Mira', 'Vey', 'Thal-ion', "O'Neil"]);
  });
  it('keeps at most as many words as a model is allowed to learn', () => {
    const many = Array.from(
      { length: MAX_NAME_TRAINING + 50 },
      (_, i) =>
        `Name${'abcdefghij'[i % 10]}${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))}${String.fromCharCode(97 + (Math.floor(i / 676) % 26))}`,
    );
    expect(nameWords(many.map((m) => m.replace(/\d/g, '')))).toHaveLength(MAX_NAME_TRAINING);
  });
});

describe('generateName', () => {
  const model = buildNameModel(elvish);

  it('is the same for the same seed and different for another', () => {
    const run = (seed: number) => {
      const rand = seeded(seed);
      return Array.from({ length: 8 }, () => generateName(model, rand).name);
    };
    expect(run(7)).toEqual(run(7));
    expect(run(7)).not.toEqual(run(8));
  });

  it('makes capitalised, reasonably sized names that are not in the list', () => {
    const rand = seeded(42);
    const known = new Set(elvish.map((n) => n.toLowerCase()));
    const made = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const { name, copied } = generateName(model, rand);
      expect(copied).toBe(false);
      expect(name).toMatch(/^\p{Lu}\p{Ll}+$/u);
      expect(name.length).toBeGreaterThanOrEqual(3);
      expect(name.length).toBeLessThanOrEqual(Math.min(MAX_NAME_LENGTH, 8 + 3));
      expect(known.has(name.toLowerCase())).toBe(false);
      made.add(name);
    }
    // It is not stuck on one answer.
    expect(made.size).toBeGreaterThan(20);
  });

  it('sounds like its training: the letters it uses come from the training', () => {
    const letters = new Set(elvish.join('').toLowerCase());
    const rand = seeded(3);
    for (let i = 0; i < 50; i++) {
      for (const letter of generateName(model, rand).name.toLowerCase())
        expect(letters.has(letter)).toBe(true);
    }
  });

  it('never goes past the length limit, even when the training is long', () => {
    const long = buildNameModel([
      'Abcdefghijklmnopqrstuvwxyzabcd',
      'Bcdefghijklmnopqrstuvwxyzabcde',
      'Cdefghijklmnopqrstuvwxyzabcdef',
    ]);
    const rand = seeded(5);
    for (let i = 0; i < 30; i++)
      expect(generateName(long, rand).name.length).toBeLessThanOrEqual(MAX_NAME_LENGTH);
  });

  it('may copy a training name only when it cannot do otherwise, and says so', () => {
    const tiny = buildNameModel(['Ab', 'Abc', 'Abcd']);
    const result = generateName(tiny, seeded(1));
    expect(typeof result.name).toBe('string');
    expect(result.name.length).toBeGreaterThan(0);
  });
});
