import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { worldManifest } from './companion-manifest';

const publicFile = (path: string) =>
  fileURLToPath(new URL(`../../public/${path}`, import.meta.url));

describe('the companion manifest', () => {
  it('starts at the world’s companion page, inside the app’s scope', () => {
    const manifest = worldManifest('https://atlas.example', { name: 'Aerth', slug: 'aerth' });
    expect(manifest.start_url).toBe('https://atlas.example/w/aerth/companion');
    expect(manifest.start_url.startsWith(manifest.scope)).toBe(true);
    expect(manifest.display).toBe('standalone');
    expect(manifest.name).toBe('Aerth at the table');
  });

  it('shortens a long world name and escapes an odd address', () => {
    const manifest = worldManifest('http://x', {
      name: 'The Seven Kingdoms of Aerth',
      slug: 'a b',
    });
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
    expect(manifest.short_name.endsWith('…')).toBe(true);
    expect(manifest.start_url).toBe('http://x/w/a%20b/companion');
  });

  it('points at icons that exist, with 192 and 512 sizes and a maskable one', () => {
    const manifest = worldManifest('http://x', { name: 'A', slug: 'a' });
    expect(manifest.icons.map((i) => i.sizes)).toEqual(['192x192', '512x512', '512x512']);
    expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    for (const icon of manifest.icons) {
      expect(existsSync(publicFile(icon.src.replace('http://x/', '')))).toBe(true);
    }
  });

  it('the static manifest is valid and starts the app at the companion', () => {
    const file = JSON.parse(readFileSync(publicFile('manifest.webmanifest'), 'utf8')) as {
      start_url: string;
      display: string;
      icons: { src: string; sizes: string }[];
    };
    expect(file.start_url).toBe('/companion');
    expect(file.display).toBe('standalone');
    expect(file.icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(file.icons.some((i) => i.sizes === '512x512')).toBe(true);
    for (const icon of file.icons) expect(existsSync(publicFile(icon.src.slice(1)))).toBe(true);
  });
});
