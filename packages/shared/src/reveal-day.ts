import type { Audience } from './audience';

/*
 * Reveals by in-world date (M100). An entry, a block of an article or a field can wait for a day
 * of the world's calendar. Two things can stand in for "now":
 *
 * - at the table (players and readers inside the app), the world's "today" that the GM sets;
 * - on the public wiki, the latest in-world day among the scenes up to the chapter the reader
 *   says they have reached (see `wikiReaderDay` in wiki.ts).
 *
 * Both are a plain day number or null, and the rule is the same for both, so it lives here: a gate
 * that is not set never holds anything back, and a gate that is set stays shut while there is no
 * "now" to compare it with (the safe side of a spoiler).
 */

/** Is something that waits for `revealDay` open, given the day it is now? */
export function isRevealedByDay(
  revealDay: number | null | undefined,
  today: number | null | undefined,
): boolean {
  if (revealDay === null || revealDay === undefined) return true;
  if (today === null || today === undefined) return false;
  return revealDay <= today;
}

/** The GM (and an editor) always sees what waits for a date; everyone else judges it by `today`. */
export function isShownByDay(
  audience: Audience,
  revealDay: number | null | undefined,
  today: number | null | undefined,
): boolean {
  return audience === 'gm' || isRevealedByDay(revealDay, today);
}
