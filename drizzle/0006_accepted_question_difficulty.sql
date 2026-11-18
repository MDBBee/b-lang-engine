ALTER TABLE "taxi_exam_question_bank"
  ADD COLUMN "difficulty" text NOT NULL DEFAULT 'normal';
--> statement-breakpoint
UPDATE "taxi_exam_question_bank" AS bank
SET "difficulty" = CASE WHEN sets."difficulty" = 'hard' THEN 'hard' ELSE 'normal' END
FROM "taxi_exam_sets" AS sets
WHERE bank."source_set_id" = sets."id";
--> statement-breakpoint
CREATE INDEX "taxi_exam_question_bank_section_difficulty_status_idx"
  ON "taxi_exam_question_bank" USING btree ("section_id", "difficulty", "status");
