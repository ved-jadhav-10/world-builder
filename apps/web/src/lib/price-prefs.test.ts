import { describe, expect, it } from 'vitest';
import { activePriceCurrency, parsePriceCurrency } from './price-prefs';

describe('price currency preference', () => {
  it('reads a saved id and ignores anything else', () => {
    expect(parsePriceCurrency('crown')).toBe('crown');
    expect(parsePriceCurrency('c8f3-a_1')).toBe('c8f3-a_1');
    expect(parsePriceCurrency(null)).toBe('');
    expect(parsePriceCurrency('')).toBe('');
    expect(parsePriceCurrency('has space')).toBe('');
    expect(parsePriceCurrency('<script>')).toBe('');
    expect(parsePriceCurrency('x'.repeat(41))).toBe('');
  });

  it('only counts a currency the viewer can still see', () => {
    expect(activePriceCurrency('crown', ['gold', 'crown'])).toBe('crown');
    // Deleted, or hidden from this viewer: prices go back to as written.
    expect(activePriceCurrency('token', ['gold', 'crown'])).toBe('');
    expect(activePriceCurrency('', ['gold'])).toBe('');
    expect(activePriceCurrency('gold', [])).toBe('');
  });
});
