import { describe, expect, it } from 'vitest';
import {
  GM_WIDGET_LABELS,
  GM_WIDGET_TYPES,
  gmScreenSchema,
  gmWidgetSchema,
} from './schemas/gm-screen';
import {
  handoutCreateSchema,
  handoutListQuerySchema,
  handoutUpdateSchema,
} from './schemas/handouts';
import { nodeUpdateSchema } from './schemas/manuscript';

describe('the Handouts widget on the GM screen', () => {
  it('is a widget type with a label', () => {
    expect(GM_WIDGET_TYPES).toContain('handouts');
    expect(GM_WIDGET_LABELS.handouts).toBe('Handouts');
    // Every type has a label, so the "Add widget" menu never shows a blank.
    for (const type of GM_WIDGET_TYPES) expect(GM_WIDGET_LABELS[type]).toBeTruthy();
  });

  it('needs nothing but an id, and keeps an optional title', () => {
    expect(gmWidgetSchema.parse({ id: 'h', type: 'handouts' })).toEqual({
      id: 'h',
      type: 'handouts',
      title: '',
    });
    expect(gmWidgetSchema.parse({ id: 'h', type: 'handouts', title: 'Tonight' }).title).toBe(
      'Tonight',
    );
  });

  it('sits in a screen beside the others, with the usual limits', () => {
    const screen = gmScreenSchema.parse({
      widgets: [
        { id: 'a', type: 'dice' },
        { id: 'b', type: 'handouts' },
      ],
    });
    expect(screen.widgets.map((w) => w.type)).toEqual(['dice', 'handouts']);
    expect(
      gmScreenSchema.safeParse({
        widgets: [
          { id: 'same', type: 'handouts' },
          { id: 'same', type: 'handouts' },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('handout ties', () => {
  const id = '5b1b0a3e-2f0e-4d6a-9d45-0a1f6f1f0c11';

  it('default to nothing when a handout is made', () => {
    expect(handoutCreateSchema.parse({ title: 'Letter' })).toMatchObject({
      entityId: null,
      sceneId: null,
      mapFeatureId: null,
    });
  });

  it('take an id or null, and are left alone when not given on an update', () => {
    expect(
      handoutCreateSchema.parse({ title: 'x', entityId: id, sceneId: id, mapFeatureId: id }),
    ).toMatchObject({ entityId: id, sceneId: id, mapFeatureId: id });
    expect(handoutUpdateSchema.parse({ title: 'y' })).toEqual({ title: 'y' });
    expect(handoutUpdateSchema.parse({ entityId: null })).toEqual({ entityId: null });
    expect(handoutUpdateSchema.safeParse({ sceneId: 'not-an-id' }).success).toBe(false);
  });

  it('can be asked for by one tie at a time', () => {
    expect(handoutListQuerySchema.parse({ entityId: id })).toEqual({ entityId: id });
    expect(handoutListQuerySchema.parse({})).toEqual({});
    expect(handoutListQuerySchema.safeParse({ mapFeatureId: 'x' }).success).toBe(false);
  });
});

describe('scene soundtrack links', () => {
  it('follow the same rules as an entry soundtrack', () => {
    const ok = [{ label: 'Theme', url: 'https://open.spotify.com/track/abc' }];
    expect(nodeUpdateSchema.parse({ soundtrack: ok }).soundtrack).toEqual(ok);
    expect(nodeUpdateSchema.parse({ soundtrack: [] }).soundtrack).toEqual([]);
    expect(nodeUpdateSchema.parse({}).soundtrack).toBeUndefined();
    expect(
      nodeUpdateSchema.safeParse({ soundtrack: [{ label: '', url: 'javascript:alert(1)' }] })
        .success,
    ).toBe(false);
    const many = Array.from({ length: 41 }, () => ({ label: '', url: 'https://example.com/a' }));
    expect(nodeUpdateSchema.safeParse({ soundtrack: many }).success).toBe(false);
  });
});
