ALTER TABLE "todos" ADD COLUMN "due_on" date;--> statement-breakpoint
ALTER TABLE "todos" ADD COLUMN "priority" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "todos" ADD COLUMN "sort_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Existing tasks keep the order they were added in: a fixed-width counter per world, ending in a
-- letter (never "0") so another key always fits between any two of them.
UPDATE "todos" SET "sort_key" = "ranked"."key" FROM (
  SELECT "id", lpad(row_number() OVER (PARTITION BY "world_id" ORDER BY "created_at", "id")::text, 5, '0') || 'V' AS "key"
  FROM "todos"
) AS "ranked" WHERE "todos"."id" = "ranked"."id";
