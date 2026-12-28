ALTER TABLE "yki_attempts" ADD COLUMN "exam_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "yki_attempts_exam_part_uq" ON "yki_attempts" USING btree ("exam_id","part");