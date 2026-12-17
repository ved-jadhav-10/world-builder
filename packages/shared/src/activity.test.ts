import { describe, expect, it } from 'vitest';
import {
  activityViewer,
  decodeActivityCursor,
  encodeActivityCursor,
  groupActivityByDay,
  newestActivityBy,
  shapeActivity,
  shapeActivityList,
  type ActivityItem,
  type ActivityKind,
  type RawActivity,
} from './activity';

const raw = (kind: ActivityKind, extra: Partial<RawActivity> = {}): RawActivity => ({
  id: `${kind}:00000000-0000-0000-0000-000000000001`,
  kind,
  at: '2026-12-05T10:00:00.000Z',
  actorId: 'u1',
  actorName: 'Ved',
  subjectKind: 'entity',
  subjectId: 'e1',
  subjectName: 'Mira',
  subjectTypeKey: 'character',
  subjectVisibility: 'public',
  subjectTrashed: false,
  detail: null,
  role: null,
  ...extra,
});

const gm = activityViewer({ role: 'owner', audience: 'gm', previewing: false });
const coGm = activityViewer({ role: 'editor', audience: 'gm', previewing: false });
const player = activityViewer({ role: 'player', audience: 'player', previewing: false });
const reader = activityViewer({ role: 'reader', audience: 'reader', previewing: false });
const commenter = activityViewer({ role: 'commenter', audience: 'reader', previewing: false });
const previewAsPlayer = activityViewer({ role: 'owner', audience: 'player', previewing: true });
const previewAsPublic = activityViewer({ role: 'owner', audience: 'public', previewing: true });

