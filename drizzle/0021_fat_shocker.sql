ALTER TABLE "llm_models" ALTER COLUMN "proLocked" SET DEFAULT true;--> statement-breakpoint
ALTER TABLE "llm_models" ADD COLUMN "userLocked" boolean DEFAULT true NOT NULL;