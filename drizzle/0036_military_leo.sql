ALTER TABLE "llm_models" ADD COLUMN "declaredTtsParams" jsonb;--> statement-breakpoint
ALTER TABLE "llm_models" ADD COLUMN "probedTts" text;