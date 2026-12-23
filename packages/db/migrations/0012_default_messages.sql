CREATE TABLE "default_message" (
	"kind" text NOT NULL,
	"locale" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "default_message_pk" PRIMARY KEY("kind","locale"),
	CONSTRAINT "default_message_kind_check" CHECK ("default_message"."kind" in ('confirmation', 'reminder', 'cancellation', 'rescheduled')),
	CONSTRAINT "default_message_locale_check" CHECK ("default_message"."locale" in ('es', 'en')),
	CONSTRAINT "default_message_subject_check" CHECK (length(btrim("default_message"."subject")) between 1 and 150),
	CONSTRAINT "default_message_body_check" CHECK (length(btrim("default_message"."body")) between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "default_message_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"locale" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"actor_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "default_message_event_actor_check" CHECK (length("default_message_event"."actor_id") > 0)
);
--> statement-breakpoint
ALTER TABLE "default_message_event" ADD CONSTRAINT "default_message_event_message_fk" FOREIGN KEY ("kind","locale") REFERENCES "public"."default_message"("kind","locale") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "default_message_event_message_idx" ON "default_message_event" USING btree ("kind","locale","at");--> statement-breakpoint
-- Hand-written. The history of the defaults is append-only, like the other platform audits.
CREATE TRIGGER default_message_event_append_only BEFORE UPDATE OR DELETE ON "default_message_event"
  FOR EACH ROW EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
CREATE TRIGGER default_message_event_no_truncate BEFORE TRUNCATE ON "default_message_event"
  FOR EACH STATEMENT EXECUTE FUNCTION platform_append_only();
--> statement-breakpoint
-- The defaults the platform starts with, in Spanish and English. Staff change them from the console.
INSERT INTO "default_message" ("kind", "locale", "subject", "body", "updated_by") VALUES
  ('confirmation', 'es', 'Tu cita está confirmada', 'Hola {cliente}, tu cita de {servicio} con {profesional} quedó confirmada para el {fecha} a las {hora}. Si necesitas cambiarla o cancelarla, hazlo aquí: {link_gestion}', 'migration'),
  ('reminder', 'es', 'Recordatorio de tu cita', 'Hola {cliente}, te recordamos tu cita de {servicio} con {profesional} el {fecha} a las {hora}. Si no puedes asistir, avísanos aquí: {link_gestion}', 'migration'),
  ('cancellation', 'es', 'Tu cita fue cancelada', 'Hola {cliente}, tu cita de {servicio} del {fecha} a las {hora} fue cancelada. Puedes reservar otra cuando quieras: {link_gestion}', 'migration'),
  ('rescheduled', 'es', 'Tu cita cambió de horario', 'Hola {cliente}, tu cita de {servicio} con {profesional} ahora es el {fecha} a las {hora}. Si este horario no te sirve, cámbialo aquí: {link_gestion}', 'migration'),
  ('confirmation', 'en', 'Your appointment is confirmed', 'Hi {cliente}, your {servicio} appointment with {profesional} is confirmed for {fecha} at {hora}. To change or cancel it, go here: {link_gestion}', 'migration'),
  ('reminder', 'en', 'Appointment reminder', 'Hi {cliente}, this is a reminder of your {servicio} appointment with {profesional} on {fecha} at {hora}. If you can''t make it, let us know here: {link_gestion}', 'migration'),
  ('cancellation', 'en', 'Your appointment was cancelled', 'Hi {cliente}, your {servicio} appointment on {fecha} at {hora} was cancelled. You can book another one any time: {link_gestion}', 'migration'),
  ('rescheduled', 'en', 'Your appointment was moved', 'Hi {cliente}, your {servicio} appointment with {profesional} is now on {fecha} at {hora}. If this time doesn''t work for you, change it here: {link_gestion}', 'migration');
--> statement-breakpoint
INSERT INTO "default_message_event" ("kind", "locale", "subject", "body", "actor_id")
SELECT "kind", "locale", "subject", "body", 'migration' FROM "default_message";
