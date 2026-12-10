/**
 * What a notes box should send now, or null for nothing. `latest` is what the person has in the box
 * (never the debounced copy, which lags and starts empty), `saved` is what the server has (null after a failed save). Nothing is
 * sent before the saved note has arrived, and nothing when the box still holds what was loaded, so
 * opening a note can never overwrite it with a blank one.
 */
export function journalToSave(
  loaded: boolean,
  latest: string,
  saved: string | null,
): string | null {
  if (!loaded || latest === saved) return null;
  return latest;
}
