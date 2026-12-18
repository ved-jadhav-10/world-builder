ALTER TABLE "comments" DROP CONSTRAINT "comments_one_subject_chk";--> statement-breakpoint
ALTER TABLE "revisions" DROP CONSTRAINT "revisions_one_subject_chk";--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "board_id" uuid;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "item_id" text;--> statement-breakpoint
ALTER TABLE "revisions" ADD COLUMN "board_id" uuid;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revisions" ADD CONSTRAINT "revisions_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_board_idx" ON "comments" USING btree ("board_id","created_at");--> statement-breakpoint
CREATE INDEX "revisions_board_idx" ON "revisions" USING btree ("board_id","created_at");--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_item_chk" CHECK ("comments"."item_id" IS NULL OR "comments"."board_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_one_subject_chk" CHECK (num_nonnulls("comments"."entity_id", "comments"."node_id", "comments"."board_id") = 1);--> statement-breakpoint
ALTER TABLE "revisions" ADD CONSTRAINT "revisions_one_subject_chk" CHECK (num_nonnulls("revisions"."entity_id", "revisions"."node_id", "revisions"."board_id") = 1);