CREATE TABLE "module" (
	"key" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"stage" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_key_check" CHECK ("module"."key" ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
	CONSTRAINT "module_name_check" CHECK (length(btrim("module"."name")) between 1 and 100),
	CONSTRAINT "module_description_check" CHECK (length("module"."description") <= 500),
	CONSTRAINT "module_stage_check" CHECK ("module"."stage" in ('general', 'beta', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "tenant_module" (
	"organization_id" text NOT NULL,
	"module_key" text NOT NULL,
	"enabled" boolean NOT NULL,
	"actor_id" text NOT NULL,
	"reason" text NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "tenant_module_pk" PRIMARY KEY("organization_id","module_key"),
	CONSTRAINT "tenant_module_actor_check" CHECK (length("tenant_module"."actor_id") > 0),
	CONSTRAINT "tenant_module_reason_check" CHECK (length(btrim("tenant_module"."reason")) between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "tenant_module_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"module_key" text NOT NULL,
	"enabled" boolean,
	"actor_id" text NOT NULL,
	"reason" text NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "tenant_module_event_actor_check" CHECK (length("tenant_module_event"."actor_id") > 0),
	CONSTRAINT "tenant_module_event_reason_check" CHECK (length(btrim("tenant_module_event"."reason")) between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "tenant_module" ADD CONSTRAINT "tenant_module_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_module" ADD CONSTRAINT "tenant_module_module_key_module_key_fk" FOREIGN KEY ("module_key") REFERENCES "public"."module"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_module_event" ADD CONSTRAINT "tenant_module_event_module_key_module_key_fk" FOREIGN KEY ("module_key") REFERENCES "public"."module"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tenant_module_module_idx" ON "tenant_module" USING btree ("module_key");--> statement-breakpoint
CREATE INDEX "tenant_module_event_organization_idx" ON "tenant_module_event" USING btree ("organization_id","at");--> statement-breakpoint
-- Hand-written: the audit of module overrides is append-only, like the other platform histories.
CREATE TRIGGER tenant_module_event_append_only BEFORE UPDATE OR DELETE ON "tenant_module_event"
  FOR EACH ROW EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE TRIGGER tenant_module_event_no_truncate BEFORE TRUNCATE ON "tenant_module_event"
  FOR EACH STATEMENT EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
-- The modules the code gates (BUILT_IN_MODULES in @saas/core). `general`: every plan that lists it, and every
-- business without a plan yet, keeps it.
INSERT INTO "module" ("key", "name", "description", "stage", "updated_by")
VALUES ('api-access', 'Acceso por API', 'Claves de API para las integraciones del negocio.', 'general', 'migration');
--> statement-breakpoint
-- Before modules, every business could create API keys. Keep that, through an audited override, for businesses
-- already on a plan (whose versions list no modules, and are immutable) and for businesses that own keys (moving them
-- to an older plan later would otherwise stop their keys), until staff decide otherwise.
INSERT INTO "tenant_module" ("organization_id", "module_key", "enabled", "actor_id", "reason")
SELECT "organization"."id", 'api-access', true, 'migration', 'SA-14: API access the business had before modules'
FROM "organization"
WHERE EXISTS (
    SELECT 1 FROM "tenant_subscription"
    JOIN "plan_version" ON "plan_version"."id" = "tenant_subscription"."plan_version_id"
    WHERE "tenant_subscription"."organization_id" = "organization"."id" AND NOT ('api-access' = ANY ("plan_version"."modules"))
  )
  OR EXISTS (SELECT 1 FROM "apikey" WHERE "apikey"."reference_id" = "organization"."id");
--> statement-breakpoint
INSERT INTO "tenant_module_event" ("organization_id", "module_key", "enabled", "actor_id", "reason")
SELECT "organization_id", 'api-access', true, 'migration', 'SA-14: API access the business had before modules'
FROM "tenant_module" WHERE "actor_id" = 'migration';
--> statement-breakpoint
-- Whether a module is on for a business: the same order as `resolveModule` in @saas/core (keep them in step;
-- `modules.test.ts` checks every case). Disabled for everyone; then the business's override; then a beta is off;
-- then the plan's modules, or every general module when the business has no plan.
CREATE OR REPLACE FUNCTION tenant_module_enabled(tenant text, module_key text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN m.key IS NULL OR m.stage = 'disabled' THEN false
    WHEN o.enabled IS NOT NULL THEN o.enabled
    WHEN m.stage = 'beta' THEN false
    WHEN NOT EXISTS (SELECT 1 FROM tenant_subscription s WHERE s.organization_id = tenant) THEN true
    ELSE EXISTS (
      SELECT 1 FROM tenant_subscription s JOIN plan_version v ON v.id = s.plan_version_id
      WHERE s.organization_id = tenant AND tenant_module_enabled.module_key = ANY (v.modules)
    )
  END
  FROM (SELECT 1) one
  LEFT JOIN module m ON m.key = tenant_module_enabled.module_key
  LEFT JOIN tenant_module o ON o.organization_id = tenant AND o.module_key = tenant_module_enabled.module_key
$$;
--> statement-breakpoint
-- API keys are the `api-access` module, enforced here too so no path (Better Auth's own routes included) and no
-- plan change racing a key's creation skips it: the organization row is locked FOR SHARE first, as plan changes
-- lock it FOR NO KEY UPDATE. A refused key is `23514` with constraint `module_disabled`.
-- A business without a plan has every general module, so its first key works; putting it on a plan later must not
-- stop that key without anyone deciding so. So the first key of a business without a plan, when `api-access` is on
-- for it and no override was ever set, records an audited `api-access` override. Staff can remove it from the
-- business's detail, and that removal stands: the audit then has a row, so no later key records it again.
CREATE OR REPLACE FUNCTION apikey_api_access_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  recorded integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM organization WHERE id = NEW.reference_id FOR SHARE) THEN
    RETURN NEW;
  END IF;
  IF NOT tenant_module_enabled(NEW.reference_id, 'api-access') THEN
    RAISE EXCEPTION 'module api-access is not enabled for %', NEW.reference_id USING ERRCODE = 'check_violation', CONSTRAINT = 'module_disabled';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenant_subscription WHERE organization_id = NEW.reference_id)
     AND NOT EXISTS (SELECT 1 FROM tenant_module_event WHERE organization_id = NEW.reference_id AND module_key = 'api-access') THEN
    -- Two first keys at once: one records it, the other finds the row and records nothing.
    INSERT INTO tenant_module (organization_id, module_key, enabled, actor_id, reason)
    VALUES (NEW.reference_id, 'api-access', true, 'system', 'SA-14: API key created while the business had no plan')
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS recorded = ROW_COUNT;
    IF recorded > 0 THEN
      INSERT INTO tenant_module_event (organization_id, module_key, enabled, actor_id, reason)
      VALUES (NEW.reference_id, 'api-access', true, 'system', 'SA-14: API key created while the business had no plan');
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Named to fire after `apikey_0_tenant_writable`: a suspended business reads as suspended.
CREATE TRIGGER apikey_1_api_access BEFORE INSERT ON "apikey" FOR EACH ROW EXECUTE FUNCTION apikey_api_access_check();
