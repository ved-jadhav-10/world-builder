import { discordPostUrl, type DiscordFile, type DiscordMessage } from '@atlas/shared';
import { env } from '../env';

export interface DiscordPost {
  /** The saved webhook address; checked again before anything is sent. */
  url: string;
  message: DiscordMessage;
  file?: DiscordFile;
}

export interface DiscordSendResult {
  ok: boolean;
  /** What Discord answered with; null when it never answered. */
  status: number | null;
  /** A short explanation for the GM, never containing the address. */
  error: string | null;
}

/** Everything "posted" while tests run, so they can read it without the network. */
export const outbox: DiscordPost[] = [];

/** What the test sender answers with; a test changes it to see a failing Discord. */
export const testOutcome: { mode: 'ok' | 'status' | 'unreachable'; status: number } = {
  mode: 'ok',
  status: 204,
};

const TIMEOUT_MS = 5_000;

function explain(status: number, discordMessage: string | null): string {
  if (status === 404) return 'Discord does not know this webhook. It may have been deleted.';
  if (status === 401 || status === 403) return 'Discord refused the webhook. Check the address.';
  if (status === 429) return 'Discord is asking us to slow down. Try again in a moment.';
  if (status >= 300 && status < 400) return 'Discord redirected the request, so it was not sent.';
  const detail = discordMessage ? `: ${discordMessage.slice(0, 120)}` : '';
  return `Discord answered ${status}${detail}`;
}

async function discordMessageOf(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { message?: unknown };
    return typeof body.message === 'string' ? body.message : null;
  } catch {
    return null;
  }
}

/**
 * Posts one message to one webhook. It never throws and never follows a redirect: the address
 * is re-checked and rebuilt first, so the only place a post can go is a Discord webhook. While
 * tests run nothing leaves the process; the post lands in `outbox` instead.
 */
export async function sendDiscord(post: DiscordPost): Promise<DiscordSendResult> {
  const target = discordPostUrl(post.url);
  if (!target)
    return { ok: false, status: null, error: 'The saved address is not a Discord webhook.' };

  if (env.isTest) {
    outbox.push(post);
    if (testOutcome.mode === 'unreachable') {
      return { ok: false, status: null, error: 'Could not reach Discord.' };
    }
    const status = testOutcome.mode === 'status' ? testOutcome.status : 204;
    const ok = status >= 200 && status < 300;
    return { ok, status, error: ok ? null : explain(status, null) };
  }

  try {
    let init: RequestInit;
    if (post.file) {
      const form = new FormData();
      form.append('payload_json', JSON.stringify(post.message));
      form.append(
        'files[0]',
        new Blob([Buffer.from(post.file.data)], { type: post.file.contentType }),
        post.file.name,
      );
      init = { method: 'POST', body: form };
    } else {
      init = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(post.message),
      };
    }
    const response = await fetch(target, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status >= 200 && response.status < 300) {
      return { ok: true, status: response.status, error: null };
    }
    return {
      ok: false,
      status: response.status,
      error: explain(response.status, await discordMessageOf(response)),
    };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return {
      ok: false,
      status: null,
      error: timedOut ? 'Discord did not answer in time.' : 'Could not reach Discord.',
    };
  }
}
