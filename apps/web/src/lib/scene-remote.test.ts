import { describe, expect, it } from 'vitest';
import type { RichTextDoc } from '@atlas/shared';
import { bodyKey, remoteChange } from './scene-remote';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...text: string[]): RichTextDoc => ({ type: 'doc', content: text.map(para) });

describe('remoteChange', () => {
  it('sees nothing in a refetch of the same text, or in our own save coming back', () => {
    const body = doc('The harbour was quiet.');
    expect(remoteChange(bodyKey(body), structuredClone(body), false)).toBe('same');
    expect(remoteChange(bodyKey(body), structuredClone(body), true)).toBe('same');
    expect(remoteChange(bodyKey(null), null, false)).toBe('same');
  });

  it('does not mind the order the database returns keys in', () => {
    const known = bodyKey({ type: 'doc', content: [{ type: 'text', text: 'a', marks: [] }] });
    const incoming = { content: [{ marks: [], text: 'a', type: 'text' }], type: 'doc' };
    expect(remoteChange(known, incoming as RichTextDoc, false)).toBe('same');
  });

  it('starts again from the new text when nothing is unsaved here', () => {
    expect(remoteChange(bodyKey(doc('Before')), doc('Restored'), false)).toBe('reload');
    expect(remoteChange(bodyKey(doc('Before')), null, false)).toBe('reload');
    expect(remoteChange(bodyKey(null), doc('Restored'), false)).toBe('reload');
  });

  it('asks, and never overwrites, when there is unsaved or unsent text here', () => {
    expect(remoteChange(bodyKey(doc('Before')), doc('Restored'), true)).toBe('ask');
  });

  describe('while a save is in flight', () => {
    const old = doc('Before');
    const sent = doc('Before, and more');
    const superseded = new Set([bodyKey(old)]);

    it('takes a read of the text our own save is replacing for nothing', () => {
      expect(remoteChange(bodyKey(sent), old, true, superseded)).toBe('same');
    });

    it('still asks about a real change made elsewhere', () => {
      expect(remoteChange(bodyKey(sent), doc('Restored elsewhere'), true, superseded)).toBe('ask');
    });

    it('still sees the text being sent coming back as the same', () => {
      expect(remoteChange(bodyKey(sent), structuredClone(sent), true, superseded)).toBe('same');
    });
  });

  it('keeps the old behaviour when no save is in flight (no superseded texts passed)', () => {
    const known = bodyKey(doc('Mine'));
    expect(remoteChange(known, doc('Before'), true)).toBe('ask');
    expect(remoteChange(known, doc('Before'), true, new Set())).toBe('ask');
    expect(remoteChange(known, doc('Before'), false)).toBe('reload');
  });
});
