import { useState } from 'react';

/*
 * How one person likes a plot board: the grid or the timeline, whether the story-order lines are
 * drawn, and which calendar the timeline's dates are written in. Remembered per board in this
 * browser and never sent to the server.
 */

export const PLOT_VIEWS = ['grid', 'timeline'] as const;
export type PlotView = (typeof PLOT_VIEWS)[number];

export interface PlotViewPrefs {
  view: PlotView;
  /** Draw lines between a storyline's cards in the order the story tells them. */
  storyOrder: boolean;
  /** An extra calendar's id, or null for the world's own. */
  calendarId: string | null;
}

export const DEFAULT_PLOT_VIEW_PREFS: PlotViewPrefs = {
  view: 'grid',
  storyOrder: false,
  calendarId: null,
};

const key = (worldId: string, boardId: string) => `atlas.plot-view.${worldId}.${boardId}`;

/** Reads saved choices, ignoring anything that is not a known value. */
export function parsePlotViewPrefs(raw: string | null): PlotViewPrefs {
  try {
    const value = raw ? (JSON.parse(raw) as Partial<Record<keyof PlotViewPrefs, unknown>>) : {};
    return {
      view: PLOT_VIEWS.find((v) => v === value.view) ?? DEFAULT_PLOT_VIEW_PREFS.view,
      storyOrder: value.storyOrder === true,
      calendarId:
        typeof value.calendarId === 'string' && value.calendarId.length > 0
          ? value.calendarId
          : null,
    };
  } catch {
    return DEFAULT_PLOT_VIEW_PREFS;
  }
}

function read(worldId: string, boardId: string): PlotViewPrefs {
  try {
    return parsePlotViewPrefs(localStorage.getItem(key(worldId, boardId)));
  } catch {
    return DEFAULT_PLOT_VIEW_PREFS;
  }
}

export function usePlotViewPrefs(worldId: string, boardId: string) {
  const [prefs, setPrefs] = useState<PlotViewPrefs>(() => read(worldId, boardId));
  function update(patch: Partial<PlotViewPrefs>) {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      localStorage.setItem(key(worldId, boardId), JSON.stringify(next));
    } catch {
      // Storage that will not save only means the choice lasts for this visit.
    }
  }
  return [prefs, update] as const;
}
