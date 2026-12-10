import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  audienceExportQuerySchema,
  bookSettingsSchema,
  epubExportQuerySchema,
  manuscriptExportQuerySchema,
  scriptExportQuerySchema,
} from '@atlas/shared';
import { db } from '../../db/client';
import { limits } from '../../lib/rate-limits';
import { currentUser, currentWorldId, requireRole } from '../../plugins/auth-guard';
import { buildBookPdf } from './book-pdf';
import { buildManuscriptDocx } from './docx';
import { buildManuscriptEpub } from './epub';
import { buildFoundryExport } from './foundry';
import { buildGameDevZip } from './gamedev';
import { buildMarkdownZip } from './markdown';
import { buildManuscriptPdf, buildStoryBiblePdf } from './pdf';
import { buildScriptExport } from './script';
import { exportWorld } from './service';

export const exportRoutes: FastifyPluginAsyncZod = async (app) => {
  // Exports include GM-only content, so they need edit rights.
  app.get(
    '/export',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: { querystring: audienceExportQuerySchema },
    },
    async (request, reply) => {
      const audience = request.query.audience ?? 'gm';
      const data = await exportWorld(db, currentWorldId(request), audience);
      const date = data.exportedAt.slice(0, 10);
      const suffix = audience === 'gm' ? '' : `-${audience}`;
      return reply
        .header(
          'content-disposition',
          `attachment; filename="${data.world.slug}${suffix}-${date}.json"`,
        )
        .send(data);
    },
  );

  // The same world as Markdown notes (for Obsidian and other note apps), with pictures and JSON.
  app.get(
    '/export/markdown',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: { querystring: audienceExportQuerySchema },
    },
    async (request, reply) => {
      const { filename, data } = await buildMarkdownZip(
        db,
        currentWorldId(request),
        request.query.audience,
      );
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="${filename}"`)
        .send(Buffer.from(data));
    },
  );
  // The world as plain files for game engines: JSON and a schema per type, and Unity, Godot and
  // Unreal helpers. Like the other exports it takes an audience.
  app.get(
    '/export/gamedev',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: { querystring: audienceExportQuerySchema },
    },
    async (request, reply) => {
      const { filename, data } = await buildGameDevZip(
        db,
        currentWorldId(request),
        request.query.audience,
      );
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="${filename}"`)
        .send(Buffer.from(data));
    },
  );
  // The world as a Foundry VTT module: a zip with journal, scene and table packs and the pictures.
  // It is streamed from a work folder, so a big world is never held in memory whole.
  app.get(
    '/export/foundry',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: { querystring: audienceExportQuerySchema },
    },
    async (request, reply) => {
      const { filename, stream } = await buildFoundryExport(
        db,
        currentWorldId(request),
        request.query.audience,
      );
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="${filename}"`)
        .send(stream);
    },
  );

  // The manuscript as a Word document. It holds every scene, GM-only ones included.
  app.get(
    '/export/manuscript.docx',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: { querystring: manuscriptExportQuerySchema },
    },
    async (request, reply) => {
      const { filename, data } = await buildManuscriptDocx(db, currentWorldId(request), {
        ...request.query,
        author: request.query.author ?? currentUser(request).name,
      });
      return reply
        .header(
          'content-type',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        )
        .header(
          'content-disposition',
          `attachment; filename="manuscript.docx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        )
        .send(data);
    },
  );

  // The manuscript as an EPUB, for e-readers. Like the Word export it holds every scene.
  app.get(
    '/export/manuscript.epub',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: { querystring: epubExportQuerySchema },
    },
    async (request, reply) => {
      const { filename, data } = await buildManuscriptEpub(db, currentWorldId(request), {
        bookId: request.query.bookId,
        author: request.query.author ?? currentUser(request).name,
        leaveOutSecrets: request.query.leaveOutSecrets,
      });
      return reply
        .header('content-type', 'application/epub+zip')
        .header(
          'content-disposition',
          'attachment; filename="manuscript.epub"; filename*=UTF-8\'\'' +
            encodeURIComponent(filename),
        )
        .send(Buffer.from(data));
    },
  );

  // The manuscript as a PDF, in the same two layouts as the Word export.
  app.get(
    '/export/manuscript.pdf',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: { querystring: manuscriptExportQuerySchema },
    },
    async (request, reply) => {
      const { filename, data } = await buildManuscriptPdf(db, currentWorldId(request), {
        ...request.query,
        author: request.query.author ?? currentUser(request).name,
      });
      return reply
        .header('content-type', 'application/pdf')
        .header(
          'content-disposition',
          'attachment; filename="manuscript.pdf"; filename*=UTF-8\'\'' +
            encodeURIComponent(filename),
        )
        .send(data);
    },
  );

  // The manuscript as a screenplay (Fountain) or a comic script: structure to adapt, not a rewrite.
  app.get(
    '/export/manuscript-script',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: { querystring: scriptExportQuerySchema },
    },
    async (request, reply) => {
      const { filename, data, contentType } = await buildScriptExport(db, currentWorldId(request), {
        kind: request.query.kind,
        bookId: request.query.bookId,
        leaveOutSecrets: request.query.leaveOutSecrets,
        author: request.query.author ?? currentUser(request).name,
      });
      return reply
        .header('content-type', `${contentType}; charset=utf-8`)
        .header(
          'content-disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        )
        .send(data);
    },
  );

  // The chosen entries as a printable book ("Publish as a book"). It is a POST because the choices
  // (a list of entries, the licences) are a document, not a query. `?preview=true` answers inline
  // so the page can show it; either way the audience is settled on the server, so a book "as
  // players see it" holds only what the player export would. Skipped entries are counted in
  // `x-book-skipped`.
  app.post(
    '/export/book.pdf',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: {
        body: bookSettingsSchema,
        querystring: z.object({ preview: z.stringbool().optional() }),
      },
    },
    async (request, reply) => {
      const settings = {
        ...request.body,
        author: request.body.author || currentUser(request).name,
      };
      const { filename, data, skipped, entries } = await buildBookPdf(
        db,
        currentWorldId(request),
        settings,
      );
      const disposition = request.query.preview ? 'inline' : 'attachment';
      return reply
        .header('content-type', 'application/pdf')
        .header(
          'content-disposition',
          `${disposition}; filename="book.pdf"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        )
        .header('x-book-skipped', String(skipped))
        .header('x-book-entries', String(entries))
        .send(data);
    },
  );

  // Every entry, the timeline and the manuscript outline as a printable reference. By default it
  // holds GM-only material, so it needs edit rights; `?audience=` hands out a copy with only what
  // that audience can see (and no manuscript outline), by the same redaction as the JSON export.
  app.get(
    '/export/story-bible.pdf',
    {
      onRequest: requireRole('editor'),
      config: limits.export,
      schema: { querystring: audienceExportQuerySchema },
    },
    async (request, reply) => {
      const { filename, data } = await buildStoryBiblePdf(
        db,
        currentWorldId(request),
        request.query.audience,
      );
      return reply
        .header('content-type', 'application/pdf')
        .header(
          'content-disposition',
          'attachment; filename="story-bible.pdf"; filename*=UTF-8\'\'' +
            encodeURIComponent(filename),
        )
        .send(data);
    },
  );
};
