CREATE TABLE "subscription_payment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"method" text NOT NULL,
	"paid_on" date NOT NULL,
	"reference" text,
	"payer_name" text,
	"note" text,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	"void_reason" text,
	CONSTRAINT "subscription_payment_amount_check" CHECK ("subscription_payment"."amount_cents" > 0),
	CONSTRAINT "subscription_payment_currency_check" CHECK ("subscription_payment"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "subscription_payment_method_check" CHECK ("subscription_payment"."method" in ('transfer', 'cash', 'card')),
	CONSTRAINT "subscription_payment_reference_check" CHECK (("subscription_payment"."reference" is not null or "subscription_payment"."method" = 'cash') and ("subscription_payment"."reference" is null or length(btrim("subscription_payment"."reference")) between 1 and 100)),
	CONSTRAINT "subscription_payment_recorded_by_check" CHECK (length("subscription_payment"."recorded_by") > 0),
	CONSTRAINT "subscription_payment_void_check" CHECK (num_nonnulls("subscription_payment"."voided_at", "subscription_payment"."voided_by", "subscription_payment"."void_reason") = 0 or (num_nonnulls("subscription_payment"."voided_at", "subscription_payment"."voided_by", "subscription_payment"."void_reason") = 3 and length(btrim("subscription_payment"."void_reason")) between 1 and 500))
);
--> statement-breakpoint
CREATE INDEX "subscription_payment_organization_idx" ON "subscription_payment" USING btree ("organization_id","paid_on");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_payment_reference_unique" ON "subscription_payment" USING btree ("organization_id","method","reference") WHERE "subscription_payment"."voided_at" is null;--> statement-breakpoint
-- Hand-written. A payment is never rewritten or deleted: the only UPDATE allowed is voiding it, once, with every other
-- column unchanged.
CREATE OR REPLACE FUNCTION subscription_payment_void_only() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  void_columns text[] := ARRAY['voided_at', 'voided_by', 'void_reason'];
BEGIN
  IF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL AND to_jsonb(NEW) - void_columns = to_jsonb(OLD) - void_columns THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER subscription_payment_void_only BEFORE UPDATE ON "subscription_payment"
  FOR EACH ROW EXECUTE FUNCTION subscription_payment_void_only();
--> statement-breakpoint
CREATE TRIGGER subscription_payment_no_delete BEFORE DELETE ON "subscription_payment"
  FOR EACH ROW EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE TRIGGER subscription_payment_no_truncate BEFORE TRUNCATE ON "subscription_payment"
  FOR EACH STATEMENT EXECUTE FUNCTION platform_append_only();
