CREATE TABLE "yki_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"level" text NOT NULL,
	"part" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"tasks" jsonb NOT NULL,
	"answers" jsonb NOT NULL,
	"result" jsonb,
	"startedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"deadlineAt" timestamp with time zone,
	"submittedAt" timestamp with time zone,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "yki_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"level" text NOT NULL,
	"part" text NOT NULL,
	"task_type" text NOT NULL,
	"cefr" text NOT NULL,
	"topic" text NOT NULL,
	"title" text NOT NULL,
	"content" jsonb NOT NULL,
	"audio_keys" jsonb,
	"title_key" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "maxRecordingSeconds" integer;--> statement-breakpoint
ALTER TABLE "user_usage" ADD COLUMN "ykiExamCount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_usage" ADD COLUMN "ykiGradingCount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_usage" ADD COLUMN "ykiExamWindowStart" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "user_usage" ADD COLUMN "ykiGradingWindowStart" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "yki_attempts" ADD CONSTRAINT "yki_attempts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "yki_tasks" ADD CONSTRAINT "yki_tasks_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "yki_attempts_user_started_idx" ON "yki_attempts" USING btree ("user_id","startedAt");--> statement-breakpoint
CREATE UNIQUE INDEX "yki_tasks_level_part_title_key_uq" ON "yki_tasks" USING btree ("level","part","title_key");--> statement-breakpoint
CREATE INDEX "yki_tasks_level_part_task_type_idx" ON "yki_tasks" USING btree ("level","part","task_type");