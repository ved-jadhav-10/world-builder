/*
 * The world event bus: how one request tells the open pages of a world that something changed.
 *
 * An event is only a hint to ask again, never content. It names a kind of thing ("handouts",
 * "rolls", "activity") and nothing else: no titles, ids, names or text, so a hidden handout or a
 * GM's private roll cannot leak through the stream. Each page refetches through the normal
 * endpoints, which filter by who is asking. `gmOnly` is not sent either; it only decides which
 * streams are told at all (a change nobody but the GM can see is not announced to players).
 *
 * This bus lives in the memory of one process, which is right while the API runs as one
 * instance. With several instances, an event published on one would never reach streams held by
 * another; replace `createMemoryBus` with a Postgres LISTEN/NOTIFY version (publish with NOTIFY,
 * and each instance fans out what it hears to its own listeners) behind the same interface.
 */

export const WORLD_EVENT_TYPES = ['handouts', 'rolls', 'activity'] as const;
export type WorldEventType = (typeof WORLD_EVENT_TYPES)[number];

/** What goes over the wire. Exactly this and nothing more. */
export interface WorldEventPayload {
  type: WorldEventType;
}

/** What listeners get: the payload, and whether only GMs should be told. */
export interface WorldEvent extends WorldEventPayload {
  gmOnly: boolean;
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
  options: { gmOnly?: boolean } = {},
) {
  bus.publish(worldId, { type, gmOnly: options.gmOnly ?? false });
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
const windows = new Map<string, { dirty: boolean }>();

/**
 * "Something changed in this world", for the activity dot and feed, at most once per window per
 * world: the first change goes out at once, and any more inside the window become one trailing
 * event at its end, so a burst of saves is not a burst of refetches and the last one still lands.
 */
export function publishActivityDebounced(worldId: string, windowMs = ACTIVITY_WINDOW_MS) {
  const open = windows.get(worldId);
  if (open) {
    open.dirty = true;
    return;
  }
  const state = { dirty: false };
  windows.set(worldId, state);
  publishWorldEvent(worldId, 'activity');
  const close = () => {
    if (!state.dirty) {
      windows.delete(worldId);
      return;
    }
    state.dirty = false;
    publishWorldEvent(worldId, 'activity');
    setTimeout(close, windowMs).unref();
  };
  setTimeout(close, windowMs).unref();
}
