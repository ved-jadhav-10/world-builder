import { describe, expect, it } from 'vitest';
import { journalToSave } from './journal-save';

describe('journalToSave', () => {
  it('sends nothing before the note has loaded', () => {
    expect(journalToSave(false, '', '')).toBeNull();
    expect(journalToSave(false, 'typed', '')).toBeNull();
  });

  it('sends nothing right after a load, even though the debounced text is still empty', () => {
    // The loaded body is both what the box holds and what the server has.
    expect(journalToSave(true, 'Kept note', 'Kept note')).toBeNull();
  });

  it('sends the typed text once it differs from what was saved', () => {
    expect(journalToSave(true, 'Kept note, more', 'Kept note')).toBe('Kept note, more');
  });

  it('sends a deliberate clear, but never an untouched empty note', () => {
    expect(journalToSave(true, '', 'Kept note')).toBe('');
    expect(journalToSave(true, '', '')).toBeNull();
  });

  it('sends the text again after a failed save', () => {
    expect(journalToSave(true, 'abc', null)).toBe('abc');
  });

  it('sends nothing twice for the same text', () => {
    expect(journalToSave(true, 'abc', 'abc')).toBeNull();
  });
});
