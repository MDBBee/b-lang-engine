ALTER TABLE "test_sessions" ADD COLUMN "name" text NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "lectures_user_id_name_key" ON "lectures" USING btree ("userId","name");--> statement-breakpoint
CREATE UNIQUE INDEX "test_sessions_user_id_name_key" ON "test_sessions" USING btree ("userId","name");