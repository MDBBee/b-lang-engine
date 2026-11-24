ALTER TABLE "app_settings" ADD COLUMN "generateProvider" text DEFAULT 'openrouter' NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "generateModel" text;