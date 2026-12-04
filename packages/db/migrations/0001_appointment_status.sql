CREATE TABLE "appointment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointment_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "appointment_status_check" CHECK ("appointment"."status" in ('held', 'pending', 'confirmed', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_show')),
	CONSTRAINT "appointment_time_range_check" CHECK ("appointment"."ends_at" > "appointment"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "appointment_status_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"appointment_id" uuid NOT NULL,
	"from_status" text NOT NULL,
	"to_status" text NOT NULL,
	"actor_id" text NOT NULL,
	"reason" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointment_status_change_from_check" CHECK ("appointment_status_change"."from_status" in ('held', 'pending', 'confirmed', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_show')),
	CONSTRAINT "appointment_status_change_to_check" CHECK ("appointment_status_change"."to_status" in ('held', 'pending', 'confirmed', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_show')),
	CONSTRAINT "appointment_status_change_actor_check" CHECK (length("appointment_status_change"."actor_id") > 0),
	CONSTRAINT "appointment_status_change_reason_check" CHECK (length(btrim("appointment_status_change"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "appointment_status_change" ADD CONSTRAINT "appointment_status_change_appointment_fk" FOREIGN KEY ("tenant_id","appointment_id") REFERENCES "public"."appointment"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointment_status_change_appointment_idx" ON "appointment_status_change" USING btree ("tenant_id","appointment_id","changed_at");--> statement-breakpoint
-- Tenant isolation: output of tenantRlsSql('appointment') and tenantRlsSql('appointment_status_change') (packages/db/src/rls.ts).
ALTER TABLE "appointment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appointment" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "appointment";
CREATE POLICY tenant_isolation ON "appointment"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
ALTER TABLE "appointment_status_change" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appointment_status_change" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "appointment_status_change";
CREATE POLICY tenant_isolation ON "appointment_status_change"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
-- The status history is an append-only audit log: nobody (app role included) may rewrite or remove it.
CREATE OR REPLACE FUNCTION appointment_status_change_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'appointment_status_change is append-only (% rejected)', TG_OP USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER appointment_status_change_no_update_delete BEFORE UPDATE OR DELETE ON "appointment_status_change"
  FOR EACH ROW EXECUTE FUNCTION appointment_status_change_append_only();
--> statement-breakpoint
CREATE TRIGGER appointment_status_change_no_truncate BEFORE TRUNCATE ON "appointment_status_change"
  FOR EACH STATEMENT EXECUTE FUNCTION appointment_status_change_append_only();
