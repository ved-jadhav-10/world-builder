CREATE TABLE "board_follows" (
	"thread_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"world_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "board_follows_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id"),
	CONSTRAINT "board_follows_mode_chk" CHECK ("board_follows"."mode" IN ('follow', 'mute'))
);
--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, regexp_replace(regexp_replace(body, '\[\[entry:[0-9A-Fa-f-]{36}\]\]', ' ', 'g'), '@\[([^]]*)\]\(user:[^)]*\)', '@\1', 'g'))) STORED;--> statement-breakpoint
ALTER TABLE "board_threads" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, title)) STORED;--> statement-breakpoint
ALTER TABLE "board_follows" ADD CONSTRAINT "board_follows_thread_id_board_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."board_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_follows" ADD CONSTRAINT "board_follows_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_follows" ADD CONSTRAINT "board_follows_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_follows_user_idx" ON "board_follows" USING btree ("world_id","user_id");--> statement-breakpoint
CREATE INDEX "board_posts_search_idx" ON "board_posts" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "board_threads_search_idx" ON "board_threads" USING gin ("search_vector");