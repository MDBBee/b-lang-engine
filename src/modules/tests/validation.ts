import { z } from "zod"

export const TEST_DIFFICULTIES = ["normal", "hard"] as const

/**
 * The five skills a mixed test is spread across.
 *
 * Kept apart from SUBTESTS because "all" means exactly these: the five YKI subtests.
 * A skill added to SUBTESTS is offered on its own without changing what "all"
 * produces — which is why "listening-speaking" is absent here.
 *
 * Nothing divides evenly any more: the count is any number from 1 to 21, so
 * `allocateSkillCounts` hands out the remainder a question at a time. The old three
 * counts were chosen to divide by seven exactly; that is no longer a property worth
 * preserving.
 */
export const MIXED_SKILLS = ["reading", "writing", "listening", "speaking", "spelling"] as const
export type MixedSkill = (typeof MIXED_SKILLS)[number]

/**
 * Every skill a test can be built for.
 *
 * "listening-speaking" is the one that is not a YKI subtest of its own: it is a
 * comprehension passage the student hears and then answers aloud, so it exercises the
 * two together the way a real conversation does.
 *
 * "comprehension" is the other: one four-paragraph text the whole test's comprehension
 * questions are asked about, which the student may read, hear as a whole, or hear one
 * paragraph at a time. It is not a YKI subtest either, so it stays out of MIXED_SKILLS.
 */
export const SUBTESTS = [...MIXED_SKILLS, "listening-speaking", "comprehension"] as const
export type Subtest = (typeof SUBTESTS)[number]

/**
 * What the student may ask for. "all" is not a skill: it is one test session whose
 * questions are spread across MIXED_SKILLS, each question tagged with its own skill.
 */
export const TEST_SKILLS = [...SUBTESTS, "all"] as const
export type TestSkill = (typeof TEST_SKILLS)[number]

/**
 * The skills a request asked for, in SUBTESTS order and without repeats.
 *
 * Normalised here rather than at the call site so the prompt's breakdown, the stored
 * `skills` column and the on-screen label all read in the same order whatever order the
 * boxes were ticked in.
 */
export function normaliseSkills(skills: readonly string[]): Subtest[] {
  return SUBTESTS.filter((skill) => skills.includes(skill))
}

/**
 * What one session's `subtest` column says for a given selection.
 *
 * One skill is stored as itself. Two or more are stored as "all", which already means
 * "every question carries its own skill" everywhere downstream — evaluation, progress,
 * audio warming and the review all read `question.subtest ?? session.subtest`, so a new
 * value here would have had to be taught to each of them.
 */
export function sessionSubtestFor(skills: readonly Subtest[]): TestSkill {
  return skills.length === 1 ? (skills[0] as Subtest) : "all"
}

/**
 * Whether a question of this skill is heard rather than read.
 *
 * Said once, because three places have to agree: generation warms the audio, the audio
 * endpoint refuses anything else, and the browser draws a Play button. They were each
 * comparing against "listening" on their own, so a new heard skill would have been
 * silently mute on one of the three.
 */
export function isHeardSkill(skill: string | null | undefined): boolean {
  return skill === "listening" || skill === "listening-speaking" || isComprehensionSkill(skill)
}

/**
 * Whether this skill is the shared four-paragraph comprehension.
 *
 * Said here rather than compared inline because four places turn on it: generation copies
 * one passage across the skill's questions, warming records the whole text and each
 * paragraph, the audio endpoint accepts a paragraph index, and the browser draws the
 * paragraph players instead of a single Play button.
 */
export function isComprehensionSkill(skill: string | null | undefined): boolean {
  return skill === "comprehension"
}

/**
 * The paragraphs of a comprehension passage, in order.
 *
 * Split on blank lines, which is what the prompt asks the model to separate them with.
 * One function rather than a split at each call site, because the index the browser asks
 * for has to name the same paragraph the engine synthesised and the same one it shows.
 */
export function comprehensionParagraphs(passage: string | null | undefined): string[] {
  return (passage ?? "")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
}

/** Whether this skill is answered by speaking rather than typing. */
export function isSpokenSkill(skill: string | null | undefined): boolean {
  return skill === "speaking" || skill === "listening-speaking" || isComprehensionSkill(skill)
}

/**
 * Where a test's material comes from.
 *
 * "lecture" is the original path: the questions are written from a lesson the student
 * already has. "scenario" needs no lecture at all — the student describes a situation and
 * the model invents the Finnish for it, which is what lets a test be the first thing
 * somebody makes.
 */
export const TEST_SOURCES = ["lecture", "scenario"] as const
export type TestSource = (typeof TEST_SOURCES)[number]

/** How much scenario a student may describe, matching the lecture scenario field. */
export const MAX_TEST_SCENARIO_LENGTH = 2000

