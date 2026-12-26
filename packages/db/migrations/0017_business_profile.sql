CREATE TABLE "business_profile" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"terminology" jsonb NOT NULL,
	"fields" jsonb NOT NULL,
	"policies" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_profile_shape_check" CHECK (jsonb_typeof("business_profile"."terminology") = 'object' and jsonb_typeof("business_profile"."fields") = 'array' and jsonb_typeof("business_profile"."policies") = 'object')
);
--> statement-breakpoint
-- Hand-written. Businesses created from a template before this table (SA-05) get the configuration of the version they
-- were created from. Before RLS is on: an owner role that cannot bypass it could not write other tenants' rows.
INSERT INTO "business_profile" (tenant_id, terminology, fields, policies)
SELECT a.organization_id, v.content -> 'terminology', v.content -> 'fields', v.content -> 'policies'
FROM tenant_account a JOIN vertical_template_version v ON v.id = a.template_version_id
WHERE jsonb_typeof(v.content -> 'terminology') = 'object' AND jsonb_typeof(v.content -> 'fields') = 'array' AND jsonb_typeof(v.content -> 'policies') = 'object';
--> statement-breakpoint
-- tenantRlsSql('business_profile')
ALTER TABLE "business_profile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "business_profile" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "business_profile";
CREATE POLICY tenant_isolation ON "business_profile"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
-- A suspended tenant is read-only (SA-03).
CREATE TRIGGER business_profile_0_tenant_writable BEFORE INSERT OR UPDATE OR DELETE ON "business_profile" FOR EACH ROW EXECUTE FUNCTION tenant_writable_check();
