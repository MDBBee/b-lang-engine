ALTER TABLE "lectures" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "lectures" AS lecture
SET "is_default" = true
FROM "user" AS admin_user
WHERE lecture."userId" = admin_user."id"
  AND admin_user."role" = 'admin';
