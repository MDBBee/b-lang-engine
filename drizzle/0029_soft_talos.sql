-- `is_skipped` was added to the database directly with db:push, so drizzle's generated
-- diff also tried to add it here. That statement is dropped: the column already exists
-- and re-adding it fails. The snapshot still records both columns, so later diffs are
-- unaffected.
ALTER TABLE "test_questions" ADD COLUMN "audioKey" text;
