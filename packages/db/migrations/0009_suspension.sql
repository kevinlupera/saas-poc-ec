CREATE TABLE "tenant_status_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"reason" text NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "tenant_status_event_kind_check" CHECK ("tenant_status_event"."kind" in ('suspended', 'reactivated')),
	CONSTRAINT "tenant_status_event_actor_check" CHECK (length("tenant_status_event"."actor_id") > 0),
	CONSTRAINT "tenant_status_event_reason_check" CHECK (length(btrim("tenant_status_event"."reason")) between 1 and 500)
);
--> statement-breakpoint
CREATE INDEX "tenant_status_event_organization_idx" ON "tenant_status_event" USING btree ("organization_id","at");--> statement-breakpoint
CREATE TRIGGER tenant_status_event_no_update_delete BEFORE UPDATE OR DELETE ON "tenant_status_event"
  FOR EACH ROW EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE TRIGGER tenant_status_event_no_truncate BEFORE TRUNCATE ON "tenant_status_event"
  FOR EACH STATEMENT EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
-- A suspended tenant is read-only (SA-03), enforced in Postgres so no write path skips it: every write to the
-- tenant's agenda and catalog tables raises while `tenant_account.suspended_at` is set. Its data is kept as is.
-- The organization row is locked FOR SHARE first; suspending takes it FOR NO KEY UPDATE, so a write either commits
-- before the suspension or waits for it and then sees it (READ COMMITTED reads after the lock). Notification tables are
-- left out: messages already queued keep their delivery state. The error is `23514` with constraint `tenant_suspended`.
CREATE OR REPLACE FUNCTION tenant_writable_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tenant text := CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
BEGIN
  PERFORM 1 FROM organization WHERE id = tenant FOR SHARE;
  IF EXISTS (SELECT 1 FROM tenant_account WHERE organization_id = tenant AND suspended_at IS NOT NULL) THEN
    RAISE EXCEPTION 'tenant % is suspended', tenant USING ERRCODE = 'check_violation', CONSTRAINT = 'tenant_suspended';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
--> statement-breakpoint
CREATE TRIGGER location_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "location" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER schedule_rule_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "schedule_rule" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER professional_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "professional" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER professional_hours_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "professional_hours" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER service_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "service" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER appointment_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "appointment" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER appointment_status_change_tenant_writable BEFORE INSERT ON "appointment_status_change" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
