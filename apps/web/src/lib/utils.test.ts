import { describe, expect, it } from 'vitest';
import { joinMeta } from './utils';

describe('joinMeta', () => {
  it('puts a separator only between the parts that are there', () => {
    expect(joinMeta('Retainer', '3 days ago')).toBe('Retainer · 3 days ago');
    expect(joinMeta('Retainer', undefined)).toBe('Retainer');
    expect(joinMeta('Retainer', '')).toBe('Retainer');
    expect(joinMeta(false, '3 days ago')).toBe('3 days ago');
    expect(joinMeta(null, undefined, false, '')).toBe('');
  });
});
