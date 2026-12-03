import { describe, expect, it } from 'vitest';
import { ENTITY_ICON_NAMES } from '@atlas/shared';
import { ENTITY_ICONS } from './entity-icons';

describe('entity icon names', () => {
  it('are the same list on the server (which checks imported pin icons) and in the app', () => {
    expect([...ENTITY_ICON_NAMES].sort()).toEqual(Object.keys(ENTITY_ICONS).sort());
  });
});
