import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { manuscriptKeys } from '@/api/manuscript-queries';
import { notificationKey } from '@/api/notification-queries';
import { boardKey } from '@/api/party-board-queries';
import { refresh } from './use-world-events';

// The module opens the browser's auth client when it loads; these tests never sign in.
vi.mock('@/lib/auth-client', () => ({ useSession: () => ({ data: null }) }));

const W = 'world-1';

function cacheWith(keys: (readonly unknown[])[]) {
  const qc = new QueryClient();
  for (const key of keys) qc.setQueryData(key, 'data');
  const stale = (key: readonly unknown[]) => qc.getQueryState(key)!.isInvalidated;
  return { qc, stale };
}

describe('what each live hint asks for again', () => {
  it('asks for the variables, entries and boards on a variables hint', () => {
    const { qc, stale } = cacheWith([
      ['variables', W],
      ['entities', W, 'one', 'e1'],
      ['boards', W, 'b1'],
      ['handouts', W],
      ['entities', 'another-world', 'one', 'e1'],
    ]);
    refresh(qc, W, 'variables');
    expect(stale(['variables', W])).toBe(true);
    expect(stale(['entities', W, 'one', 'e1'])).toBe(true);
    expect(stale(['boards', W, 'b1'])).toBe(true);
    expect(stale(['handouts', W])).toBe(false);
    expect(stale(['entities', 'another-world', 'one', 'e1'])).toBe(false);
  });

  it('asks for everything in the world, and only this world, when today moves', () => {
    const { qc, stale } = cacheWith([
      ['entities', W, 'one', 'e1'],
      ['entity-types', W],
      ['calendar', W],
      ['search', W, 'duke'],
      ['graph', W],
      ['entities', 'another-world', 'one', 'e1'],
      ['session'],
    ]);
    refresh(qc, W, 'today');
    for (const key of [
      ['entities', W, 'one', 'e1'],
      ['entity-types', W],
      ['calendar', W],
      ['search', W, 'duke'],
      ['graph', W],
    ]) {
      expect(stale(key)).toBe(true);
    }
    expect(stale(['entities', 'another-world', 'one', 'e1'])).toBe(false);
    expect(stale(['session'])).toBe(false);
  });

  it('asks for the open notification list and the unread count on a notifications hint', () => {
    const { qc, stale } = cacheWith([
      [...notificationKey(W), 'pages'],
      [...notificationKey(W), 'unread'],
      ['activity', W],
    ]);
    refresh(qc, W, 'notifications');
    expect(stale([...notificationKey(W), 'pages'])).toBe(true);
    expect(stale([...notificationKey(W), 'unread'])).toBe(true);
    expect(stale(['activity', W])).toBe(false);
  });

  it('asks for the party board lists, threads and badge on a board hint, in this world only', () => {
    const { qc, stale } = cacheWith([
      [...boardKey(W), 'threads', 'all'],
      [...boardKey(W), 'thread', 't1'],
      [...boardKey(W), 'unread'],
      [...boardKey('another-world'), 'threads', 'all'],
      ['activity', W],
    ]);
    refresh(qc, W, 'board');
    expect(stale([...boardKey(W), 'threads', 'all'])).toBe(true);
    expect(stale([...boardKey(W), 'thread', 't1'])).toBe(true);
    expect(stale([...boardKey(W), 'unread'])).toBe(true);
    expect(stale([...boardKey('another-world'), 'threads', 'all'])).toBe(false);
    expect(stale(['activity', W])).toBe(false);
  });

  it('asks for scenes and the contents on a manuscript hint, but leaves the restore counter', () => {
    const { qc, stale } = cacheWith([
      manuscriptKeys.tree(W),
      manuscriptKeys.scene(W, 's1'),
      manuscriptKeys.scene(W, 's2'),
      manuscriptKeys.restoreEpoch(W),
      ['activity', W],
      ['manuscript', 'another-world', 'scene', 's1'],
    ]);
    refresh(qc, W, 'manuscript');
    expect(stale(manuscriptKeys.tree(W))).toBe(true);
    expect(stale(manuscriptKeys.scene(W, 's1'))).toBe(true);
    expect(stale(manuscriptKeys.scene(W, 's2'))).toBe(true);
    // Asking for the counter again would reset it to 0 and restart every open editor.
    expect(stale(manuscriptKeys.restoreEpoch(W))).toBe(false);
    expect(stale(['activity', W])).toBe(false);
    expect(stale(['manuscript', 'another-world', 'scene', 's1'])).toBe(false);
  });

  it('asks for the open entries again on an activity hint, but not the lists or other worlds', () => {
    const { qc, stale } = cacheWith([
      ['activity', W],
      ['entities', W, 'one', 'e1'],
      ['entities', W, 'list', {}],
      ['entities', 'another-world', 'one', 'e1'],
      ['journal', W, 'e1'],
    ]);
    refresh(qc, W, 'activity');
    expect(stale(['activity', W])).toBe(true);
    expect(stale(['entities', W, 'one', 'e1'])).toBe(true);
    expect(stale(['entities', W, 'list', {}])).toBe(false);
    expect(stale(['entities', 'another-world', 'one', 'e1'])).toBe(false);
    // What a person wrote in their own notes is theirs alone and never changes from outside.
    expect(stale(['journal', W, 'e1'])).toBe(false);
  });

  it('asks for the shared initiative on an initiative hint', () => {
    const { qc, stale } = cacheWith([
      ['initiative', W],
      ['handouts', W],
      ['initiative', 'another-world'],
    ]);
    refresh(qc, W, 'initiative');
    expect(stale(['initiative', W])).toBe(true);
    expect(stale(['handouts', W])).toBe(false);
    expect(stale(['initiative', 'another-world'])).toBe(false);
  });

  it('asks for the schedule on a schedule hint, in this world only', () => {
    const { qc, stale } = cacheWith([
      ['schedule', W],
      ['schedule', 'another-world'],
      ['handouts', W],
    ]);
    refresh(qc, W, 'schedule');
    expect(stale(['schedule', W])).toBe(true);
    expect(stale(['schedule', 'another-world'])).toBe(false);
    expect(stale(['handouts', W])).toBe(false);
  });

  it('ignores a hint it does not know', () => {
    const { qc, stale } = cacheWith([['activity', W]]);
    refresh(qc, W, 'nonsense');
    expect(stale(['activity', W])).toBe(false);
  });
});
