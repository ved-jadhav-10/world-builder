import type { FastifyRequest } from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import { VIEW_AS_HEADER } from '@atlas/shared';
import { auth, type SessionUser } from '../auth';
import { env } from '../env';
import { forbidden, notFound } from '../errors';

/*
 * The site administrator is not a role in the database. It is whoever's account email is in the
 * ADMIN_EMAILS environment setting (read when the server starts), and only while that address is
 * confirmed: anyone can type an address into the sign-up form, so an unconfirmed one proves
 * nothing. In development, where sign-up sends no confirmation mail (email verification is off),
 * the confirmation check is skipped, but never when NODE_ENV is production.
 */

export function isAdminUser(person: Pick<SessionUser, 'email' | 'emailVerified'>): boolean {
  if (!env.adminEmails.includes(person.email.trim().toLowerCase())) return false;
  return person.emailVerified || (!env.isProduction && !env.requireEmailVerification);
}

/**
 * A guard for administrator routes. Everyone else, signed in or not, gets "not found", so the
 * routes cannot be discovered by trying them.
 */
export async function requireAdmin(request: FastifyRequest) {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
  if (!session || !isAdminUser(session.user)) throw notFound('Route');
  request.user = session.user;
}

/**
 * A guard for writes outside a world. A GM previewing the world as a player or reader (the
 * `x-view-as` header) is looking, not acting, so nothing they click may change anything. World
 * routes enforce this in `requireRole`; routes that are not under a world call this instead.
 */
export async function refusePreview(request: FastifyRequest) {
  const viewAs = request.headers[VIEW_AS_HEADER];
  if (viewAs !== undefined && viewAs !== 'gm') {
    throw forbidden('You are previewing the world as someone else. Switch back to make changes.');
  }
}
