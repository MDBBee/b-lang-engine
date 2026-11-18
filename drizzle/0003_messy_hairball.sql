CREATE TABLE "taxi_exam_question_help" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"set_id" uuid NOT NULL,
	"question_id" text NOT NULL,
	"english_translation" text,
	"question_breakdown" jsonb,
	"option_breakdowns" jsonb,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "taxi_exam_sets" ADD COLUMN "generation_status" text DEFAULT 'generating' NOT NULL;--> statement-breakpoint
ALTER TABLE "taxi_exam_question_help" ADD CONSTRAINT "taxi_exam_question_help_set_id_taxi_exam_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."taxi_exam_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "taxi_exam_question_help_set_question_idx" ON "taxi_exam_question_help" USING btree ("set_id","question_id");