-- Fold every existing per-user vocabulary row into the shared word table, then point the
-- user rows at it. Data only, so it is written with `generate --custom`: editing 0014
-- would change the hash the ledger keys on.
--
-- One shared row per normalised spelling. Where two users already hold the same word, each
-- depth takes whichever breakdown exists and `max()` picks between two of them — that is
-- lexicographic, so an arbitrary but deterministic choice, which is all a one-off backfill
-- of a few rows needs. `NULLIF` is only there so an empty translation never beats a real
-- one.
INSERT INTO "vocabulary_words" ("word", "translation", "shallow_breakdown", "deep_breakdown")
SELECT
  lower(trim(v."word")),
  COALESCE(max(NULLIF(trim(v."translation"), '')), ''),
  max(v."breakdown") FILTER (WHERE v."breakdown_depth" = 'shallow' AND v."breakdown" IS NOT NULL),
  max(v."breakdown") FILTER (WHERE v."breakdown_depth" = 'deep' AND v."breakdown" IS NOT NULL)
FROM "vocabulary" v
WHERE trim(v."word") <> ''
GROUP BY lower(trim(v."word"))
ON CONFLICT ("word") DO NOTHING;
--> statement-breakpoint
UPDATE "vocabulary" v
SET "word_id" = w."id"
FROM "vocabulary_words" w
WHERE w."word" = lower(trim(v."word"))
  AND v."word_id" IS NULL;
