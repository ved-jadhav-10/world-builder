import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportWikiView } from './wiki-publishing-queries';

describe('reportWikiView', () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('sends only the kind of page and the entry, to the wiki that was read', () => {
    const entry = '3f1d2b5e-8a1c-4a43-9a0e-0d3b6f6a9c11';
    reportWikiView('salt-road', { kind: 'entry', target: entry });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/wiki/salt-road/view');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ kind: 'entry', target: entry });
  });

  it('does not send the same page twice in a row, but sends it again later or for another page', () => {
    reportWikiView('salt-road', { kind: 'home' });
    reportWikiView('salt-road', { kind: 'home' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    reportWikiView('salt-road', { kind: 'timeline' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(4000);
    reportWikiView('salt-road', { kind: 'timeline' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
