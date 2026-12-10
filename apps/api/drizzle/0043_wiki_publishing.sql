CREATE TABLE "wiki_follows" (
	"world_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"email_digest" boolean DEFAULT false NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_digest_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wiki_follows_world_id_user_id_pk" PRIMARY KEY("world_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "wiki_updates" (
	"world_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wiki_updates_world_id_entity_id_pk" PRIMARY KEY("world_id","entity_id")
);
--> statement-breakpoint
CREATE TABLE "wiki_views" (
	"world_id" uuid NOT NULL,
	"day" date NOT NULL,
	"kind" text NOT NULL,
	"target" text DEFAULT '' NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "wiki_views_world_id_day_kind_target_pk" PRIMARY KEY("world_id","day","kind","target")
);
--> statement-breakpoint
CREATE TABLE "wiki_visitors" (
	"world_id" uuid NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "wiki_visitors_world_id_day_pk" PRIMARY KEY("world_id","day")
);
--> statement-breakpoint
ALTER TABLE "worlds" ADD COLUMN "wiki_listed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "wiki_follows" ADD CONSTRAINT "wiki_follows_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_follows" ADD CONSTRAINT "wiki_follows_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_updates" ADD CONSTRAINT "wiki_updates_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_updates" ADD CONSTRAINT "wiki_updates_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_views" ADD CONSTRAINT "wiki_views_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_visitors" ADD CONSTRAINT "wiki_visitors_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wiki_follows_user_idx" ON "wiki_follows" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "wiki_updates_world_idx" ON "wiki_updates" USING btree ("world_id","created_at");
--> statement-breakpoint
-- Followers hear about an entry once it can be read on the public wiki: a new public entry, an
-- entry made public, one whose chapter gate is removed, or one restored from the Trash. A trigger
-- sees every way an entry changes (the editor, bulk edits, imports, restores), and writes nothing
-- unless the world has a follower. An entry noted in the last 7 days is not noted again, so
-- flipping it private and public does not nag anyone.
CREATE FUNCTION "wiki_note_public_entry"() RETURNS trigger AS $$
BEGIN
  IF NEW.visibility = 'public' AND NEW.reveal_node_id IS NULL AND NEW.deleted_at IS NULL
     AND (TG_OP = 'INSERT' OR NOT (OLD.visibility = 'public' AND OLD.reveal_node_id IS NULL AND OLD.deleted_at IS NULL))
     AND EXISTS (SELECT 1 FROM "wiki_follows" WHERE "world_id" = NEW.world_id) THEN
    INSERT INTO "wiki_updates" ("world_id", "entity_id", "created_at")
    VALUES (NEW.world_id, NEW.id, now())
    ON CONFLICT ("world_id", "entity_id") DO UPDATE SET "created_at" = now()
      WHERE "wiki_updates"."created_at" < now() - interval '7 days';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "entities_wiki_note" AFTER INSERT OR UPDATE OF "visibility", "reveal_node_id", "deleted_at" ON "entities" FOR EACH ROW EXECUTE FUNCTION "wiki_note_public_entry"();
