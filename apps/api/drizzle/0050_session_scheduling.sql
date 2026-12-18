CREATE TABLE "session_calendar_feeds" (
	"user_id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_calendar_feeds_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "session_poll_answers" (
	"option_id" uuid NOT NULL,
	"poll_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"answer" text NOT NULL,
	"comment" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_poll_answers_option_id_user_id_pk" PRIMARY KEY("option_id","user_id"),
	CONSTRAINT "session_poll_answers_answer_chk" CHECK ("session_poll_answers"."answer" IN ('yes', 'maybe', 'no'))
);
--> statement-breakpoint
CREATE TABLE "session_poll_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"poll_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"duration_minutes" integer NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "session_poll_options_duration_chk" CHECK ("session_poll_options"."duration_minutes" BETWEEN 15 AND 720)
);
--> statement-breakpoint
CREATE TABLE "session_polls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"entity_id" uuid,
	"label" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"chosen_option_id" uuid,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"reminder_sent_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_polls_status_chk" CHECK ("session_polls"."status" IN ('open', 'closed', 'scheduled', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "session_reminder_optins" (
	"world_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"time_zone" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_reminder_optins_world_id_user_id_pk" PRIMARY KEY("world_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "session_calendar_feeds" ADD CONSTRAINT "session_calendar_feeds_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_poll_answers" ADD CONSTRAINT "session_poll_answers_option_id_session_poll_options_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."session_poll_options"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_poll_answers" ADD CONSTRAINT "session_poll_answers_poll_id_session_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."session_polls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_poll_answers" ADD CONSTRAINT "session_poll_answers_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_poll_options" ADD CONSTRAINT "session_poll_options_poll_id_session_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."session_polls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_polls" ADD CONSTRAINT "session_polls_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_polls" ADD CONSTRAINT "session_polls_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_polls" ADD CONSTRAINT "session_polls_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_reminder_optins" ADD CONSTRAINT "session_reminder_optins_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_reminder_optins" ADD CONSTRAINT "session_reminder_optins_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_poll_answers_poll_idx" ON "session_poll_answers" USING btree ("poll_id");--> statement-breakpoint
CREATE INDEX "session_poll_options_poll_idx" ON "session_poll_options" USING btree ("poll_id","position");--> statement-breakpoint
CREATE INDEX "session_polls_world_idx" ON "session_polls" USING btree ("world_id","status");--> statement-breakpoint
CREATE INDEX "session_polls_starts_idx" ON "session_polls" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "session_optins_user_idx" ON "session_reminder_optins" USING btree ("user_id");