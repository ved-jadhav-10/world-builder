import { OWNER_STORAGE_KEY, SESSION_STORAGE_KEY } from '@/lib/offline-keys';

/*
 * Who was last signed in on this device, kept so the app can open with no connection: the session
 * is read from the server, and with no network that read fails, which would look like being
 * signed out. Only the person's id, name and email are kept (never the session token), and only
 * as long as they stay signed in.
 */

export interface CachedUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  emailVerified?: boolean;
}

export function readCachedUser(): CachedUser | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<CachedUser>) : null;
    return parsed && typeof parsed.id === 'string' && typeof parsed.name === 'string'
      ? (parsed as CachedUser)
      : null;
  } catch {
    return null;
  }
}

export function writeCachedUser(user: CachedUser): void {
  try {
    const { id, name, email, image, emailVerified } = user;
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({ id, name, email, image, emailVerified }),
    );
  } catch {
    // Storage may be full or off; the app then needs the network to open, as before.
  }
}

export function forgetCachedUser(): void {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Nothing to forget.
  }
}

export const readOwner = (): string | null => {
  try {
    return localStorage.getItem(OWNER_STORAGE_KEY);
  } catch {
    return null;
  }
};
export const writeOwner = (userId: string | null): void => {
  try {
    if (userId) localStorage.setItem(OWNER_STORAGE_KEY, userId);
    else localStorage.removeItem(OWNER_STORAGE_KEY);
  } catch {
    // As above.
  }
};

/**
 * What the session read shows to the app. A read that failed because the network is gone (an
 * error with no HTTP status) for someone who was signed in here is shown as them still being
 * signed in; a real answer (including "not signed in", a 401) is always believed.
 */
export function sessionOrCached<S extends { user: unknown }>(
  read: { data: S | null; error: unknown; isPending: boolean },
  cached: CachedUser | null,
): S | null {
  if (read.data) return read.data;
  if (read.isPending || !read.error || !cached) return null;
  const status = (read.error as { status?: unknown }).status;
  if (typeof status === 'number' && status > 0) return null;
  return { user: cached, session: null } as unknown as S;
}
