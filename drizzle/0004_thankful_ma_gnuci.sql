CREATE TABLE "user_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"lectureCount" integer DEFAULT 0 NOT NULL,
	"testCount" integer DEFAULT 0 NOT NULL,
	"taxiExamCount" integer DEFAULT 0 NOT NULL,
	"lectureWindowStart" timestamp with time zone DEFAULT now() NOT NULL,
	"testWindowStart" timestamp with time zone DEFAULT now() NOT NULL,
	"taxiExamWindowStart" timestamp with time zone DEFAULT now() NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_usage_userId_unique" UNIQUE("userId")
);
--> statement-breakpoint
ALTER TABLE "user_usage" ADD CONSTRAINT "user_usage_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;