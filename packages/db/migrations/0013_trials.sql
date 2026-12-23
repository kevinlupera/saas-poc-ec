CREATE TABLE "trial_policy" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"days" integer NOT NULL,
	"on_expiry" text NOT NULL,
	"free_plan_id" uuid,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trial_policy_single_row_check" CHECK ("trial_policy"."id"),
	CONSTRAINT "trial_policy_days_check" CHECK ("trial_policy"."days" between 1 and 90),
	CONSTRAINT "trial_policy_on_expiry_check" CHECK ("trial_policy"."on_expiry" in ('free', 'block')),
	CONSTRAINT "trial_policy_free_plan_check" CHECK ("trial_policy"."on_expiry" <> 'free' or "trial_policy"."free_plan_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "tenant_account" ADD COLUMN "trial_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenant_subscription" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenant_subscription" ADD COLUMN "pre_trial_plan_version_id" uuid;--> statement-breakpoint
ALTER TABLE "trial_policy" ADD CONSTRAINT "trial_policy_free_plan_id_plan_id_fk" FOREIGN KEY ("free_plan_id") REFERENCES "public"."plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_subscription" ADD CONSTRAINT "tenant_subscription_pre_trial_plan_version_id_plan_version_id_fk" FOREIGN KEY ("pre_trial_plan_version_id") REFERENCES "public"."plan_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tenant_subscription_trial_ends_idx" ON "tenant_subscription" USING btree ("trial_ends_at");--> statement-breakpoint
-- Hand-written. Businesses already marked as on trial had no end date: give them the default length from now, and
-- count it as their one trial (a business may have no tenant_account row yet).
UPDATE "tenant_subscription" SET "trial_ends_at" = date_trunc('milliseconds', now() + interval '14 days') WHERE "status" = 'trial';--> statement-breakpoint
INSERT INTO "tenant_account" ("organization_id", "trial_started_at")
SELECT "organization_id", now() FROM "tenant_subscription" WHERE "status" = 'trial'
ON CONFLICT ("organization_id") DO UPDATE SET "trial_started_at" = now();--> statement-breakpoint
ALTER TABLE "tenant_subscription" ADD CONSTRAINT "tenant_subscription_trial_check" CHECK (("tenant_subscription"."status" = 'trial') = ("tenant_subscription"."trial_ends_at" is not null));--> statement-breakpoint
ALTER TABLE "tenant_subscription" ADD CONSTRAINT "tenant_subscription_pre_trial_check" CHECK ("tenant_subscription"."status" = 'trial' or "tenant_subscription"."pre_trial_plan_version_id" is null);
--> statement-breakpoint
-- The free plan and the policy the platform starts with: 14-day trials that end on the free plan. Staff change both
-- from the console. The free plan only holds small limits; its price is 0.
DO $$
DECLARE
  p uuid;
  v uuid;
BEGIN
  SELECT id INTO p FROM plan WHERE code = 'gratis';
  IF p IS NULL THEN
    INSERT INTO plan (code, name) VALUES ('gratis', 'Gratis') RETURNING id INTO p;
    INSERT INTO plan_version (plan_id, version, price_cents, currency, max_professionals, max_locations, max_bookings_per_month, whatsapp_credits, sms_credits, modules, created_by)
    VALUES (p, 1, 0, 'USD', 1, 1, 50, 0, 0, '{}', 'migration') RETURNING id INTO v;
    UPDATE plan SET current_version_id = v WHERE id = p;
  END IF;
  IF EXISTS (SELECT 1 FROM plan_version WHERE id = (SELECT current_version_id FROM plan WHERE id = p) AND price_cents = 0) THEN
    INSERT INTO trial_policy (days, on_expiry, free_plan_id, updated_by) VALUES (14, 'free', p, 'migration');
  ELSE
    -- A plan coded `gratis` that costs money is not a free plan: start with read-only on expiry instead.
    INSERT INTO trial_policy (days, on_expiry, free_plan_id, updated_by) VALUES (14, 'block', NULL, 'migration');
  END IF;
END
$$;