describe('activityViewer', () => {
  it('lets only the team read comments, and never in a preview', () => {
    expect([gm, coGm, commenter].map((v) => v.canComment)).toEqual([true, true, true]);
    expect([player, reader, previewAsPlayer, previewAsPublic].map((v) => v.canComment)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('shapeActivity for the GM', () => {
  it('names who did it and words each kind', () => {
    expect(shapeActivity(raw('entry_edited'), gm)).toMatchObject({
      actor: { id: 'u1', name: 'Ved' },
      subject: { kind: 'entity', id: 'e1', name: 'Mira', typeKey: 'character' },
      summary: 'Ved edited Mira',
    });
    expect(shapeActivity(raw('entry_created'), gm)?.summary).toBe('Ved created Mira');
    expect(
      shapeActivity(raw('entry_created', { actorName: null, actorId: null }), gm),
    ).toMatchObject({
      actor: null,
      summary: 'Mira was created',
    });
    expect(
      shapeActivity(
        raw('entry_trashed', { subjectTrashed: true, actorId: null, actorName: null }),
        gm,
      )?.summary,
    ).toBe('Mira was moved to the trash');
    const scene = {
      subjectKind: 'scene',
      subjectName: 'The ford',
      subjectVisibility: null,
    } as const;
    expect(shapeActivity(raw('scene_edited', scene), gm)?.summary).toBe(
      'Ved edited the scene The ford',
    );
    expect(shapeActivity(raw('comment_added', { ...scene, detail: 'reply' }), gm)?.summary).toBe(
      'Ved replied to a comment on the scene The ford',
    );
    expect(shapeActivity(raw('comment_added'), gm)?.summary).toBe('Ved commented on Mira');
    expect(
      shapeActivity(
        raw('handout_shown', {
          subjectKind: 'handout',
          subjectName: 'Map scrap',
          actorId: null,
          actorName: null,
        }),
        gm,
      )?.summary,
    ).toBe('The handout Map scrap was revealed');
    expect(
      shapeActivity(
        raw('handout_shown', {
          subjectKind: 'handout',
          subjectName: 'Map scrap',
          actorId: 'u2',
          actorName: 'Pippa',
        }),
        gm,
      ),
    ).toMatchObject({
      actor: { id: 'u2', name: 'Pippa' },
      summary: 'Pippa revealed the handout Map scrap',
    });
  });

  it('words the member trail, with the note and the role', () => {
    const member = {
      subjectKind: 'member',
      subjectName: 'Pippa',
      subjectVisibility: null,
      actorId: null,
      subjectTypeKey: null,
    } as const;
    expect(
      shapeActivity(raw('member_joined', { ...member, role: 'player', actorName: null }), gm),
    ).toMatchObject({ actor: null, summary: 'Pippa joined as Player' });
    expect(
      shapeActivity(
        raw('member_role_changed', { ...member, detail: 'Player to Reader', actorName: 'Ved' }),
        gm,
      ),
    ).toMatchObject({
      actor: { id: null, name: 'Ved' },
      summary: "Pippa's role changed (Player to Reader)",
    });
    expect(shapeActivity(raw('member_removed', { ...member, actorName: null }), gm)?.summary).toBe(
      'Pippa was removed from the world',
    );
    expect(shapeActivity(raw('member_removed', { ...member, actorName: 'Ved' }), gm)?.summary).toBe(
      'Ved removed Pippa from the world',
    );
    expect(shapeActivity(raw('member_left', { ...member, actorName: null }), gm)?.summary).toBe(
      'Pippa left the world',
    );
  });

  it('hides comments and edits on entries in the trash', () => {
    expect(shapeActivity(raw('entry_edited', { subjectTrashed: true }), gm)).toBeNull();
    expect(shapeActivity(raw('comment_added', { subjectTrashed: true }), gm)).toBeNull();
  });

  it('is not told the nameless "updated" item, which is for players', () => {
    expect(shapeActivity(raw('entry_updated'), gm)).toBeNull();
  });
});

describe('shapeActivity for players and readers', () => {
  it('tells them an entry they can see was created or updated, without who', () => {
    for (const viewer of [player, reader, previewAsPlayer]) {
      const updated = shapeActivity(raw('entry_updated', { subjectVisibility: 'public' }), viewer);
      expect(updated).toMatchObject({ actor: null, summary: 'Mira was updated' });
      expect(shapeActivity(raw('entry_created'), viewer)).toMatchObject({
        actor: null,
        summary: 'Mira was created',
      });
    }
  });

  it('never shows an entry their audience cannot see', () => {
    expect(shapeActivity(raw('entry_updated', { subjectVisibility: 'gm' }), player)).toBeNull();
    expect(shapeActivity(raw('entry_created', { subjectVisibility: 'hidden' }), player)).toBeNull();
    expect(shapeActivity(raw('entry_updated', { subjectVisibility: 'reader' }), player)).toBeNull();
    expect(shapeActivity(raw('entry_updated', { subjectVisibility: 'player' }), reader)).toBeNull();
    expect(
      shapeActivity(raw('entry_updated', { subjectVisibility: 'player' }), player),
    ).not.toBeNull();
    expect(
      shapeActivity(raw('entry_updated', { subjectVisibility: 'reader' }), reader),
    ).not.toBeNull();
    expect(
      shapeActivity(raw('entry_updated', { subjectVisibility: 'player' }), previewAsPublic),
    ).toBeNull();
    expect(
      shapeActivity(raw('entry_updated', { subjectVisibility: 'public' }), previewAsPublic),
    ).not.toBeNull();
  });

  it('never shows an entry in the trash', () => {
    expect(shapeActivity(raw('entry_updated', { subjectTrashed: true }), player)).toBeNull();
    expect(shapeActivity(raw('entry_trashed', { subjectTrashed: true }), player)).toBeNull();
  });

  it('never names editors, even if an item arrives with a name', () => {
    expect(shapeActivity(raw('entry_edited'), player)).toBeNull();
    expect(shapeActivity(raw('entry_updated', { actorName: 'Ved' }), reader)?.actor).toBeNull();
  });

  it('leaves out the manuscript, maps, boards and the GM-side member trail', () => {
    const gmOnly: RawActivity[] = [
      raw('scene_created', { subjectKind: 'scene', subjectVisibility: null }),
      raw('scene_edited', { subjectKind: 'scene', subjectVisibility: null }),
      raw('map_created', { subjectKind: 'map', subjectVisibility: 'public' }),
      raw('board_created', { subjectKind: 'board', subjectVisibility: null }),
      raw('member_role_changed', { subjectKind: 'member', subjectVisibility: null }),
      raw('member_removed', { subjectKind: 'member', subjectVisibility: null }),
      raw('member_left', { subjectKind: 'member', subjectVisibility: null }),
      raw('member_ownership_transferred', { subjectKind: 'member', subjectVisibility: null }),
    ];
    for (const viewer of [player, reader, commenter, previewAsPlayer, previewAsPublic]) {
      expect(shapeActivityList(gmOnly, viewer)).toEqual([]);
    }
  });

  it('shows a handout only when revealed to their audience', () => {
    const handout = {
      subjectKind: 'handout',
      subjectName: 'Letter',
      subjectTypeKey: null,
    } as const;
    expect(
      shapeActivity(raw('handout_shown', { ...handout, subjectVisibility: 'player' }), player),
    ).toMatchObject({
      actor: null,
      summary: 'The handout Letter was revealed',
    });
    // Even when the row records who showed it, the player is not told.
    expect(
      shapeActivity(
        raw('handout_shown', {
          ...handout,
          subjectVisibility: 'player',
          actorId: 'u2',
          actorName: 'Pippa',
        }),
        player,
      ),
    ).toMatchObject({ actor: null, summary: 'The handout Letter was revealed' });
    expect(
      shapeActivity(raw('handout_shown', { ...handout, subjectVisibility: 'gm' }), player),
    ).toBeNull();
    expect(
      shapeActivity(raw('handout_shown', { ...handout, subjectVisibility: 'player' }), reader),
    ).toBeNull();
    expect(
      shapeActivity(
        raw('handout_shown', { ...handout, subjectVisibility: 'public' }),
        previewAsPublic,
      ),
    ).not.toBeNull();
  });

  it('tells them only the name of someone who joined', () => {
    const joined = raw('member_joined', {
      subjectKind: 'member',
      subjectName: 'Pippa',
      subjectVisibility: null,
      role: 'editor',
      detail: 'secret co-GM link',
      actorId: null,
      actorName: 'Ved',
    });
    const item = shapeActivity(joined, player)!;
    expect(item.summary).toBe('Pippa joined');
    expect(item.actor).toBeNull();
    expect(JSON.stringify(item)).not.toMatch(/editor|Co-GM|secret/);
    expect(shapeActivity(joined, previewAsPublic)).toBeNull();
  });
});

describe('comments in the feed', () => {
  it('are for the team: commenters see comments on entries readers can see', () => {
    expect(
      shapeActivity(raw('comment_added', { subjectVisibility: 'reader' }), commenter),
    ).toMatchObject({
      actor: { name: 'Ved' },
      summary: 'Ved commented on Mira',
    });
    expect(
      shapeActivity(raw('comment_added', { subjectVisibility: 'public' }), commenter),
    ).not.toBeNull();
  });

  it('are never shown on what a commenter cannot read', () => {
    expect(shapeActivity(raw('comment_added', { subjectVisibility: 'gm' }), commenter)).toBeNull();
    expect(
      shapeActivity(raw('comment_added', { subjectVisibility: 'player' }), commenter),
    ).toBeNull();
    expect(
      shapeActivity(
        raw('comment_added', { subjectKind: 'scene', subjectVisibility: null }),
        commenter,
      ),
    ).toBeNull();
    expect(shapeActivity(raw('comment_added', { subjectTrashed: true }), commenter)).toBeNull();
  });

  it('are never shown to players, readers or a preview', () => {
    for (const viewer of [player, reader, previewAsPlayer, previewAsPublic]) {
      expect(
        shapeActivity(raw('comment_added', { subjectVisibility: 'public' }), viewer),
      ).toBeNull();
    }
  });
});

describe('party board threads in the feed', () => {
  const thread = (extra: Partial<RawActivity> = {}) =>
    raw('board_thread_started', {
      subjectKind: 'thread',
      subjectName: 'Plans for Saturday',
      subjectTypeKey: null,
      subjectVisibility: null,
      ...extra,
    });

  it('shows every member who started it, in the same words', () => {
    for (const viewer of [gm, coGm, player, reader, commenter, previewAsPlayer]) {
      expect(shapeActivity(thread(), viewer)).toMatchObject({
        actor: { id: 'u1', name: 'Ved' },
        summary: 'Ved started the thread Plans for Saturday',
        subject: { kind: 'thread', id: 'e1' },
      });
    }
  });

  it('is never told to the public, and never when it is for the GMs alone', () => {
    expect(shapeActivity(thread(), previewAsPublic)).toBeNull();
    for (const viewer of [gm, coGm, player, reader, commenter, previewAsPlayer]) {
      expect(shapeActivity(thread({ detail: 'gm_only' }), viewer)).toBeNull();
    }
  });
});

describe('cursor', () => {
  it('round-trips and refuses anything else', () => {
    const id = 'entry_edited:7f0c2d52-6a4b-4f43-9a52-0a5d3c1d8e11';
    const cursor = encodeActivityCursor('2026-12-05T10:00:00.123456Z', id);
    expect(decodeActivityCursor(cursor)).toEqual({ at: '2026-12-05T10:00:00.123456Z', id });
    expect(decodeActivityCursor('nope')).toBeNull();
    expect(decodeActivityCursor(`2026-12-05T10:00:00Z|${id}`)).toBeNull();
    expect(decodeActivityCursor(`2026-12-05T10:00:00.123456Z|x'; drop table x;--`)).toBeNull();
  });
});

describe('groupActivityByDay', () => {
  const item = (at: string, n: number): ActivityItem => ({
    id: `x:${n}`,
    kind: 'entry_updated',
    at,
    actor: null,
    subject: { kind: 'entity', id: 'e', name: 'Mira' },
    summary: 'Mira was updated',
  });
  const now = new Date('2026-12-06T12:00:00Z');

  it('labels today, yesterday and older days, keeping order', () => {
    const days = groupActivityByDay(
      [
        item('2026-12-06T09:00:00Z', 1),
        item('2026-12-06T01:00:00Z', 2),
        item('2026-12-05T23:00:00Z', 3),
        item('2026-12-01T10:00:00Z', 4),
        item('2025-11-30T10:00:00Z', 5),
      ],
      now,
      'UTC',
    );
    expect(days.map((d) => [d.key, d.label, d.items.length])).toEqual([
      ['2026-12-06', 'Today', 2],
      ['2026-12-05', 'Yesterday', 1],
      ['2026-12-01', 'Tuesday 1 December', 1],
      ['2025-11-30', 'Sunday 30 November 2025', 1],
    ]);
  });

  it("follows the viewer's time zone", () => {
    // 23:30 UTC on the 5th is already the 6th in Tokyo.
    const days = groupActivityByDay([item('2026-12-05T23:30:00Z', 1)], now, 'Asia/Tokyo');
    expect(days[0]).toMatchObject({ key: '2026-12-06', label: 'Today' });
    const yesterday = groupActivityByDay([item('2026-12-05T23:30:00Z', 1)], now, 'UTC');
    expect(yesterday[0]).toMatchObject({ key: '2026-12-05', label: 'Yesterday' });
  });

  it('copes with the turn of a month and year, and an empty list', () => {
    const jan = groupActivityByDay(
      [item('2026-12-31T10:00:00Z', 1)],
      new Date('2027-01-01T08:00:00Z'),
      'UTC',
    );
    expect(jan[0]!.label).toBe('Yesterday');
    expect(groupActivityByDay([], now, 'UTC')).toEqual([]);
  });
});

describe('newestActivityBy', () => {
  const mk = (id: string, actorId: string | null): ActivityItem => ({
    id,
    kind: 'entry_edited',
    at: '2026-12-06T00:00:00Z',
    actor: actorId ? { id: actorId, name: actorId } : null,
    subject: { kind: 'entity', id: 'e', name: 'Mira' },
    summary: '',
  });
  it('skips items made by the viewer', () => {
    const items = [mk('a', 'me'), mk('b', 'them'), mk('c', null)];
    expect(newestActivityBy(items, 'me')?.id).toBe('b');
    expect(newestActivityBy(items, null)?.id).toBe('a');
    expect(newestActivityBy([mk('a', 'me')], 'me')).toBeNull();
  });
});
