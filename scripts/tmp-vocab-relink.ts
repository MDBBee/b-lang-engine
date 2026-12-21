/**
 * Re-run `0015`'s backfill, for the rows written between migrating and deploying.
 *
 * `0014` is additive, so an older engine keeps serving a migrated database — but it inserts
 * vocabulary rows with no `word_id`, and the new read inner-joins on that column, so those
 * words would be invisible once the new code is live. The migration ledger will not run
 * `0015` a second time, hence this.
 *
 * Both statements are the migration's own and are idempotent: `ON CONFLICT DO NOTHING` and
 * `WHERE word_id IS NULL`. Running it when nothing is unlinked reports 0 and changes nothing.
 *
 *   pnpm exec tsx scripts/tmp-vocab-relink.ts
 */
import "dotenv/config"
import { sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"

const before = await db.execute(
  sql`select count(*) as n from vocabulary where word_id is null and trim(word) <> ''`,
)
const unlinked = Number((before.rows[0] as { n: string }).n)
console.log(`unlinked rows: ${unlinked}`)
if (unlinked === 0) process.exit(0)

await db.execute(sql`
  INSERT INTO "vocabulary_words" ("word", "translation", "shallow_breakdown", "deep_breakdown")
  SELECT
    lower(trim(v."word")),
    COALESCE(max(NULLIF(trim(v."translation"), '')), ''),
    max(v."breakdown") FILTER (WHERE v."breakdown_depth" = 'shallow' AND v."breakdown" IS NOT NULL),
    max(v."breakdown") FILTER (WHERE v."breakdown_depth" = 'deep' AND v."breakdown" IS NOT NULL)
  FROM "vocabulary" v
  WHERE trim(v."word") <> ''
  GROUP BY lower(trim(v."word"))
  ON CONFLICT ("word") DO NOTHING
`)

await db.execute(sql`
  UPDATE "vocabulary" v
  SET "word_id" = w."id"
  FROM "vocabulary_words" w
  WHERE w."word" = lower(trim(v."word")) AND v."word_id" IS NULL
`)

const after = await db.execute(
  sql`select (select count(*) from vocabulary where word_id is null) as unlinked,
             (select count(*) from vocabulary_words) as shared_words`,
)
console.log(after.rows[0])
