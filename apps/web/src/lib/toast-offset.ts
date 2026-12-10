import { useEffect, useSyncExternalStore } from 'react';

/*
 * Pages with their own fixed bar along the bottom (the phone companion's tab bar) raise the toasts
 * above it while they are open, so a message never covers the tabs.
 */
let raised = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while at least one page asked for the toasts to sit above a bottom bar. */
export function useToastsRaised(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => raised > 0,
    () => false,
  );
}

/** Call from a page with a fixed bottom bar: raises the toasts while it is mounted. */
export function useRaiseToasts() {
  useEffect(() => {
    raised += 1;
    listeners.forEach((listener) => listener());
    return () => {
      raised -= 1;
      listeners.forEach((listener) => listener());
    };
  }, []);
}
