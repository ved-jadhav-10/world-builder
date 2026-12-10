CREATE INDEX "comments_world_created_idx" ON "comments" USING btree ("world_id","created_at");--> statement-breakpoint
CREATE INDEX "entities_world_name_idx" ON "entities" USING btree ("world_id",lower("name"),"id") WHERE "entities"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "entities_world_updated_idx" ON "entities" USING btree ("world_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "entities"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "revisions_world_idx" ON "revisions" USING btree ("world_id","created_at");