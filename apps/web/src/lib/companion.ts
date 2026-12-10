import type { Handout } from '@atlas/shared';

/*
 * The pure parts of the "At the table" companion page (routes/companion-page.tsx): where it
 * lives, which entry a person says is their character, and which handouts are new to them.
 *
 * Nothing on the server links a player to a character, and a link would need a column, so the
 * choice is kept on this device, per person and world. It is only a pointer: the entry itself is
 * always fetched as the person who is looking, so a character the GM later hides simply stops
 * showing (the page asks the server and gets "not found").
 */

export const companionPath = (base: string) => `${base}/companion`;

/** Is this page the companion? It has its own phone-sized frame instead of the sidebar. */
export const isCompanionPath = (pathname: string, base: string) =>
  pathname === `${base}/companion` || pathname === `${base}/companion/`;

const PREFIX = 'atlas.companion.';
const characterKey = (userId: string, worldId: string) => `${PREFIX}character.${userId}.${worldId}`;
const openedKey = (userId: string, worldId: string) => `${PREFIX}handouts.${userId}.${worldId}`;
const lastWorldKey = (userId: string) => `${PREFIX}last-world.${userId}`;
export const CHARACTER_EVENT = 'atlas-companion-character';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Without storage the choice lasts until the page is closed, and is asked for again.
  }
}

/** The entry this person said is their character in this world, if any. */
export const readMyCharacter = (userId: string, worldId: string): string | null =>
  read(characterKey(userId, worldId));

export function writeMyCharacter(userId: string, worldId: string, entityId: string | null) {
  write(characterKey(userId, worldId), entityId);
  // The same tab hears no "storage" event, so say so ourselves.
  window.dispatchEvent(new Event(CHARACTER_EVENT));
}

/** The world the companion was last opened for, so the installed app can start there. */
export const readLastCompanionWorld = (userId: string): string | null => read(lastWorldKey(userId));
export const writeLastCompanionWorld = (userId: string, slug: string) =>
  write(lastWorldKey(userId), slug);

/** Forgets everything the companion keeps on this device (on sign-out). */
export function clearCompanionPrefs() {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) doomed.push(key);
    }
    doomed.forEach((key) => localStorage.removeItem(key));
  } catch {
    // Nothing to forget.
  }
}

// ---- Handouts -------------------------------------------------------------------------------

/** Handout ids against the stamp of the version this person last opened. */
export type OpenedHandouts = Record<string, string>;

/**
 * A handout changes for the player when the GM shows it again (`revealedAt` moves), so that is
 * the stamp; a handout shown before it had one counts by when it was last edited.
 */
export const handoutStamp = (handout: Handout): string => handout.revealedAt ?? handout.updatedAt;

export const isNewHandout = (handout: Handout, opened: OpenedHandouts): boolean =>
  opened[handout.id] !== handoutStamp(handout);

/** Newest shown first; ties by the order they were made. */
export function newestHandoutsFirst(handouts: readonly Handout[]): Handout[] {
  return [...handouts].sort((a, b) => {
    const byShown = handoutStamp(b).localeCompare(handoutStamp(a));
    return byShown !== 0 ? byShown : b.createdAt.localeCompare(a.createdAt);
  });
}

export function readOpenedHandouts(userId: string, worldId: string): OpenedHandouts {
  try {
    const parsed: unknown = JSON.parse(read(openedKey(userId, worldId)) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([, value]) => typeof value === 'string'),
    ) as OpenedHandouts;
  } catch {
    return {};
  }
}

/** The opened marks after opening one: only handouts that still exist are kept. */
export function withOpened(
  opened: OpenedHandouts,
  handout: Handout,
  current: readonly Handout[],
): OpenedHandouts {
  const live = new Set(current.map((h) => h.id));
  const next: OpenedHandouts = {};
  for (const [id, stamp] of Object.entries(opened)) if (live.has(id)) next[id] = stamp;
  next[handout.id] = handoutStamp(handout);
  return next;
}

export const writeOpenedHandouts = (userId: string, worldId: string, opened: OpenedHandouts) =>
  write(openedKey(userId, worldId), JSON.stringify(opened));
