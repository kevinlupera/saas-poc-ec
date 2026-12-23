CREATE TABLE "tenant_account" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"vertical" text,
	"suspended_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_account_vertical_check" CHECK ("tenant_account"."vertical" ~ '^[a-z0-9][a-z0-9-]{1,39}$')
);
--> statement-breakpoint
ALTER TABLE "tenant_subscription" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_account" ADD CONSTRAINT "tenant_account_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tenant_account_vertical_idx" ON "tenant_account" USING btree ("vertical");--> statement-breakpoint
ALTER TABLE "tenant_subscription" ADD CONSTRAINT "tenant_subscription_status_check" CHECK ("tenant_subscription"."status" in ('trial', 'active', 'past_due'));