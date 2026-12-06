CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"defaultProvider" text DEFAULT 'openrouter' NOT NULL,
	"defaultModel" text NOT NULL,
	"generateProvider" text DEFAULT 'openrouter' NOT NULL,
	"generateModel" text,
	"ttsProvider" text DEFAULT 'openrouter' NOT NULL,
	"ttsModel" text,
	"ttsVoice" text,
	"ttsVoiceAlt" text,
	"jobRetentionDays" integer,
	"rateLimitEnabled" boolean,
	"authBypassEnabled" boolean,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_settings_userId_unique" UNIQUE("userId")
);
--> statement-breakpoint
CREATE TABLE "chatbot_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chatbot_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversationId" uuid NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"lectureId" uuid,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lectureId" uuid,
	"testSessionId" uuid,
	"taxiSetId" uuid,
	"fromUserId" text NOT NULL,
	"toUserId" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"copyId" uuid,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"respondedAt" timestamp with time zone,
	"sharerSeenAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "device_code" (
	"id" text PRIMARY KEY NOT NULL,
	"device_code" text NOT NULL,
	"user_code" text NOT NULL,
	"user_id" text,
	"expires_at" timestamp NOT NULL,
	"status" text NOT NULL,
	"last_polled_at" timestamp,
	"polling_interval" integer,
	"client_id" text,
	"scope" text,
	CONSTRAINT "device_code_device_code_unique" UNIQUE("device_code"),
	CONSTRAINT "device_code_user_code_unique" UNIQUE("user_code")
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"label" text NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"result" jsonb,
	"error" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"startedAt" timestamp with time zone,
	"finishedAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lecture_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lectureId" uuid NOT NULL,
	"chunkIndex" integer NOT NULL,
	"text" text NOT NULL,
	"tokenCount" integer NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lecture_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lectureId" uuid NOT NULL,
	"title" text NOT NULL,
	"storageKey" text NOT NULL,
	"status" text DEFAULT 'uploading' NOT NULL,
	"extractionStatus" text DEFAULT 'pending' NOT NULL,
	"fileUrls" text[] DEFAULT '{}' NOT NULL,
	"pageCount" integer NOT NULL,
	"extractedText" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lecture_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lectureFileId" uuid NOT NULL,
	"imageUrl" text NOT NULL,
	"ocrText" text,
	"visionDescription" text,
	"pageNumber" integer NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lectures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"name" text NOT NULL,
	"source" text DEFAULT 'upload' NOT NULL,
	"scenario" text,
	"scenarioDescription" text,
	"scenarioPages" integer,
	"difficulty" text DEFAULT 'normal' NOT NULL,
	"generationError" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"value" text NOT NULL,
	"application" text DEFAULT 'text-vision' NOT NULL,
	"label" text NOT NULL,
	"contextWindow" integer NOT NULL,
	"declaredToolCalling" boolean DEFAULT false NOT NULL,
	"declaredStructuredOutputs" boolean DEFAULT false NOT NULL,
	"declaredVision" boolean DEFAULT false NOT NULL,
	"declaredTtsParams" jsonb,
	"declaredAt" timestamp with time zone,
	"probedToolCalling" text,
	"probedStructuredOutputs" text,
	"probedVision" text,
	"probedStreaming" text,
	"probedTts" text,
	"probeNotes" jsonb,
	"probedAt" timestamp with time zone,
	"pricingIn" numeric,
	"pricingOut" numeric,
	"vendor" text DEFAULT '' NOT NULL,
	"apiKeyEnv" text DEFAULT 'OPENROUTER_API_KEY' NOT NULL,
	"disabledFor" text[] DEFAULT '{}' NOT NULL,
	"taxiExamBaseline" text DEFAULT 'unmeasured' NOT NULL,
	"sortOrder" integer DEFAULT 0 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_models_value_unique" UNIQUE("value")
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"lectureId" uuid,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"type" text DEFAULT 'custom' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "progress_summary" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"xp" integer DEFAULT 0 NOT NULL,
	"streak" integer DEFAULT 0 NOT NULL,
	"lastActiveDate" date,
	"readingLevel" integer DEFAULT 1 NOT NULL,
	"writingLevel" integer DEFAULT 1 NOT NULL,
	"listeningLevel" integer DEFAULT 1 NOT NULL,
	"speakingLevel" integer DEFAULT 1 NOT NULL,
	"spellingLevel" integer DEFAULT 1 NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "progress_summary_userId_unique" UNIQUE("userId")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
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
CREATE TABLE "taxi_exam_question_bank" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"section_id" text NOT NULL,
	"difficulty" text DEFAULT 'normal' NOT NULL,
	"question_id" text NOT NULL,
	"question" jsonb NOT NULL,
	"source_set_id" uuid,
	"source_question_id" text NOT NULL,
	"created_by" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone,
	"status" text DEFAULT 'published' NOT NULL,
	"stem_key" text,
	"embedding" jsonb
);
--> statement-breakpoint
CREATE TABLE "taxi_exam_question_help" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"set_id" uuid NOT NULL,
	"question_id" text NOT NULL,
	"question_translation" jsonb,
	"option_translations" jsonb,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "taxi_exam_question_tail" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"section_id" text NOT NULL,
	"difficulty" text NOT NULL,
	"question_id" text NOT NULL,
	"tail" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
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
	"status" text DEFAULT 'ready' NOT NULL,
	"source_set_id" uuid,
	"questions" jsonb NOT NULL,
	"duplicate_warnings" jsonb,
	"semantic_duplicate_check" boolean DEFAULT false NOT NULL,
	"generation_status" text DEFAULT 'generating' NOT NULL,
	"bank_section_id" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"acceptedAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "test_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sessionId" uuid NOT NULL,
	"subtest" text,
	"questionType" text NOT NULL,
	"question" text NOT NULL,
	"passage" text,
	"options" jsonb,
	"correctAnswer" text NOT NULL,
	"userAnswer" text,
	"is_skipped" boolean DEFAULT false NOT NULL,
	"score" integer,
	"feedback" text,
	"feedbackTranslation" jsonb,
	"audioKey" text,
	"situation" text
);
--> statement-breakpoint
CREATE TABLE "test_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"lectureId" uuid,
	"name" text NOT NULL,
	"difficulty" text DEFAULT 'normal' NOT NULL,
	"subtest" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"template_id" uuid,
	"startedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"completedAt" timestamp with time zone,
	"score" integer
);
--> statement-breakpoint
CREATE TABLE "tutorial_translations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tutorial_id" uuid NOT NULL,
	"content_hash" text NOT NULL,
	"blocks" jsonb NOT NULL,
	"model" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tutorial_translations_tutorial_id_unique" UNIQUE("tutorial_id")
);
--> statement-breakpoint
CREATE TABLE "tutorials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lectureId" uuid NOT NULL,
	"content" text NOT NULL,
	"previousContent" text,
	"generatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tutorials_lectureId_unique" UNIQUE("lectureId")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"role" text DEFAULT 'user' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vocabulary" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"collection_id" uuid,
	"word" text NOT NULL,
	"context" text NOT NULL,
	"translation" text NOT NULL,
	"breakdown" text,
	"breakdown_depth" text,
	"repetitions" integer DEFAULT 0 NOT NULL,
	"easeFactor" numeric DEFAULT '2.5' NOT NULL,
	"interval" integer DEFAULT 0 NOT NULL,
	"nextReview" timestamp with time zone NOT NULL,
	"lastReviewed" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vocabulary_collections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chatbot_messages" ADD CONSTRAINT "chatbot_messages_conversationId_chatbot_conversations_id_fk" FOREIGN KEY ("conversationId") REFERENCES "public"."chatbot_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chatbot_messages" ADD CONSTRAINT "chatbot_messages_lectureId_lectures_id_fk" FOREIGN KEY ("lectureId") REFERENCES "public"."lectures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_shares" ADD CONSTRAINT "content_shares_lectureId_lectures_id_fk" FOREIGN KEY ("lectureId") REFERENCES "public"."lectures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_shares" ADD CONSTRAINT "content_shares_testSessionId_test_sessions_id_fk" FOREIGN KEY ("testSessionId") REFERENCES "public"."test_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_shares" ADD CONSTRAINT "content_shares_taxiSetId_taxi_exam_sets_id_fk" FOREIGN KEY ("taxiSetId") REFERENCES "public"."taxi_exam_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_shares" ADD CONSTRAINT "content_shares_fromUserId_user_id_fk" FOREIGN KEY ("fromUserId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_shares" ADD CONSTRAINT "content_shares_toUserId_user_id_fk" FOREIGN KEY ("toUserId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_code" ADD CONSTRAINT "device_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lecture_chunks" ADD CONSTRAINT "lecture_chunks_lectureId_lectures_id_fk" FOREIGN KEY ("lectureId") REFERENCES "public"."lectures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lecture_files" ADD CONSTRAINT "lecture_files_lectureId_lectures_id_fk" FOREIGN KEY ("lectureId") REFERENCES "public"."lectures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lecture_images" ADD CONSTRAINT "lecture_images_lectureFileId_lecture_files_id_fk" FOREIGN KEY ("lectureFileId") REFERENCES "public"."lecture_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_lectureId_lectures_id_fk" FOREIGN KEY ("lectureId") REFERENCES "public"."lectures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxi_exam_attempts" ADD CONSTRAINT "taxi_exam_attempts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxi_exam_attempts" ADD CONSTRAINT "taxi_exam_attempts_set_id_taxi_exam_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."taxi_exam_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxi_exam_question_bank" ADD CONSTRAINT "taxi_exam_question_bank_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxi_exam_question_help" ADD CONSTRAINT "taxi_exam_question_help_set_id_taxi_exam_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."taxi_exam_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxi_exam_sets" ADD CONSTRAINT "taxi_exam_sets_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_questions" ADD CONSTRAINT "test_questions_sessionId_test_sessions_id_fk" FOREIGN KEY ("sessionId") REFERENCES "public"."test_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_sessions" ADD CONSTRAINT "test_sessions_lectureId_lectures_id_fk" FOREIGN KEY ("lectureId") REFERENCES "public"."lectures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_sessions" ADD CONSTRAINT "test_sessions_template_id_test_sessions_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."test_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tutorial_translations" ADD CONSTRAINT "tutorial_translations_tutorial_id_tutorials_id_fk" FOREIGN KEY ("tutorial_id") REFERENCES "public"."tutorials"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tutorials" ADD CONSTRAINT "tutorials_lectureId_lectures_id_fk" FOREIGN KEY ("lectureId") REFERENCES "public"."lectures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vocabulary" ADD CONSTRAINT "vocabulary_collection_id_vocabulary_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."vocabulary_collections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vocabulary_collections" ADD CONSTRAINT "vocabulary_collections_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chatbot_messages_conversation_id_idx" ON "chatbot_messages" USING btree ("conversationId");--> statement-breakpoint
