CREATE TABLE "content_libraries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_libraries_kind_chk" CHECK ("content_libraries"."kind" IN ('personal', 'shared'))
);
--> statement-breakpoint
CREATE TABLE "content_library_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"library_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"snapshot" jsonb NOT NULL,
	"bytes" integer NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"type_name" text,
	"game_system" text,
	"left_out" boolean DEFAULT false NOT NULL,
	"gm_content" boolean DEFAULT false NOT NULL,
	"source_world_id" uuid,
	"source_world_name" text,
	"added_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_library_items_kind_chk" CHECK ("content_library_items"."kind" IN ('entry', 'table', 'type', 'template'))
);
--> statement-breakpoint
CREATE TABLE "content_library_members" (
	"library_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_library_members_library_id_user_id_pk" PRIMARY KEY("library_id","user_id"),
	CONSTRAINT "content_library_members_role_chk" CHECK ("content_library_members"."role" IN ('editor', 'viewer'))
);
--> statement-breakpoint
ALTER TABLE "content_libraries" ADD CONSTRAINT "content_libraries_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_library_items" ADD CONSTRAINT "content_library_items_library_id_content_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."content_libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_library_items" ADD CONSTRAINT "content_library_items_added_by_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_library_members" ADD CONSTRAINT "content_library_members_library_id_content_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."content_libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_library_members" ADD CONSTRAINT "content_library_members_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_libraries_owner_idx" ON "content_libraries" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "content_libraries_personal_uq" ON "content_libraries" USING btree ("owner_id") WHERE "content_libraries"."kind" = 'personal';--> statement-breakpoint
CREATE INDEX "content_library_items_library_idx" ON "content_library_items" USING btree ("library_id","kind");--> statement-breakpoint
CREATE INDEX "content_library_items_name_idx" ON "content_library_items" USING btree ("library_id",lower("name"));--> statement-breakpoint
CREATE INDEX "content_library_members_user_idx" ON "content_library_members" USING btree ("user_id");