import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { currentUser, requireSession } from '../../plugins/auth-guard';
import { previewAccountDeletion } from './service';

/** /api/account — what the signed-in person's account holds. Sign-in and deletion are Better Auth's. */
export const accountRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/deletion-preview', { onRequest: requireSession }, async (request) =>
    previewAccountDeletion(currentUser(request).id),
  );
};