CREATE UNIQUE INDEX "content_shares_to_lecture_uq" ON "content_shares" USING btree ("toUserId","lectureId");--> statement-breakpoint
CREATE UNIQUE INDEX "content_shares_to_test_uq" ON "content_shares" USING btree ("toUserId","testSessionId");--> statement-breakpoint
CREATE UNIQUE INDEX "content_shares_to_taxi_set_uq" ON "content_shares" USING btree ("toUserId","taxiSetId");--> statement-breakpoint
CREATE INDEX "content_shares_to_user_status_idx" ON "content_shares" USING btree ("toUserId","status");--> statement-breakpoint
CREATE INDEX "content_shares_from_user_created_idx" ON "content_shares" USING btree ("fromUserId","createdAt");--> statement-breakpoint
CREATE INDEX "jobs_user_id_created_at_idx" ON "jobs" USING btree ("userId","createdAt");--> statement-breakpoint
CREATE INDEX "lecture_chunks_lecture_id_idx" ON "lecture_chunks" USING btree ("lectureId");--> statement-breakpoint
CREATE INDEX "lecture_files_lecture_id_idx" ON "lecture_files" USING btree ("lectureId");--> statement-breakpoint
CREATE INDEX "lecture_images_lecture_file_id_idx" ON "lecture_images" USING btree ("lectureFileId");--> statement-breakpoint
CREATE UNIQUE INDEX "lectures_user_id_name_key" ON "lectures" USING btree ("userId","name");--> statement-breakpoint
CREATE INDEX "taxi_exam_attempts_user_status_idx" ON "taxi_exam_attempts" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "taxi_exam_attempts_set_id_idx" ON "taxi_exam_attempts" USING btree ("set_id");--> statement-breakpoint
CREATE UNIQUE INDEX "taxi_exam_question_bank_source_question_uq" ON "taxi_exam_question_bank" USING btree ("source_set_id","source_question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "taxi_exam_question_bank_stem_key_published_uq" ON "taxi_exam_question_bank" USING btree ("stem_key") WHERE "taxi_exam_question_bank"."status" = 'published';--> statement-breakpoint
CREATE INDEX "taxi_exam_question_bank_section_status_idx" ON "taxi_exam_question_bank" USING btree ("section_id","status");--> statement-breakpoint
CREATE INDEX "taxi_exam_question_bank_section_status_accepted_idx" ON "taxi_exam_question_bank" USING btree ("section_id","status","accepted_at");--> statement-breakpoint
CREATE INDEX "taxi_exam_question_bank_section_difficulty_status_idx" ON "taxi_exam_question_bank" USING btree ("section_id","difficulty","status");--> statement-breakpoint
CREATE INDEX "taxi_exam_question_bank_accepted_at_idx" ON "taxi_exam_question_bank" USING btree ("accepted_at");--> statement-breakpoint
CREATE INDEX "taxi_exam_question_help_set_question_idx" ON "taxi_exam_question_help" USING btree ("set_id","question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "taxi_exam_question_tail_question_uq" ON "taxi_exam_question_tail" USING btree ("question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "taxi_exam_question_tail_scope_uq" ON "taxi_exam_question_tail" USING btree ("section_id","difficulty","tail");--> statement-breakpoint
CREATE INDEX "taxi_exam_sets_user_created_idx" ON "taxi_exam_sets" USING btree ("user_id","createdAt");--> statement-breakpoint
CREATE INDEX "taxi_exam_sets_user_status_idx" ON "taxi_exam_sets" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "taxi_exam_sets_user_bank_section_idx" ON "taxi_exam_sets" USING btree ("user_id","bank_section_id","createdAt");--> statement-breakpoint
CREATE INDEX "test_questions_session_id_idx" ON "test_questions" USING btree ("sessionId");--> statement-breakpoint
CREATE UNIQUE INDEX "test_sessions_user_id_name_key" ON "test_sessions" USING btree ("userId","name");--> statement-breakpoint
CREATE UNIQUE INDEX "test_sessions_user_template_uq" ON "test_sessions" USING btree ("userId","template_id");--> statement-breakpoint
CREATE INDEX "vocabulary_user_id_idx" ON "vocabulary" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "vocabulary_next_review_idx" ON "vocabulary" USING btree ("nextReview");--> statement-breakpoint
CREATE INDEX "vocabulary_collections_user_id_idx" ON "vocabulary_collections" USING btree ("user_id");