ALTER TABLE "professional" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
-- Hand-written (NA-13). A professional who left the agenda keeps their row, for its appointments, but no longer takes a
-- place in the plan: same function as 0007, counting active professionals only.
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
    SELECT count(*) INTO used FROM professional WHERE tenant_id = NEW.tenant_id AND archived_at IS NULL;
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
-- Coming back to the agenda takes a place again. BEFORE UPDATE still sees this row archived, so it is not counted twice.
CREATE TRIGGER professional_plan_limit_restore BEFORE UPDATE OF archived_at ON "professional"
  FOR EACH ROW WHEN (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL) EXECUTE FUNCTION plan_limit_check('professionals');
