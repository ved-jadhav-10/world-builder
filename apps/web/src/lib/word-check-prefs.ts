/*
 * What one person has chosen for the Word check, remembered in this browser only: the words they
 * watch, and whether the editor marks flagged words as they write.
 */

export const WATCH_KEY = 'atlas.wordcheck.watch';
export const HIGHLIGHT_KEY = 'atlas.wordcheck.highlight';

export function readWatch(): string {
  try {
    return localStorage.getItem(WATCH_KEY) ?? '';
  } catch {
    return '';
  }
}

export function writeWatch(value: string) {
  try {
    localStorage.setItem(WATCH_KEY, value);
  } catch {
    // Without storage the list is just not remembered.
  }
}

export const parseHighlightPref = (raw: string | null) => raw === 'on';

export function readHighlightPref(): boolean {
  try {
    return parseHighlightPref(localStorage.getItem(HIGHLIGHT_KEY));
  } catch {
    return false;
  }
}

export function writeHighlightPref(on: boolean) {
  try {
    localStorage.setItem(HIGHLIGHT_KEY, on ? 'on' : 'off');
  } catch {
    // Without storage the choice is just not remembered.
  }
}
