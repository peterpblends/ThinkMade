ALTER TABLE "episode" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "episode" ADD COLUMN "previous_version" jsonb;