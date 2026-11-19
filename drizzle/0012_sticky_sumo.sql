ALTER TABLE "llm_models" ADD COLUMN "sortOrder" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Backfill the fallback-chain order from the position each model held in the LLM_MODELS array.
--
-- Without this every seeded row shares one "createdAt" (a single INSERT, one now()), so ordering
-- by it would tie and Postgres would return ties arbitrarily. That is precisely the bug that made
-- bank questions reorder after an edit; see listSectionQuestions, which now carries an
-- asc(questionId) tiebreaker. Every catalogue query sorts by "sortOrder", then "value".
UPDATE "llm_models" SET "sortOrder" = 1 WHERE "value" = 'openai/gpt-4o-mini';--> statement-breakpoint
UPDATE "llm_models" SET "sortOrder" = 2 WHERE "value" = 'qwen/qwen3.7-flash';--> statement-breakpoint
UPDATE "llm_models" SET "sortOrder" = 3 WHERE "value" = 'nvidia/nemotron-3.5-super-vl:free';--> statement-breakpoint
UPDATE "llm_models" SET "sortOrder" = 4 WHERE "value" = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free';--> statement-breakpoint
UPDATE "llm_models" SET "sortOrder" = 5 WHERE "value" = 'google/gemma-4-26b-a4b-it:free';--> statement-breakpoint
UPDATE "llm_models" SET "sortOrder" = 6 WHERE "value" = 'cohere/north-mini-code:free';--> statement-breakpoint
UPDATE "llm_models" SET "sortOrder" = 7 WHERE "value" = 'openrouter/free';
