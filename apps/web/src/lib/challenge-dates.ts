import type { ChallengeSummary } from '@atlas/shared';

/** The dates of a challenge in plain words. */
export function challengeDates(challenge: Pick<ChallengeSummary, 'startsOn' | 'endsOn'>) {
  const show = (day: string) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  return challenge.startsOn === challenge.endsOn
    ? show(challenge.startsOn)
    : `${show(challenge.startsOn)} to ${show(challenge.endsOn)}`;
}

export function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}
