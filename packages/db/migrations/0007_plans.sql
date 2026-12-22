CREATE TABLE "plan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"current_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_code_unique" UNIQUE("code"),
	CONSTRAINT "plan_code_check" CHECK ("plan"."code" ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
	CONSTRAINT "plan_name_check" CHECK (length(btrim("plan"."name")) between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "plan_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"price_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"max_professionals" integer,
	"max_locations" integer,
	"max_bookings_per_month" integer,
	"whatsapp_credits" integer NOT NULL,
	"sms_credits" integer NOT NULL,
	"modules" text[] NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_version_plan_version_unique" UNIQUE("plan_id","version"),
	CONSTRAINT "plan_version_plan_id_id_unique" UNIQUE("plan_id","id"),
	CONSTRAINT "plan_version_version_check" CHECK ("plan_version"."version" > 0),
	CONSTRAINT "plan_version_price_check" CHECK ("plan_version"."price_cents" >= 0),
	CONSTRAINT "plan_version_currency_check" CHECK ("plan_version"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "plan_version_limits_check" CHECK (coalesce("plan_version"."max_professionals", 0) >= 0 and coalesce("plan_version"."max_locations", 0) >= 0 and coalesce("plan_version"."max_bookings_per_month", 0) >= 0),
	CONSTRAINT "plan_version_credits_check" CHECK ("plan_version"."whatsapp_credits" >= 0 and "plan_version"."sms_credits" >= 0),
	CONSTRAINT "plan_version_created_by_check" CHECK (length("plan_version"."created_by") > 0)
);
--> statement-breakpoint
CREATE TABLE "subscription_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"from_plan_version_id" uuid,
	"to_plan_version_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"reason" text NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "subscription_event_kind_check" CHECK ("subscription_event"."kind" in ('assigned', 'migrated')),
	CONSTRAINT "subscription_event_actor_check" CHECK (length("subscription_event"."actor_id") > 0),
	CONSTRAINT "subscription_event_reason_check" CHECK (length(btrim("subscription_event"."reason")) between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "tenant_subscription" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"plan_version_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_current_version_fk" FOREIGN KEY ("id","current_version_id") REFERENCES "public"."plan_version"("plan_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_version" ADD CONSTRAINT "plan_version_plan_id_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_event" ADD CONSTRAINT "subscription_event_from_fk" FOREIGN KEY ("from_plan_version_id") REFERENCES "public"."plan_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_event" ADD CONSTRAINT "subscription_event_to_fk" FOREIGN KEY ("to_plan_version_id") REFERENCES "public"."plan_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_subscription" ADD CONSTRAINT "tenant_subscription_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_subscription" ADD CONSTRAINT "tenant_subscription_plan_version_id_plan_version_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subscription_event_organization_idx" ON "subscription_event" USING btree ("organization_id","at");--> statement-breakpoint
CREATE INDEX "tenant_subscription_plan_version_idx" ON "tenant_subscription" USING btree ("plan_version_id");--> statement-breakpoint
CREATE INDEX "appointment_tenant_created_idx" ON "appointment" USING btree ("tenant_id","created_at");--> statement-breakpoint
-- A published plan version never changes, so a tenant's terms never change under it (SA-07). History is append-only.
CREATE OR REPLACE FUNCTION platform_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER plan_version_no_update_delete BEFORE UPDATE OR DELETE ON "plan_version"
  FOR EACH ROW EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE TRIGGER plan_version_no_truncate BEFORE TRUNCATE ON "plan_version"
  FOR EACH STATEMENT EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE TRIGGER subscription_event_no_update_delete BEFORE UPDATE OR DELETE ON "subscription_event"
  FOR EACH ROW EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE TRIGGER subscription_event_no_truncate BEFORE TRUNCATE ON "subscription_event"
  FOR EACH STATEMENT EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
-- Plan limits (SA-07), enforced in Postgres so no write path can skip them. The tenant's plan version gives the
-- limit (null or no subscription: unlimited). An advisory lock per tenant and kind serializes the check, so two
-- concurrent inserts never both take the last unit; in READ COMMITTED the count after the lock sees every
-- committed insert. Runs as the caller: under RLS the counts only see the inserting tenant, which is the one checked.
-- Bookings count the tenant's appointments created in the current calendar month, cancelled ones included (cancelling
-- must not free quota). The month is the one of the tenant's first location (one window for every location of the
-- tenant). The booked location exists (foreign key), so the zone is never missing; 'UTC' only guards the expression.
-- The error names the limit as its constraint (`plan_limit_<kind>`).
CREATE OR REPLACE FUNCTION plan_limit_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind text := TG_ARGV[0];
  lim integer;
  used bigint;
  zone text;
BEGIN
  SELECT CASE kind
           WHEN 'professionals' THEN pv.max_professionals
           WHEN 'locations' THEN pv.max_locations
           WHEN 'bookings' THEN pv.max_bookings_per_month
         END
    INTO lim
    FROM tenant_subscription s JOIN plan_version pv ON pv.id = s.plan_version_id
   WHERE s.organization_id = NEW.tenant_id;
  IF lim IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('plan_limit:' || kind || ':' || NEW.tenant_id, 0));
  IF kind = 'professionals' THEN
    SELECT count(*) INTO used FROM professional WHERE tenant_id = NEW.tenant_id;
  ELSIF kind = 'locations' THEN
    SELECT count(*) INTO used FROM location WHERE tenant_id = NEW.tenant_id;
  ELSE
    SELECT time_zone INTO zone FROM location WHERE tenant_id = NEW.tenant_id ORDER BY created_at, id LIMIT 1;
    zone := coalesce(zone, 'UTC');
    SELECT count(*) INTO used FROM appointment
     WHERE tenant_id = NEW.tenant_id
       AND created_at >= (date_trunc('month', now() AT TIME ZONE zone) AT TIME ZONE zone);
  END IF;
  IF used >= lim THEN
    RAISE EXCEPTION 'plan limit reached: %', kind USING ERRCODE = 'check_violation', CONSTRAINT = 'plan_limit_' || kind;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER professional_plan_limit BEFORE INSERT ON "professional"
  FOR EACH ROW EXECUTE FUNCTION plan_limit_check('professionals');
--> statement-breakpoint
CREATE TRIGGER location_plan_limit BEFORE INSERT ON "location"
  FOR EACH ROW EXECUTE FUNCTION plan_limit_check('locations');
--> statement-breakpoint
CREATE TRIGGER appointment_plan_limit BEFORE INSERT ON "appointment"
  FOR EACH ROW EXECUTE FUNCTION plan_limit_check('bookings');
