ALTER TABLE "app_settings" ALTER COLUMN "userId" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "chatbot_conversations" ALTER COLUMN "userId" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "lectures" ALTER COLUMN "userId" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "notes" ALTER COLUMN "userId" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "progress_summary" ALTER COLUMN "userId" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "test_sessions" ALTER COLUMN "userId" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "vocabulary" ALTER COLUMN "userId" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "progress_summary" ADD COLUMN "lastActiveDate" date;--> statement-breakpoint
CREATE INDEX "vocabulary_user_id_idx" ON "vocabulary" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "vocabulary_next_review_idx" ON "vocabulary" USING btree ("nextReview");
