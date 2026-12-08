-- Gives every existing non-admin account its usage row.
--
-- The row is also created lazily, on the first read of a user's own limits, which happens
-- when they sign in. This backfill is so that the table is true the moment it exists
-- rather than only for whoever has signed in since: "every non-admin owns a row" should
-- not quietly mean "every non-admin who has been back".
--
-- Counters start at 0 and the window instants at now(), from the column defaults. Admins
-- are excluded on purpose — nothing caps them, so a counter nothing reads would be noise.
-- `IS DISTINCT FROM` rather than `<>`, so a null role would still be included.
INSERT INTO "user_usage" ("userId")
SELECT "id" FROM "user" WHERE "role" IS DISTINCT FROM 'admin'
ON CONFLICT ("userId") DO NOTHING;
