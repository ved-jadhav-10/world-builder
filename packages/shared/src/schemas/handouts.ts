import { z } from 'zod';
import { idSchema, visibilitySchema, type Visibility } from './common';

export const MAX_HANDOUT_BYTES = 25 * 1024 * 1024;

const titleSchema = z.string().trim().min(1, 'Give the handout a title').max(120);
const bodySchema = z.string().trim().max(10_000);

/** What a handout is tied to: an entry, a manuscript scene and a map pin, each optional. */
const tieShape = {
  entityId: idSchema.nullable(),
  sceneId: idSchema.nullable(),
  mapFeatureId: idSchema.nullable(),
};

export const handoutCreateSchema = z.object({
  title: titleSchema,
  /** Plain text shown beside or under the picture: a letter, a riddle, a rumour. */
  body: bodySchema.default(''),
  /** New handouts are the GM's until revealed. */
  visibility: visibilitySchema.default('gm'),
  entityId: tieShape.entityId.default(null),
  sceneId: tieShape.sceneId.default(null),
  mapFeatureId: tieShape.mapFeatureId.default(null),
});
export type HandoutCreateInput = z.input<typeof handoutCreateSchema>;

export const handoutUpdateSchema = z.object({
  title: titleSchema.optional(),
  body: bodySchema.optional(),
  visibility: visibilitySchema.optional(),
  entityId: tieShape.entityId.optional(),
  sceneId: tieShape.sceneId.optional(),
  mapFeatureId: tieShape.mapFeatureId.optional(),
});
export type HandoutUpdateInput = z.input<typeof handoutUpdateSchema>;

export const handoutParamsSchema = z.object({ worldId: idSchema, id: idSchema });

/** `GET /handouts?entityId=`: only the handouts tied to one entry, scene or pin. */
export const handoutListQuerySchema = z.object({
  entityId: idSchema.optional(),
  sceneId: idSchema.optional(),
  mapFeatureId: idSchema.optional(),
});
export type HandoutListQuery = z.infer<typeof handoutListQuerySchema>;

/** Whether a handout has been shown to anyone besides the GM. */
export const isRevealed = (visibility: Visibility): boolean =>
  visibility !== 'gm' && visibility !== 'hidden';
