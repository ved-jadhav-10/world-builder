CREATE TABLE "wiki_page_passwords" (
	"entity_id" uuid PRIMARY KEY NOT NULL,
	"world_id" uuid NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "worlds" ADD COLUMN "wiki_search_engines" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "wiki_page_passwords" ADD CONSTRAINT "wiki_page_passwords_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_page_passwords" ADD CONSTRAINT "wiki_page_passwords_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wiki_page_passwords_world_idx" ON "wiki_page_passwords" USING btree ("world_id");