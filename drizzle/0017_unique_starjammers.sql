CREATE TABLE "taxi_exam_question_tail" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"section_id" text NOT NULL,
	"difficulty" text NOT NULL,
	"question_id" text NOT NULL,
	"tail" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "taxi_exam_question_tail_question_uq" ON "taxi_exam_question_tail" USING btree ("question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "taxi_exam_question_tail_scope_uq" ON "taxi_exam_question_tail" USING btree ("section_id","difficulty","tail");