ALTER TABLE "service" DROP CONSTRAINT "service_name_check";--> statement-breakpoint
ALTER TABLE "service" DROP CONSTRAINT "service_duration_check";--> statement-breakpoint
ALTER TABLE "service" DROP CONSTRAINT "service_buffers_check";--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "price_kind" text;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "price_cents" integer;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "from_template" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ADD CONSTRAINT "service_text_check" CHECK (length("service"."description") <= 1000 and length("service"."category") <= 50);--> statement-breakpoint
ALTER TABLE "service" ADD CONSTRAINT "service_price_check" CHECK (case when "service"."price_kind" is null or "service"."price_kind" = 'free' then "service"."price_cents" is null else ("service"."price_kind" in ('fixed', 'from') and "service"."price_cents" >= 0) is true end);--> statement-breakpoint
ALTER TABLE "service" ADD CONSTRAINT "service_name_check" CHECK (length(btrim("service"."name")) between 1 and 100);--> statement-breakpoint
ALTER TABLE "service" ADD CONSTRAINT "service_duration_check" CHECK ("service"."duration_min" between 5 and 1440);--> statement-breakpoint
ALTER TABLE "service" ADD CONSTRAINT "service_buffers_check" CHECK ("service"."buffer_before_min" between 0 and 240 and "service"."buffer_after_min" between 0 and 240);--> statement-breakpoint
-- Hand-written. Samples copied from a template before this column that still look untouched (name and duration of the
-- version the business was created from, no buffers, the only things that could be edited) get the marker.
-- The table forces row-level security, which would hide every row from a migration with no tenant set: lifted for the
-- table owner for this statement only (as in 0014). The suspension guard too, or one suspended business with a sample
-- would stop the migration.
ALTER TABLE "service" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "service" DISABLE TRIGGER service_0_tenant_writable;--> statement-breakpoint
UPDATE "service" s SET "from_template" = true
FROM tenant_account a JOIN vertical_template_version v ON v.id = a.template_version_id
WHERE a.organization_id = s.tenant_id AND s.buffer_before_min = 0 AND s.buffer_after_min = 0
  AND jsonb_typeof(v.content -> 'services') = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(v.content -> 'services') sample
    WHERE sample ->> 'name' = s.name AND sample -> 'durationMin' = to_jsonb(s.duration_min)
  );--> statement-breakpoint
ALTER TABLE "service" ENABLE TRIGGER service_0_tenant_writable;--> statement-breakpoint
ALTER TABLE "service" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Any edit, on any write path, makes a sample the business's own: a type change (NA-01) then keeps it. Created after the
-- backfill, which it would undo.
CREATE FUNCTION service_touched() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.from_template := false;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_touched BEFORE UPDATE ON "service" FOR EACH ROW EXECUTE FUNCTION service_touched();
