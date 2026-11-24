ALTER TABLE "taxi_exam_question_help" DROP COLUMN "english_translation";--> statement-breakpoint
ALTER TABLE "taxi_exam_question_help" DROP COLUMN "question_breakdown";--> statement-breakpoint
ALTER TABLE "taxi_exam_question_help" DROP COLUMN "option_breakdowns";--> statement-breakpoint
-- Remove the phrase-by-phrase help the Literal/Logical pair replaced.
--
-- The three dropped columns above covered exam sets' own help rows. The same legacy
-- keys were also copied into the question jsonb of the bank and of every set, so they
-- are stripped here. Options are rebuilt with WITH ORDINALITY so A-D keep their order,
-- and each statement is guarded by its WHERE clause, so re-running changes nothing.
UPDATE "taxi_exam_question_bank"
SET "question" = ("question" - 'english' - 'questionBreakdown') || jsonb_build_object(
      'options',
      COALESCE((
        SELECT jsonb_agg(opt - 'english' - 'englishRationale' - 'breakdown' ORDER BY ord)
        FROM jsonb_array_elements("question" -> 'options') WITH ORDINALITY AS t(opt, ord)
      ), "question" -> 'options')
    )
WHERE jsonb_typeof("question" -> 'options') = 'array'
  AND (
    "question" ?| array['english', 'questionBreakdown']
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements("question" -> 'options') AS o(opt)
      WHERE o.opt ?| array['english', 'englishRationale', 'breakdown']
    )
  );--> statement-breakpoint
UPDATE "taxi_exam_sets"
SET "questions" = (
      SELECT jsonb_agg(
               (q - 'english' - 'questionBreakdown') || jsonb_build_object(
                 'options',
                 COALESCE((
                   SELECT jsonb_agg(opt - 'english' - 'englishRationale' - 'breakdown' ORDER BY o_ord)
                   FROM jsonb_array_elements(q -> 'options') WITH ORDINALITY AS o(opt, o_ord)
                 ), q -> 'options')
               )
               ORDER BY q_ord)
      FROM jsonb_array_elements("questions") WITH ORDINALITY AS t(q, q_ord)
    )
WHERE jsonb_typeof("questions") = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements("questions") AS t(q)
    WHERE q ?| array['english', 'questionBreakdown']
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(q -> 'options') AS o(opt)
        WHERE o.opt ?| array['english', 'englishRationale', 'breakdown']
      )
  );
