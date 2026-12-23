CREATE TABLE "platform_provider" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"secrets" text NOT NULL,
	"secret_hints" jsonb NOT NULL,
	"priority" integer NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_provider_channel_check" CHECK ("platform_provider"."channel" in ('email', 'whatsapp', 'sms', 'storage')),
	CONSTRAINT "platform_provider_priority_check" CHECK ("platform_provider"."priority" between 1 and 10),
	CONSTRAINT "platform_provider_settings_check" CHECK (jsonb_typeof("platform_provider"."settings") = 'object'),
	CONSTRAINT "platform_provider_secrets_sealed_check" CHECK ("platform_provider"."secrets" ~ '^v1\.')
);
--> statement-breakpoint
CREATE TABLE "platform_provider_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" uuid NOT NULL,
	"summary" text NOT NULL,
	"actor_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "platform_provider_event_actor_check" CHECK (length("platform_provider_event"."actor_id") > 0)
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "pinned_provider" text;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "sending_provider" text;--> statement-breakpoint
ALTER TABLE "platform_provider_event" ADD CONSTRAINT "platform_provider_event_provider_id_platform_provider_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."platform_provider"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_provider_channel_idx" ON "platform_provider" USING btree ("channel","priority");--> statement-breakpoint
CREATE INDEX "platform_provider_event_provider_idx" ON "platform_provider_event" USING btree ("provider_id","at");
--> statement-breakpoint
-- Hand-written. A provider's history is append-only.
CREATE TRIGGER platform_provider_event_no_update_delete BEFORE UPDATE OR DELETE ON "platform_provider_event"
  FOR EACH ROW EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE TRIGGER platform_provider_event_no_truncate BEFORE TRUNCATE ON "platform_provider_event"
  FOR EACH STATEMENT EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
-- Hand-written. Messages already being retried were tried on the configured provider, whose last answer may have been
-- uncertain: those stay pinned to it, so turning on a global provider never sends them a second time elsewhere.
-- Both tables force row-level security, which would hide every row from a migration with no tenant set: lifted for
-- the table owner for this statement only, and forced again right after.
ALTER TABLE "notification" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notification_delivery" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Pinned unless their last attempt was a clear refusal (a Resend 4xx other than 409, like a revoked key): those are
-- free to go through the providers staff turn on. A timeout, a 409, a 5xx or a lost connection may have delivered.
UPDATE "notification" n SET "pinned_provider" = last."provider"
FROM (
  SELECT DISTINCT ON (d."notification_id") d."notification_id", d."provider", d."error"
  FROM "notification_delivery" d
  ORDER BY d."notification_id", d."attempt" DESC, d."attempted_at" DESC
) last
WHERE last."notification_id" = n."id"
  AND n."status" IN ('pending', 'processing') AND n."attempts" > 0
  AND NOT (last."error" ~ '^Resend rejected the email: HTTP 4[0-9][0-9]' AND last."error" NOT LIKE '%HTTP 409%');--> statement-breakpoint
-- A message an old worker may be sending right now: if that attempt never records its result, the next claim pins it
-- to the provider it was going through, the production mail config (Resend), as the new worker would have noted.
UPDATE "notification" SET "sending_provider" = 'resend'
WHERE "status" = 'processing' AND "pinned_provider" IS NULL;--> statement-breakpoint
ALTER TABLE "notification" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notification_delivery" FORCE ROW LEVEL SECURITY;
