ALTER TABLE "test_sessions" DROP CONSTRAINT "test_sessions_lectureId_lectures_id_fk";
--> statement-breakpoint
ALTER TABLE "test_sessions" ALTER COLUMN "lectureId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "test_sessions" ADD CONSTRAINT "test_sessions_lectureId_lectures_id_fk" FOREIGN KEY ("lectureId") REFERENCES "public"."lectures"("id") ON DELETE set null ON UPDATE no action;