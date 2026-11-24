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
ALTER TABLE "tutorial_translations" ADD CONSTRAINT "tutorial_translations_tutorial_id_tutorials_id_fk" FOREIGN KEY ("tutorial_id") REFERENCES "public"."tutorials"("id") ON DELETE cascade ON UPDATE no action;