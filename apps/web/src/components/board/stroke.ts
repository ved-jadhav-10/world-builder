import { DRAWING_INK, type DrawingWidth } from '@atlas/shared';

export const WIDTH_LABELS: Record<DrawingWidth, string> = { 2: 'Thin', 4: 'Medium', 8: 'Thick' };

/** The colour a stroke is painted in: "ink" follows the theme. */
export const strokeColor = (color: string) => (color === DRAWING_INK ? 'var(--note-ink)' : color);
