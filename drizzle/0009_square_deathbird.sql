ALTER TABLE "app_settings" ADD COLUMN "jobGenerateConcurrency" integer;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "jobOcrConcurrency" integer;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "jobVoiceConcurrency" integer;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "parserWorkers" integer;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "ttsThreads" integer;