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
-- Pinned when any Resend attempt may have delivered (anything but a 4xx other than 409, like a revoked key), as at
-- runtime a pin is never cleared (the old SMTP sender only ever reached Mailpit, so its failures pin nothing): to the provider of the latest such attempt. The others are free to go through the
-- providers staff turn on.
UPDATE "notification" n SET "pinned_provider" = maybe."provider"
FROM (
  SELECT DISTINCT ON (d."notification_id") d."notification_id", d."provider"
  FROM "notification_delivery" d
  WHERE d."outcome" = 'failed' AND d."provider" <> 'smtp'
    AND NOT (coalesce(d."error", '') ~ '^Resend rejected the email: HTTP 4[0-9][0-9]' AND coalesce(d."error", '') NOT LIKE '%HTTP 409%')
  ORDER BY d."notification_id", d."attempt" DESC, d."attempted_at" DESC
) maybe
WHERE maybe."notification_id" = n."id" AND n."status" IN ('pending', 'processing') AND n."attempts" > 0;--> statement-breakpoint
-- A message whose old worker died mid-attempt (its lease already ran out, so it will never record a result): the next
-- claim pins it to the provider it was going through, as the new worker would have noted: its last provider, or on a
-- first attempt the production mail config (Resend; a database that sends through SMTP sees it fail, not sent twice).
-- A worker still inside its lease records its own result, which old code would not clear: those are left alone.
UPDATE "notification" n SET "sending_provider" = coalesce(
  (SELECT d."provider" FROM "notification_delivery" d WHERE d."notification_id" = n."id" ORDER BY d."attempt" DESC, d."attempted_at" DESC LIMIT 1),
  'resend'
)
WHERE n."status" = 'processing' AND n."pinned_provider" IS NULL AND n."locked_until" <= now();--> statement-breakpoint
ALTER TABLE "notification" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notification_delivery" FORCE ROW LEVEL SECURITY;
