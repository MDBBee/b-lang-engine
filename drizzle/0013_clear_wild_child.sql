CREATE TABLE "lecture_audio" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lectureId" uuid NOT NULL,
	"storageKey" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lecture_audio_storageKey_unique" UNIQUE("storageKey")
);
--> statement-breakpoint
ALTER TABLE "lecture_audio" ADD CONSTRAINT "lecture_audio_lectureId_lectures_id_fk" FOREIGN KEY ("lectureId") REFERENCES "public"."lectures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lecture_audio_lecture_id_idx" ON "lecture_audio" USING btree ("lectureId");