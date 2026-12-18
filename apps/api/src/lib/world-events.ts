/*
 * The world event bus: how one request tells the open pages of a world that something changed.
 *
 * An event is only a hint to ask again, never content. It names a kind of thing ("handouts",
 * "rolls", "activity", "manuscript") and nothing else: no titles, ids, names or text, so a hidden handout or a
 * GM's private roll cannot leak through the stream. Each page refetches through the normal
 * endpoints, which filter by who is asking. `gmOnly` is not sent either; it only decides which
 * streams are told at all (a change nobody but the GM can see is not announced to players).
 * `userIds` narrows it further, to named people: a hint that someone was notified goes only to
 * them, so nobody else learns of it, not even its timing.
 *
 * This bus lives in the memory of one process, which is right while the API runs as one
 * instance. With several instances, an event published on one would never reach streams held by
 * another; replace `createMemoryBus` with a Postgres LISTEN/NOTIFY version (publish with NOTIFY,
 * and each instance fans out what it hears to its own listeners) behind the same interface.
 */

import type { ActivityScope } from './activity-scope';

export const WORLD_EVENT_TYPES = [
  'handouts',
  'rolls',
  'activity',
  'notifications',
  'manuscript',
  // A world variable changed: pages that show text decided by variables ask for it again.
  'variables',
  // The initiative order the GM shares with players changed (M97). Players and GMs only.
  'initiative',
  // The world's "today" moved (M100): whatever waits for an in-world date may have opened or
  // closed, so every page that shows world content asks again. No day is sent.
  'today',
  // The party board changed (M101): a thread or post was written, edited, removed or moved. A
  // hint for a GM-only thread goes to the GMs alone (scope `gm`); any other, to every member.
  'board',
  // A comment on a board of cards (or its history) changed (M106). A comment on something hidden
  // from players goes to the GM side alone (scope `gm`); any other, to the GMs and players.
  'canvas',
  // Session scheduling changed (M104): a poll, an answer, or a confirmed time. A hint about an
  // open poll goes to the GMs and players (scope `player`); a confirmed or cancelled session
  // is announced to every member (scope `public`).
  'schedule',
] as const;
export type WorldEventType = (typeof WORLD_EVENT_TYPES)[number];

/** What goes over the wire. Exactly this and nothing more. */
export interface WorldEventPayload {
  type: WorldEventType;
}

/**
 * What listeners get: the payload, whether only GMs should be told, and, for something meant
 * for particular people, who. Neither is ever sent over the wire.
 */
export interface WorldEvent extends WorldEventPayload {
  gmOnly: boolean;
  /** When set, only the streams of these people are told; nobody else hears it at all. */
  userIds?: readonly string[];
  /**
   * Narrows who hears it to part of the world (see activity-scope.ts). Set on activity hints and
   * on the manuscript hint; everything else is announced by `gmOnly` alone.
   */
  scope?: ActivityScope;
}

export type WorldEventListener = (event: WorldEvent) => void;

export interface WorldEventBus {
  publish(worldId: string, event: WorldEvent): void;
  /** Returns the function that stops listening. */
  subscribe(worldId: string, listener: WorldEventListener): () => void;
}

export function createMemoryBus(): WorldEventBus {
  const listeners = new Map<string, Set<WorldEventListener>>();
  return {
    publish(worldId, event) {
      for (const listener of [...(listeners.get(worldId) ?? [])]) {
        try {
          listener(event);
        } catch {
          // One broken stream must not stop the others from hearing.
        }
      }
    },
    subscribe(worldId, listener) {
      let set = listeners.get(worldId);
      if (!set) listeners.set(worldId, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0 && listeners.get(worldId) === set) listeners.delete(worldId);
      };
    },
  };
}

let bus: WorldEventBus = createMemoryBus();

/** For tests, and for swapping in a shared bus when there is more than one instance. */
export function setWorldEventBus(next: WorldEventBus) {
  bus = next;
}

/** Tells the open pages of a world to ask again about one kind of thing. */
export function publishWorldEvent(
  worldId: string,
  type: WorldEventType,
  options: { gmOnly?: boolean; userIds?: readonly string[]; scope?: ActivityScope } = {},
) {
  if (options.userIds && options.userIds.length === 0) return;
  bus.publish(worldId, {
    type,
    gmOnly: options.gmOnly ?? options.scope === 'gm',
    ...(options.scope ? { scope: options.scope } : {}),
    ...(options.userIds ? { userIds: [...options.userIds] } : {}),
  });
}

export function subscribeWorld(worldId: string, listener: WorldEventListener): () => void {
  return bus.subscribe(worldId, listener);
}

/** The one place the wire shape is made, so nothing but `type` can ever be sent. */
export function eventPayload(event: WorldEvent): WorldEventPayload {
  return { type: event.type };
}

// ---- Activity ----------------------------------------------------------------

const ACTIVITY_WINDOW_MS = 2000;
/** One window per world and scope, so a burst for one audience never holds back another's. */
const windows = new Map<string, { dirty: boolean }>();

/**
 * "Something changed in this world that this audience may see", for the activity dot and feed, at
 * most once per window per world and scope: the first change goes out at once, and any more
 * inside the window become one trailing event at its end, so a burst of saves is not a burst of
 * refetches and the last one still lands. The windows are separate for each scope: a run of
 * GM-only edits must neither delay nor swallow the next change players can see.
 */
export function publishActivityDebounced(
  worldId: string,
  windowMs = ACTIVITY_WINDOW_MS,
  scope: ActivityScope = 'public',
) {
  const key = `${worldId}|${scope}`;
  const open = windows.get(key);
  if (open) {
    open.dirty = true;
    return;
  }
  const state = { dirty: false };
  windows.set(key, state);
  publishWorldEvent(worldId, 'activity', { scope });
  const close = () => {
    if (!state.dirty) {
      windows.delete(key);
      return;
    }
    state.dirty = false;
    publishWorldEvent(worldId, 'activity', { scope });
    setTimeout(close, windowMs).unref();
  };
  setTimeout(close, windowMs).unref();
}
