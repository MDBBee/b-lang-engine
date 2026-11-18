CREATE TABLE "taxi_exam_question_bank" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"section_id" text NOT NULL,
	"question_id" text NOT NULL,
	"question" jsonb NOT NULL,
	"source_set_id" uuid NOT NULL,
	"source_question_id" text NOT NULL,
	"created_by" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'published' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "taxi_exam_sets" ADD COLUMN "bank_section_id" text;--> statement-breakpoint
ALTER TABLE "taxi_exam_question_bank" ADD CONSTRAINT "taxi_exam_question_bank_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "taxi_exam_question_bank_source_question_uq" ON "taxi_exam_question_bank" USING btree ("source_set_id","source_question_id");--> statement-breakpoint
CREATE INDEX "taxi_exam_question_bank_section_status_idx" ON "taxi_exam_question_bank" USING btree ("section_id","status");--> statement-breakpoint
CREATE INDEX "taxi_exam_question_bank_accepted_at_idx" ON "taxi_exam_question_bank" USING btree ("accepted_at");--> statement-breakpoint
CREATE INDEX "taxi_exam_sets_user_bank_section_idx" ON "taxi_exam_sets" USING btree ("user_id","bank_section_id","createdAt");