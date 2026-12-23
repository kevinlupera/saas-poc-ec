CREATE TABLE "vertical_template" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"current_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vertical_template_key_unique" UNIQUE("key"),
	CONSTRAINT "vertical_template_key_check" CHECK ("vertical_template"."key" ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
	CONSTRAINT "vertical_template_name_check" CHECK (length(btrim("vertical_template"."name")) between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "vertical_template_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vertical_template_version_template_version_unique" UNIQUE("template_id","version"),
	CONSTRAINT "vertical_template_version_template_id_id_unique" UNIQUE("template_id","id"),
	CONSTRAINT "vertical_template_version_version_check" CHECK ("vertical_template_version"."version" > 0),
	CONSTRAINT "vertical_template_version_content_check" CHECK (jsonb_typeof("vertical_template_version"."content") = 'object'),
	CONSTRAINT "vertical_template_version_created_by_check" CHECK (length("vertical_template_version"."created_by") > 0)
);
--> statement-breakpoint
ALTER TABLE "tenant_account" ADD COLUMN "template_version_id" uuid;--> statement-breakpoint
ALTER TABLE "vertical_template" ADD CONSTRAINT "vertical_template_current_version_fk" FOREIGN KEY ("id","current_version_id") REFERENCES "public"."vertical_template_version"("template_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vertical_template_version" ADD CONSTRAINT "vertical_template_version_template_id_vertical_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."vertical_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_account" ADD CONSTRAINT "tenant_account_template_version_id_vertical_template_version_id_fk" FOREIGN KEY ("template_version_id") REFERENCES "public"."vertical_template_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Hand-written. Businesses created from a version keep it: versions never change (like plan versions).
CREATE TRIGGER vertical_template_version_immutable BEFORE UPDATE OR DELETE ON "vertical_template_version"
  FOR EACH ROW EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE TRIGGER vertical_template_version_no_truncate BEFORE TRUNCATE ON "vertical_template_version"
  FOR EACH STATEMENT EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE INDEX "tenant_account_template_version_idx" ON "tenant_account" USING btree ("template_version_id");
--> statement-breakpoint
-- The two MVP templates (docs/historias-de-usuario-2.md §2 and §8), version 1. Staff edit them from the console.
DO $$
DECLARE
  t uuid;
  v uuid;
BEGIN
  INSERT INTO vertical_template (key, name) VALUES ('barberia', 'Barbería / peluquería') RETURNING id INTO t;
  INSERT INTO vertical_template_version (template_id, version, created_by, content) VALUES (t, 1, 'migration', '{
    "terminology": {
      "professional": { "singular": "Barbero", "plural": "Barberos" },
      "client": { "singular": "Cliente", "plural": "Clientes" },
      "appointment": { "singular": "Turno", "plural": "Turnos" },
      "service": { "singular": "Servicio", "plural": "Servicios" }
    },
    "services": [
      { "name": "Corte de cabello", "durationMin": 30, "priceCents": 800 },
      { "name": "Barba", "durationMin": 20, "priceCents": 500 },
      { "name": "Corte y barba", "durationMin": 45, "priceCents": 1200 }
    ],
    "fields": [
      { "key": "preferencias-corte", "label": "Preferencias de corte", "entity": "client", "type": "text", "required": false },
      { "key": "foto-referencia", "label": "Foto de referencia", "entity": "appointment", "type": "file", "required": false }
    ],
    "policies": { "minNoticeMin": 30, "maxAdvanceDays": 30, "slotIntervalMin": 15, "manualApproval": false, "cancellationNoticeHours": 2, "noShowAfterMin": 15, "reminderHoursBefore": [2] },
    "modules": [],
    "messages": { "reminder": "Hola {cliente}, te esperamos hoy a las {hora} para tu {servicio} con {profesional}. Si no puedes venir, avísanos aquí: {link_gestion}" }
  }'::jsonb) RETURNING id INTO v;
  UPDATE vertical_template SET current_version_id = v WHERE id = t;

  INSERT INTO vertical_template (key, name) VALUES ('consultorio', 'Consultorio / clínica') RETURNING id INTO t;
  INSERT INTO vertical_template_version (template_id, version, created_by, content) VALUES (t, 1, 'migration', '{
    "terminology": {
      "professional": { "singular": "Doctor", "plural": "Doctores" },
      "client": { "singular": "Paciente", "plural": "Pacientes" },
      "appointment": { "singular": "Consulta", "plural": "Consultas" },
      "service": { "singular": "Tipo de consulta", "plural": "Tipos de consulta" }
    },
    "services": [
      { "name": "Consulta general", "durationMin": 30, "priceCents": 3000 },
      { "name": "Control", "durationMin": 20, "priceCents": 2000 }
    ],
    "fields": [
      { "key": "cedula", "label": "Cédula", "entity": "client", "type": "text", "required": true },
      { "key": "fecha-nacimiento", "label": "Fecha de nacimiento", "entity": "client", "type": "date", "required": true },
      { "key": "seguro", "label": "Seguro médico", "entity": "client", "type": "list", "required": false, "options": ["Ninguno", "IESS", "Privado"] },
      { "key": "motivo", "label": "Motivo de consulta", "entity": "appointment", "type": "text", "required": true },
      { "key": "consentimiento", "label": "Acepto el tratamiento de mis datos de salud", "entity": "client", "type": "consent", "required": true }
    ],
    "policies": { "minNoticeMin": 120, "maxAdvanceDays": 60, "slotIntervalMin": 30, "manualApproval": false, "cancellationNoticeHours": 24, "noShowAfterMin": 15, "reminderHoursBefore": [24, 2] },
    "modules": [],
    "messages": { "reminder": "Hola {cliente}, le recordamos su {servicio} con {profesional} el {fecha} a las {hora}. Para cambiarla o cancelarla: {link_gestion}" }
  }'::jsonb) RETURNING id INTO v;
  UPDATE vertical_template SET current_version_id = v WHERE id = t;
END
$$;
