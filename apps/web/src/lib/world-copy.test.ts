import { describe, expect, it } from 'vitest';
import type { World } from '@atlas/shared';
import { defaultCopySource } from './world-copy';

const world = (id: string, updatedAt: string): World => ({
  id,
  name: id,
  slug: id,
  description: '',
  role: 'owner',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt,
});

describe('defaultCopySource', () => {
  it('is nothing when there are no worlds', () => {
    expect(defaultCopySource([])).toBeUndefined();
  });
  it('picks the most recently updated world', () => {
    const picked = defaultCopySource([
      world('a', '2026-03-01T00:00:00.000Z'),
      world('b', '2026-05-01T00:00:00.000Z'),
      world('c', '2026-04-01T00:00:00.000Z'),
    ]);
    expect(picked?.id).toBe('b');
  });
  it('keeps the first when they are equal', () => {
    const at = '2026-03-01T00:00:00.000Z';
    expect(defaultCopySource([world('a', at), world('b', at)])?.id).toBe('a');
  });
});
