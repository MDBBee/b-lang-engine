ALTER TABLE "test_sessions" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "test_sessions" ADD COLUMN "template_id" uuid;--> statement-breakpoint
ALTER TABLE "test_sessions" ADD CONSTRAINT "test_sessions_template_id_test_sessions_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."test_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "test_sessions_user_template_uq" ON "test_sessions" USING btree ("userId","template_id");