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
-- A key created while the business has no plan works because a business without a plan has every general module.
-- Putting it on a plan later must not stop that key without anyone deciding so: the key's creation records an
-- audited `api-access` override, which staff can remove from the business's detail.
CREATE OR REPLACE FUNCTION apikey_keeps_api_access() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM organization WHERE id = NEW.reference_id)
     AND NOT EXISTS (SELECT 1 FROM tenant_subscription WHERE organization_id = NEW.reference_id)
     AND NOT EXISTS (SELECT 1 FROM tenant_module WHERE organization_id = NEW.reference_id AND module_key = 'api-access') THEN
    INSERT INTO tenant_module (organization_id, module_key, enabled, actor_id, reason)
    VALUES (NEW.reference_id, 'api-access', true, 'system', 'SA-14: API key created while the business had no plan')
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO tenant_module_event (organization_id, module_key, enabled, actor_id, reason)
      VALUES (NEW.reference_id, 'api-access', true, 'system', 'SA-14: API key created while the business had no plan');
    END IF;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER apikey_keeps_api_access AFTER INSERT ON "apikey" FOR EACH ROW EXECUTE FUNCTION apikey_keeps_api_access();
