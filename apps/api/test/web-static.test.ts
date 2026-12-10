import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * How the built web app is served (WEB_DIST): the service worker and the page that names the
 * built files must never be kept by the browser's HTTP cache, or a new version would not be
 * noticed; hashed files may be. Needs its own process environment, so the app is imported after
 * WEB_DIST is set.
 */

import type { TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  const dist = mkdtempSync(join(tmpdir(), 'atlas-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>app</title>');
  writeFileSync(join(dist, 'sw.js'), 'self.addEventListener("fetch", () => {});');
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), 'export {};');
  process.env.WEB_DIST = dist;
  const { buildApp } = await import('../src/app');
  app = (await buildApp()) as TestApp;
});
afterAll(() => app?.close());

describe('serving the built app', () => {
  it('asks the browser to check the service worker every time', async () => {
    const response = await app.inject({ method: 'GET', url: '/sw.js' });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.headers['content-type']).toContain('javascript');
  });

  it('asks the browser to check the front page every time, whichever address it is opened by', async () => {
    for (const url of ['/', '/index.html', '/worlds/anything']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['cache-control'], url).toBe('no-cache');
    }
  });

  it('lets built files with a hash in their name be kept', async () => {
    const response = await app.inject({ method: 'GET', url: '/assets/index-abc123.js' });
    expect(response.headers['cache-control']).toContain('max-age=3600');
  });

  it('does not answer an API address with the front page', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/no-such-thing' });
    expect(response.statusCode).toBe(404);
  });
});
