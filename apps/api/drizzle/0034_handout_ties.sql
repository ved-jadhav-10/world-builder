-- Handouts tied to an entry, a manuscript scene or a map pin (each cleared if that goes), and
-- soundtrack links on manuscript scenes.
ALTER TABLE "handouts" ADD COLUMN "entity_id" uuid;--> statement-breakpoint
ALTER TABLE "handouts" ADD COLUMN "scene_id" uuid;--> statement-breakpoint
ALTER TABLE "handouts" ADD COLUMN "map_feature_id" uuid;--> statement-breakpoint
ALTER TABLE "manuscript_nodes" ADD COLUMN "soundtrack" jsonb;--> statement-breakpoint
ALTER TABLE "handouts" ADD CONSTRAINT "handouts_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handouts" ADD CONSTRAINT "handouts_scene_id_manuscript_nodes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."manuscript_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handouts" ADD CONSTRAINT "handouts_map_feature_id_map_features_id_fk" FOREIGN KEY ("map_feature_id") REFERENCES "public"."map_features"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "handouts_entity_idx" ON "handouts" USING btree ("entity_id");--> statement-breakpoint
CREATE INDEX "handouts_scene_idx" ON "handouts" USING btree ("scene_id");--> statement-breakpoint
CREATE INDEX "handouts_map_feature_idx" ON "handouts" USING btree ("map_feature_id");