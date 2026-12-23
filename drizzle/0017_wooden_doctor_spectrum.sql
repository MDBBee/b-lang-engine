ALTER TABLE "app_settings" ADD COLUMN "sttProvider" text DEFAULT 'openrouter' NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "sttModel" text;