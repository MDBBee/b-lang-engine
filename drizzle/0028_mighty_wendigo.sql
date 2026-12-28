CREATE TABLE "yki_news" (
	"id" text PRIMARY KEY NOT NULL,
	"content" jsonb NOT NULL,
	"changes" jsonb NOT NULL,
	"checked_at" timestamp with time zone NOT NULL
);
