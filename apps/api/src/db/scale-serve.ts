/*
 * Starts the API without request limits, for timing it (scale-measure.ts). The limits exist to
 * stop scripts, and a timing script is one. Never use this for anything real.
 *
 *   DATABASE_URL=postgres://atlas:atlas@localhost:5432/atlas_scale API_PORT=3192 \
 *     pnpm --filter @atlas/api exec tsx src/db/scale-serve.ts
 */
import { buildApp } from '../app';
import { sql } from './client';
import { env } from '../env';

const app = await buildApp({ logger: { level: 'warn' }, rateLimits: false });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}
await app.listen({ host: env.API_HOST, port: env.API_PORT });
console.info(`API on http://${env.API_HOST}:${env.API_PORT} (request limits off)`);
