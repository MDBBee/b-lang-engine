ALTER TABLE "user_usage" ADD COLUMN "chatCount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_usage" ADD COLUMN "reviewCount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_usage" ADD COLUMN "uploadCount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_usage" ADD COLUMN "chatWindowStart" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "user_usage" ADD COLUMN "reviewWindowStart" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "user_usage" ADD COLUMN "uploadWindowStart" timestamp with time zone DEFAULT now() NOT NULL;