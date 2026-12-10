CREATE TABLE "episode_play" (
	"episode_id" text NOT NULL,
	"listener" text NOT NULL,
	"day" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "episode" ADD COLUMN "play_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "episode_play" ADD CONSTRAINT "episode_play_episode_id_episode_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episode"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "episode_play_uq" ON "episode_play" USING btree ("episode_id","listener","day");--> statement-breakpoint
CREATE INDEX "episode_play_created_idx" ON "episode_play" USING btree ("created_at");--> statement-breakpoint
-- Listens already on record: each account that listened 30 seconds or more, or finished, counts as one play.
UPDATE "episode" SET "play_count" = p."plays" FROM (SELECT "episode_id", count(*)::int AS "plays" FROM "playback_state" WHERE "position_ms" >= 30000 OR "status" = 'completed' GROUP BY "episode_id") p WHERE p."episode_id" = "episode"."id";