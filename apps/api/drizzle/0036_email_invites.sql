-- Invitations sent to an email address: the address (kept in lower case) and when it was declined.
ALTER TABLE "world_invites" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "world_invites" ADD COLUMN "declined_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "world_invites_email_idx" ON "world_invites" USING btree ("email");