export const createTestSchema = z
  .object({
    source: z.enum(TEST_SOURCES).default("lecture"),
    /** Required on the lecture branch only, so a scenario test needs no lecture. */
    lectureId: z.uuid("Invalid lecture ID").optional(),
    /** The situation to build the test from. Required on the scenario branch. */
    scenarioDescription: z.string().trim().max(MAX_TEST_SCENARIO_LENGTH).optional(),
    /**
     * Which skills the test covers. One is a single-skill test; several is a mixed one.
     *
     * An array rather than the old single `subtest` with its "all" member: the student
     * ticks boxes, so any combination has to travel, and "all" could only ever say
     * "the five". Normalised to SUBTESTS order and deduped, so ticking the same box
     * twice — or in a different order — asks for the same test.
     */
    skills: z
      .array(z.enum(SUBTESTS, { message: `Invalid skill. Must be one of: ${SUBTESTS.join(", ")}` }))
      .min(1, "Choose at least one skill.")
      .transform(normaliseSkills),
    difficulty: z
      .enum(TEST_DIFFICULTIES, { message: "Invalid difficulty. Must be one of: normal, hard" })
      .default("normal"),
    /**
     * Any whole number from 1 to 21, not the three the dialog used to offer.
     *
     * A student who wants a single question to practise one thing was refused by the
     * literal union, which is what this replaced. The ceiling stays at 21 because that
     * is the largest count ever generated: the whole test is one streamed model call
     * with no token budget set at the call site, so a higher number is untested rather
     * than merely bigger.
     *
     * The division across skills already handled a remainder — `allocateSkillCounts`
     * floors and then hands the leftovers out one apiece — so nothing downstream needed
     * teaching. The one rule that matters is the `superRefine` below: every ticked skill
     * must get a question.
     */
    questionCount: z.number().int().min(1).max(21).default(7),
    /**
     * The student's own words, appended to the name the engine composes.
     *
     * Only the addition travels: the engine puts the lecture's name — or the scenario's
     * opening words — in front, so the prefix cannot be spoofed.
     */
    nameSuffix: z.string().trim().max(80).optional(),
  })
  // Checked here rather than in the service, so a refusal is a 400 naming the field the
  // student has to fix. The two branches need different things and neither field can be
  // required outright: a lecture test has no scenario and a scenario test has no lecture.
  .superRefine((input, ctx) => {
    // Every ticked skill has to get at least one question, or a student would tick a box
    // and silently receive nothing of it: the mix is divided evenly across the selection.
    if (input.questionCount < input.skills.length) {
      ctx.addIssue({
        code: "custom",
        path: ["skills"],
        message: `${input.questionCount} questions cannot cover ${input.skills.length} skills. Pick fewer skills or more questions.`,
      })
    }
    if (input.source === "scenario") {
      if (!input.scenarioDescription) {
        ctx.addIssue({
          code: "custom",
          path: ["scenarioDescription"],
          message: "Describe the situation you want to be tested on.",
        })
      }
      return
    }
    if (!input.lectureId) {
      ctx.addIssue({
        code: "custom",
        path: ["lectureId"],
        message: "Choose a lecture for this test.",
      })
    }
  })

export type CreateTestInput = z.infer<typeof createTestSchema>

export const saveAnswersSchema = z.object({
  answers: z
    .array(
      z.union([
        z.object({
          questionId: z.uuid("Invalid question ID"),
          answer: z.string().min(1, "Answer cannot be empty"),
        }),
        z.object({
          questionId: z.uuid("Invalid question ID"),
          skipped: z.boolean(),
        }),
      ]),
    )
    .min(1, "At least one answer or skip is required"),
})

/**
 * Which part of a comprehension text to play: the whole thing, or one paragraph.
 *
 * An index rather than the text itself, because the engine reads the passage from the
 * database and never synthesises what a client sent — synthesis costs CPU, so accepting
 * arbitrary text would hand a caller a way to spend the engine's time at will.
 */
export const questionAudioSchema = z.object({
  paragraph: z.int().min(0).max(19).optional(),
})

export const historyQuerySchema = z.object({
  lectureId: z.uuid("Invalid lecture ID").optional(),
})

/**
 * Fields of a question in the student's own test that they may correct.
 *
 * `score`, `feedback` and `userAnswer` are deliberately absent: the first two are
 * evaluation output (editable, a student could grade themselves) and the third belongs
 * to `saveAnswersSchema`.
 */
export const updateTestQuestionSchema = z
  .object({
    question: z.string().min(1, "Question cannot be empty").max(2000).optional(),
    passage: z.string().max(10000).nullable().optional(),
    // Editable like the passage: a framing line the leak check cleared, or the model
    // never wrote, is something an admin should be able to put right by hand.
    situation: z.string().max(300).nullable().optional(),
    options: z
      .array(z.string().min(1).max(700))
      .min(2, "A question needs at least two options")
      .max(6)
      .optional(),
    correctAnswer: z.string().min(1, "Correct answer cannot be empty").max(2000).optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: "Provide at least one field to change",
  })

export type UpdateTestQuestionInput = z.infer<typeof updateTestQuestionSchema>
