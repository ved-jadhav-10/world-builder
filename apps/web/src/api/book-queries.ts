import type { BookSettingsInput, World } from '@atlas/shared';

/** The book as a PDF, and how many of the chosen entries were left out for the audience. */
export interface BookResult {
  blob: Blob;
  skipped: number;
  entries: number;
}

/**
 * Asks the server to make the book. The server settles the audience (players get only what the
 * players' export would hold), so what comes back is exactly what would be printed.
 */
export async function makeBook(
  world: World,
  settings: BookSettingsInput,
  preview: boolean,
): Promise<BookResult> {
  const response = await fetch(
    `/api/worlds/${world.id}/export/book.pdf${preview ? '?preview=true' : ''}`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(settings),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? 'Could not make the book');
  }
  return {
    blob: await response.blob(),
    skipped: Number(response.headers.get('x-book-skipped') ?? 0),
    entries: Number(response.headers.get('x-book-entries') ?? 0),
  };
}

/** Saves a PDF the browser has in memory. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  link.click();
  URL.revokeObjectURL(url);
}
