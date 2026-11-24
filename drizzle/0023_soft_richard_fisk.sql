ALTER TABLE "lectures" ADD COLUMN "source" text DEFAULT 'upload' NOT NULL;--> statement-breakpoint
ALTER TABLE "lectures" ADD COLUMN "scenario" text;--> statement-breakpoint
ALTER TABLE "lectures" ADD COLUMN "scenarioDescription" text;--> statement-breakpoint
ALTER TABLE "lectures" ADD COLUMN "scenarioPages" integer;