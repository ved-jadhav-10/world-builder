import { createAuthClient } from 'better-auth/react';
import {
  forgetCachedUser,
  readCachedUser,
  sessionOrCached,
  writeCachedUser,
} from '@/lib/offline-session';

export const authClient = createAuthClient({
  baseURL: window.location.origin,
  basePath: '/api/auth',
});

type Read = ReturnType<typeof authClient.useSession>;

/**
 * The session, as better-auth reads it, with one difference: with no network, someone who was
 * signed in on this device stays signed in (see offline-session.ts), so the app and the text kept
 * on the device can be opened on a train.
 */
export function useSession(): Read {
  const read = authClient.useSession();
  if (read.data) writeCachedUser(read.data.user);
  else if (!read.isPending && !read.error) forgetCachedUser();
  const data = sessionOrCached(read, readCachedUser());
  return data === read.data ? read : { ...read, data };
}

export const { signIn, signUp, signOut } = authClient;
// Also used straight from the client: requestPasswordReset, resetPassword, changePassword,
// updateUser and deleteUser.
