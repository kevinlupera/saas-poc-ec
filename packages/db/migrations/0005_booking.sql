CREATE TABLE "professional" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "professional_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "professional_name_check" CHECK (length(btrim("professional"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "professional_hours" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"professional_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "professional_hours_weekday_range" CHECK ("professional_hours"."weekday" between 0 and 6),
	CONSTRAINT "professional_hours_start_before_end" CHECK ("professional_hours"."start_time" < "professional_hours"."end_time")
);
--> statement-breakpoint
CREATE TABLE "service" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"duration_min" integer NOT NULL,
	"buffer_before_min" integer DEFAULT 0 NOT NULL,
	"buffer_after_min" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_name_check" CHECK (length(btrim("service"."name")) > 0),
	CONSTRAINT "service_duration_check" CHECK ("service"."duration_min" > 0),
	CONSTRAINT "service_buffers_check" CHECK ("service"."buffer_before_min" >= 0 and "service"."buffer_after_min" >= 0)
);
--> statement-breakpoint
ALTER TABLE "appointment" ADD COLUMN "location_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "appointment" ADD COLUMN "professional_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "appointment" ADD COLUMN "service_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "appointment" ADD COLUMN "occupied_from" timestamp with time zone NOT NULL;--> statement-breakpoint
ALTER TABLE "appointment" ADD COLUMN "occupied_to" timestamp with time zone NOT NULL;--> statement-breakpoint
ALTER TABLE "appointment" ADD COLUMN "hold_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "appointment" ADD COLUMN "created_by" text NOT NULL;--> statement-breakpoint
ALTER TABLE "professional" ADD CONSTRAINT "professional_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional" ADD CONSTRAINT "professional_location_fk" FOREIGN KEY ("tenant_id","location_id") REFERENCES "public"."location"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_hours" ADD CONSTRAINT "professional_hours_professional_fk" FOREIGN KEY ("tenant_id","professional_id") REFERENCES "public"."professional"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_location_fk" FOREIGN KEY ("tenant_id","location_id") REFERENCES "public"."location"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_professional_fk" FOREIGN KEY ("tenant_id","professional_id") REFERENCES "public"."professional"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_service_fk" FOREIGN KEY ("tenant_id","service_id") REFERENCES "public"."service"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_occupied_check" CHECK ("appointment"."occupied_from" <= "appointment"."starts_at" and "appointment"."ends_at" <= "appointment"."occupied_to");--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_hold_expiry_check" CHECK ("appointment"."status" <> 'held' or "appointment"."hold_expires_at" is not null);--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_created_by_check" CHECK (length("appointment"."created_by") > 0);
--> statement-breakpoint
-- Tenant isolation: output of tenantRlsSql for the new business tables (packages/db/src/rls.ts).
ALTER TABLE "professional" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "professional" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "professional";
CREATE POLICY tenant_isolation ON "professional"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
ALTER TABLE "professional_hours" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "professional_hours" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "professional_hours";
CREATE POLICY tenant_isolation ON "professional_hours"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
ALTER TABLE "service" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "service" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "service";
CREATE POLICY tenant_isolation ON "service"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
-- No double booking (rule 2): two occupying appointments of one professional never overlap, whatever writes them.
-- btree_gist gives GiST the = operator on text and uuid. tenant_id is part of the key because constraint checks
-- ignore RLS. Cancelled and no-show appointments free their time; expired holds are cancelled by the booking
-- transaction before it inserts (the constraint cannot read now()).
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_no_overlap" EXCLUDE USING gist (
  "tenant_id" WITH =,
  "professional_id" WITH =,
  tstzrange("occupied_from", "occupied_to", '[)') WITH &&
) WHERE ("status" NOT IN ('cancelled', 'no_show'));
