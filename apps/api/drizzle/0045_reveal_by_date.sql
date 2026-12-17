ALTER TABLE "entities" ADD COLUMN "reveal_day" bigint;--> statement-breakpoint
ALTER TABLE "entities" ADD COLUMN "revealed_fields" text[] DEFAULT '{}'::text[] NOT NULL;