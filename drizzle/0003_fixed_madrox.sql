CREATE TABLE "user_limits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"activity" text NOT NULL,
	"maxCount" integer,
	"window" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "maxUploadMb" integer;--> statement-breakpoint
ALTER TABLE "user_limits" ADD CONSTRAINT "user_limits_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_limits_user_activity_idx" ON "user_limits" USING btree ("userId","activity");