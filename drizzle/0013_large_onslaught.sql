ALTER TABLE "llm_models" ADD COLUMN "vendor" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_models" ADD COLUMN "apiKeyEnv" text DEFAULT 'OPENROUTER_API_KEY' NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_models" ADD COLUMN "disabledFor" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- "provider" now means the API service that handles the call; the old values were vendors.
UPDATE "llm_models" SET "vendor" = "provider", "provider" = 'openrouter';
