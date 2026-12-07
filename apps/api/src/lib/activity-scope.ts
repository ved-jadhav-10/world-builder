import { AsyncLocalStorage } from 'node:async_hooks';
import { audienceForRole, hasRole, type Role, type Visibility } from '@atlas/shared';

/*
 * Who may be told that something changed, for the "activity" hint.
 *
 * Every successful change to a world nudges open pages to refetch the activity feed (see
 * app.ts). Telling everyone would let a player learn, from the timing alone, that the GM just did
 * something hidden. So each change names its audience, in the same terms the feed itself uses:
 *
 * - `gm`: only the owner and co-GMs. This is the DEFAULT: a change that says nothing is treated
 *   as GM-side, so a new module is safe until someone decides players can see it. The cost of a
 *   wrong guess is only a missed live refresh; pages also ask again every minute.
 * - `player`, `reader`: the GMs and that one audience (a change to something shared with
 *   players only, or readers only).
 * - `public`: every member (something everyone can see, or a new member joining).
 * - `team`: the GMs and commenters (a comment on something readers can see; comments are
 *   never shown to players or readers).
 *
 * The code that makes the change says what it touched, with `noteVisibleChange` (an entry or
 * handout, by its visibility, before and after) or `noteTeamChange` (a comment). It needs no
 * request to be passed down: the notes live in the async context of the request that is being
 * served, so the services that write entries can note them wherever they are called from, and
 * outside a request (the sample world, a script) noting does nothing.
 */

export const ACTIVITY_SCOPES = ['gm', 'player', 'reader', 'team', 'public'] as const;
export type ActivityScope = (typeof ACTIVITY_SCOPES)[number];

/** Whether someone with this role is within the scope. Uses their real role (a preview is still a GM). */
export function scopeReaches(scope: ActivityScope, role: Role): boolean {
  const audience = audienceForRole(role);
  switch (scope) {
    case 'public':
      return true;
    case 'gm':
      return audience === 'gm';
    case 'team':
      return hasRole(role, 'commenter');
    case 'player':
      return audience === 'gm' || audience === 'player';
    case 'reader':
      return audience === 'gm' || audience === 'reader';
  }
}

/** What one request changed. */
export interface ChangeNotes {
  scopes: Set<ActivityScope>;
}

export const createChangeNotes = (): ChangeNotes => ({ scopes: new Set() });

const storage = new AsyncLocalStorage<ChangeNotes>();

/** Runs the rest of a request with these notes in reach of whatever it calls. */
export function runWithChangeNotes<T>(notes: ChangeNotes, fn: () => T): T {
  return storage.run(notes, fn);
}

const SCOPE_OF_VISIBILITY: Record<Visibility, ActivityScope> = {
  gm: 'gm',
  hidden: 'gm',
  player: 'player',
  reader: 'reader',
  public: 'public',
};

/**
 * Says the request changed something with these visibilities (give both the old and the new one
 * when it moved: leaving an audience's view is as visible to them as arriving).
 */
export function noteVisibleChange(...visibilities: Visibility[]): void {
  const notes = storage.getStore();
  if (!notes) return;
  for (const visibility of visibilities) notes.scopes.add(SCOPE_OF_VISIBILITY[visibility]);
}

/**
 * Says the request changed a comment on something with this visibility. Only the team reads
 * comments, and only on what their own audience (readers) can see, so a comment on something
 * shared with players alone, or kept to the GM, is for the GMs.
 */
export function noteTeamChange(visibility: Visibility): void {
  const notes = storage.getStore();
  if (!notes) return;
  notes.scopes.add(visibility === 'public' || visibility === 'reader' ? 'team' : 'gm');
}

/**
 * The scopes to announce to, as few as cover everyone who should hear: a wider scope already
 * reaches those of a narrower one, and the GMs hear all of them. Nothing noted is GM-side.
 */
export function scopesToAnnounce(notes: ChangeNotes | undefined): ActivityScope[] {
  const scopes = notes?.scopes ?? new Set<ActivityScope>();
  if (scopes.has('public')) return ['public'];
  const out: ActivityScope[] = [];
  if (scopes.has('player')) out.push('player');
  if (scopes.has('reader')) out.push('reader');
  // The team is a part of what readers (who include commenters) and the GMs can reach.
  if (scopes.has('team') && !scopes.has('reader')) out.push('team');
  return out.length > 0 ? out : ['gm'];
}
