ALTER TABLE "app_settings" ADD COLUMN "translateProvider" text DEFAULT 'openrouter' NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "translateModel" text;