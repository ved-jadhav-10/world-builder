import { describe, expect, it } from 'vitest';
import { sessionOrCached, type CachedUser } from './offline-session';

const me: CachedUser = { id: 'u1', name: 'Mira', email: 'mira@example.com' };
const real = { user: { id: 'u1', name: 'Mira' }, session: { token: 't' } };

describe('sessionOrCached', () => {
  it('always shows a real answer', () => {
    expect(sessionOrCached({ data: real, error: null, isPending: false }, me)).toBe(real);
  });

  it('shows the last signed-in person when the read failed because there is no network', () => {
    const shown = sessionOrCached(
      { data: null, error: new TypeError('Failed to fetch'), isPending: false },
      me,
    );
    expect(shown?.user).toEqual(me);
    // No session token is made up or kept.
    expect((shown as unknown as { session: unknown }).session).toBeNull();
    expect(
      sessionOrCached({ data: null, error: { status: 0, statusText: '' }, isPending: false }, me),
    ).not.toBeNull();
  });

  it('believes the server when it says there is no session', () => {
    expect(
      sessionOrCached(
        { data: null, error: { status: 401, statusText: 'No' }, isPending: false },
        me,
      ),
    ).toBeNull();
    expect(
      sessionOrCached(
        { data: null, error: { status: 500, statusText: 'Boom' }, isPending: false },
        me,
      ),
    ).toBeNull();
  });

  it('shows nobody while loading, with no error, or when nobody was signed in here', () => {
    expect(
      sessionOrCached({ data: null, error: new TypeError('x'), isPending: true }, me),
    ).toBeNull();
    expect(sessionOrCached({ data: null, error: null, isPending: false }, me)).toBeNull();
    expect(
      sessionOrCached({ data: null, error: new TypeError('x'), isPending: false }, null),
    ).toBeNull();
  });
});
