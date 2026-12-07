import { describe, expect, it } from 'vitest';
import { DEFAULT_PLOT_VIEW_PREFS, parsePlotViewPrefs } from './plot-view-prefs';

describe('plot board view preferences', () => {
  it('reads saved choices', () => {
    expect(
      parsePlotViewPrefs('{"view":"timeline","storyOrder":true,"calendarId":"cal-1"}'),
    ).toEqual({ view: 'timeline', storyOrder: true, calendarId: 'cal-1' });
  });

  it('starts on the grid with nothing extra', () => {
    expect(parsePlotViewPrefs(null)).toEqual(DEFAULT_PLOT_VIEW_PREFS);
    expect(DEFAULT_PLOT_VIEW_PREFS).toEqual({ view: 'grid', storyOrder: false, calendarId: null });
  });

  it('falls back for junk or unknown values', () => {
    expect(parsePlotViewPrefs('not json')).toEqual(DEFAULT_PLOT_VIEW_PREFS);
    expect(parsePlotViewPrefs('{"view":"cube","storyOrder":"yes","calendarId":5}')).toEqual(
      DEFAULT_PLOT_VIEW_PREFS,
    );
    expect(parsePlotViewPrefs('{"view":"timeline","calendarId":""}')).toEqual({
      view: 'timeline',
      storyOrder: false,
      calendarId: null,
    });
  });
});
