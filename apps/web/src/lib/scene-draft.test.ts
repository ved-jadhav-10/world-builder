import { describe, expect, it } from 'vitest';
import type { RichTextDoc } from '@atlas/shared';
import { restStart } from './live-rest';
import { bodyKey, remoteChange } from './scene-remote';
import { draftAsLeftover, type SceneDraft } from './scene-draft';

const doc = (text: string) =>
  ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  }) as RichTextDoc;
const draft = (body: RichTextDoc | null, known: RichTextDoc | null): SceneDraft => ({
  body,
  known,
  at: 1,
});

describe('a scene draft kept because the network was down', () => {
  it('is nothing when there is none', () => {
    expect(draftAsLeftover(null)).toBeNull();
    expect(draftAsLeftover(undefined)).toBeNull();
  });

  it('starts the page from the draft, weighed against the text it was written on', () => {
    const kept = draft(doc('Mine, written on the train.'), doc('Before.'));
    const start = restStart(draftAsLeftover(kept), doc('Before.'));
    expect(start.body).toEqual(kept.body);
    expect(start.known).toEqual(doc('Before.'));
    // The server still has that text: nothing was changed elsewhere, so it can simply be saved.
    expect(remoteChange(bodyKey(start.known), doc('Before.'), true)).toBe('same');
  });

  it('asks the writer when the scene was changed elsewhere meanwhile', () => {
    const kept = draft(doc('Mine.'), doc('Before.'));
    const start = restStart(draftAsLeftover(kept), doc('Restored by someone.'));
    expect(start.body).toEqual(kept.body);
    expect(remoteChange(bodyKey(start.known), doc('Restored by someone.'), true)).toBe('ask');
  });

  it('is no conflict when the server already has the draft’s text', () => {
    const kept = draft(doc('Same.'), doc('Before.'));
    const start = restStart(draftAsLeftover(kept), doc('Same.'));
    expect(start.known).toEqual(start.body);
  });

  it('can be a draft that emptied the scene', () => {
    const kept = draft(null, doc('Before.'));
    const start = restStart(draftAsLeftover(kept), doc('Before.'));
    expect(start.body).toBeNull();
    expect(bodyKey(start.body)).not.toBe(bodyKey(start.known));
  });
});
