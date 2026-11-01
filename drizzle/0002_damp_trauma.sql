CREATE TABLE "taxi_exam_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"set_id" uuid NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"time_limit_minutes" integer DEFAULT 0 NOT NULL,
	"current_question_index" integer DEFAULT 0 NOT NULL,
	"answers" jsonb NOT NULL,
	"startedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"deadlineAt" timestamp with time zone,
	"pausedAt" timestamp with time zone,
	"remaining_seconds" integer,
	"finishedAt" timestamp with time zone,
	"correct_count" integer,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "taxi_exam_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"difficulty" text NOT NULL,
	"provider" text DEFAULT 'openrouter' NOT NULL,
	"model" text NOT NULL,
	"question_count" integer NOT NULL,
	"custom_prompt" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"source_set_id" uuid,
	"questions" jsonb NOT NULL,
	"duplicate_warnings" jsonb,
	"semantic_duplicate_check" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"acceptedAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "vocabulary_collections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "role" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "vocabulary" ADD COLUMN "collection_id" uuid;--> statement-breakpoint
ALTER TABLE "taxi_exam_attempts" ADD CONSTRAINT "taxi_exam_attempts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxi_exam_attempts" ADD CONSTRAINT "taxi_exam_attempts_set_id_taxi_exam_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."taxi_exam_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxi_exam_sets" ADD CONSTRAINT "taxi_exam_sets_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vocabulary_collections" ADD CONSTRAINT "vocabulary_collections_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "taxi_exam_attempts_user_status_idx" ON "taxi_exam_attempts" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "taxi_exam_attempts_set_id_idx" ON "taxi_exam_attempts" USING btree ("set_id");--> statement-breakpoint
CREATE INDEX "taxi_exam_sets_user_created_idx" ON "taxi_exam_sets" USING btree ("user_id","createdAt");--> statement-breakpoint
CREATE INDEX "taxi_exam_sets_user_status_idx" ON "taxi_exam_sets" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "vocabulary_collections_user_id_idx" ON "vocabulary_collections" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "vocabulary" ADD CONSTRAINT "vocabulary_collection_id_vocabulary_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."vocabulary_collections"("id") ON DELETE set null ON UPDATE no action;
