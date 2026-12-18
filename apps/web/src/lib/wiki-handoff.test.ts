import { afterEach, describe, expect, it } from 'vitest';
import {
  HANDOFF_LIMIT_MS,
  mountPoint,
  wikiPageReady,
  type HandoffElement,
  type HandoffHost,
} from './wiki-handoff';

function fake(id: string, firstChild: unknown = null) {
  const element = {
    id,
    style: { cssText: '' },
    firstChild,
    removed: false,
    remove() {
      element.removed = true;
    },
  };
  return element;
}
type Fake = ReturnType<typeof fake>;

function host(serverMarkup: boolean) {
  const root = fake('root', serverMarkup ? {} : null);
  const stage = fake('stage');
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  const h: HandoffHost<Fake & HandoffElement> = {
    root,
    makeStage: () => stage,
    later: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  return { h, root, stage, timers };
}

afterEach(() => wikiPageReady());

describe('the hand-off from the server page', () => {
  it('mounts straight into an empty root', () => {
    const { h, root, timers } = host(false);
    expect(mountPoint(h)).toBe(root);
    expect(timers).toHaveLength(0);
    wikiPageReady();
    expect(root.removed).toBe(false);
  });

  it('keeps the server page until the first wiki page is ready, then swaps once', () => {
    const { h, root, stage, timers } = host(true);
    expect(mountPoint(h)).toBe(stage);
    expect(stage.style.cssText).toContain('visibility:hidden');
    expect(root.removed).toBe(false);
    wikiPageReady();
    expect(root.removed).toBe(true);
    expect(stage.id).toBe('root');
    expect(stage.style.cssText).toBe('');
    expect(timers[0]!.cancelled).toBe(true);
    // A second signal changes nothing.
    stage.id = 'other';
    wikiPageReady();
    expect(stage.id).toBe('other');
  });

  it('swaps after the limit if the app never says it is ready', () => {
    const { h, root, stage, timers } = host(true);
    mountPoint(h);
    expect(timers[0]!.ms).toBe(HANDOFF_LIMIT_MS);
    timers[0]!.run();
    expect(root.removed).toBe(true);
    expect(stage.id).toBe('root');
  });
});
