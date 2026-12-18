import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { MeResponse } from '@atlas/shared';
import { isAdminUser } from '../../lib/admin';
import { currentUser, requireSession } from '../../plugins/auth-guard';
import { previewAccountDeletion } from './service';

/** /api/account — what the signed-in person's account holds. Sign-in and deletion are Better Auth's. */
export const accountRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/deletion-preview', { onRequest: requireSession }, async (request) =>
    previewAccountDeletion(currentUser(request).id),
  );

  /** Who is asking, and whether they are a site administrator (see lib/admin.ts). */
  app.get('/me', { onRequest: requireSession }, async (request): Promise<MeResponse> => {
    const person = currentUser(request);
    return { id: person.id, name: person.name, email: person.email, isAdmin: isAdminUser(person) };
  });
};
