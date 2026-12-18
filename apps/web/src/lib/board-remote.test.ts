import { describe, expect, it } from 'vitest';
import { boardRemoteChange } from './board-remote';

const base = { serverVersion: 5, knownVersion: 4, saving: false, stopped: false, unsaved: false };

describe('boardRemoteChange', () => {
  it('reloads a board changed elsewhere when nothing is unsaved here', () => {
    expect(boardRemoteChange(base)).toBe('reload');
  });

  it('shows a conflict instead of replacing unsaved changes', () => {
    expect(boardRemoteChange({ ...base, unsaved: true })).toBe('conflict');
  });

  it('does nothing when the server still holds the version this page has', () => {
    expect(boardRemoteChange({ ...base, serverVersion: 4 })).toBe('none');
  });

  it('does nothing for an older answer that crossed our own save', () => {
    expect(boardRemoteChange({ ...base, serverVersion: 3, knownVersion: 4 })).toBe('none');
  });

  it('waits while a save is in flight and does nothing once saving has stopped', () => {
    expect(boardRemoteChange({ ...base, saving: true })).toBe('none');
    expect(boardRemoteChange({ ...base, stopped: true })).toBe('none');
  });
});
