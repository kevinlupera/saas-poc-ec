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
-- One exception: removing a user sets `professional.user_id` to NULL (ON DELETE SET NULL), and a suspension must not
-- block deleting a user, so that cascade is allowed: an UPDATE whose only change is that, run by the foreign key's
-- own trigger (`pg_trigger_depth() > 1`). The same UPDATE sent directly is refused like any other write.
-- Trigger names start with `<table>_0_` on purpose: Postgres fires BEFORE triggers in name order, and the suspension
-- must answer before the plan limits (`<table>_plan_limit`), so a suspended tenant at its limit reads as suspended.
CREATE OR REPLACE FUNCTION tenant_writable_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tenant text := CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
BEGIN
  -- Through jsonb: OLD and NEW of other tables have no user_id field, and PL/pgSQL does not short-circuit field access.
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'professional' AND pg_trigger_depth() > 1 THEN
    IF to_jsonb(OLD) ->> 'user_id' IS NOT NULL AND to_jsonb(NEW) ->> 'user_id' IS NULL
       AND to_jsonb(NEW) - 'user_id' = to_jsonb(OLD) - 'user_id' THEN
      RETURN NEW;
    END IF;
  END IF;
  PERFORM 1 FROM organization WHERE id = tenant FOR SHARE;
  IF EXISTS (SELECT 1 FROM tenant_account WHERE organization_id = tenant AND suspended_at IS NOT NULL) THEN
    RAISE EXCEPTION 'tenant % is suspended', tenant USING ERRCODE = 'check_violation', CONSTRAINT = 'tenant_suspended';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
--> statement-breakpoint
CREATE TRIGGER location_0_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "location" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER schedule_rule_0_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "schedule_rule" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER professional_0_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "professional" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER professional_hours_0_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "professional_hours" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER service_0_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "service" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER appointment_0_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "appointment" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
CREATE TRIGGER appointment_status_change_0_tenant_writable BEFORE INSERT ON "appointment_status_change" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
--> statement-breakpoint
-- API keys are Better Auth rows (`reference_id` = organization), outside the business tables: a suspended tenant gets
-- no new key through any endpoint. Updates are left alone, because verifying a key updates its usage counters and a
-- suspended tenant keeps reading.
CREATE OR REPLACE FUNCTION apikey_tenant_writable_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM organization WHERE id = NEW.reference_id FOR SHARE;
  IF EXISTS (SELECT 1 FROM tenant_account WHERE organization_id = NEW.reference_id AND suspended_at IS NOT NULL) THEN
    RAISE EXCEPTION 'tenant % is suspended', NEW.reference_id USING ERRCODE = 'check_violation', CONSTRAINT = 'tenant_suspended';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER apikey_0_tenant_writable BEFORE INSERT ON "apikey" FOR EACH ROW EXECUTE FUNCTION apikey_tenant_writable_check();
