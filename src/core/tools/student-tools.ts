/**
 * The tools a student's agent may use on that student's own data.
 *
 * Every one is `access: "owner"`: any signed-in user may call it, and the engine route it
 * dispatches to checks row ownership itself, so the agent reaches exactly the rows the
 * person chatting with it could reach in the browser — no more. That is why these need no
 * admin guard and no identity of their own.
 *
 * Contrast `TAXI_BANK_TOOLS`, which are admin-only because the taxi-exam bank is *shared*:
 * one edit there changes the question for every learner. Lecture, vocabulary and test rows
 * belong to one student, so the blast radius of a mistake is their own account.
 *
 * This module must stay database-free, like `registry.ts` — the MCP server imports the
 * catalogue with no `DATABASE_URL`.
 */
import { z } from "zod"
import type { ToolDefinition } from "./registry.js"
import { updateTestQuestionSchema } from "../../modules/tests/validation.js"

const field = (payload: unknown, key: string): unknown =>
  payload && typeof payload === "object" ? (payload as Record<string, unknown>)[key] : undefined

/** Build `?a=1&b=2`, skipping undefined values, with a leading `?` when non-empty. */
function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value)
  const text = search.toString()
  return text ? `?${text}` : ""
}

const q = (id: string) => encodeURIComponent(id)

const uuid = z.string().uuid()

/** Tool names here that only read. Merged into the registry's read-only set. */
export const STUDENT_READ_ONLY = [
  "list_my_lectures",
  "get_my_lecture",
  "get_my_tutorial",
  "list_my_vocabulary",
  "list_my_vocabulary_folders",
  "get_my_progress",
  "list_my_tests",
  "get_my_test",
] as const

export const STUDENT_TOOLS: ToolDefinition[] = [
  // ---- reading the student's material and shared defaults ---------------------------
  {
    name: "list_my_lectures",
    title: "List my lectures",
    access: "owner",
    description:
      "Lectures available to the signed-in student, including their own and admin defaults, with title, source and extraction status. Start here when they refer to a lecture by name.",
    request: () => ({ method: "GET", path: "/api/lectures" }),
  },
  {
    name: "get_my_lecture",
    title: "Get one of my lectures",
    access: "owner",
    description:
      "An available lecture with its uploaded files. Admin defaults are read-only. Use list_my_lectures first to find the id.",
    inputSchema: { lectureId: uuid },
    request: (args) => ({ method: "GET", path: `/api/lectures/${q(args.lectureId as string)}` }),
  },
  {
    name: "get_my_tutorial",
    title: "Read my lesson",
    access: "owner",
    description:
      "The generated Finnish lesson for an available lecture. Admin defaults are read-only. Returns null when none has been generated yet.",
    inputSchema: { lectureId: uuid },
    request: (args) => ({
      method: "GET",
      path: `/api/lectures/${q(args.lectureId as string)}/tutorial`,
    }),
    extract: (payload) => field(payload, "tutorial") ?? null,
  },
  {
    name: "list_my_vocabulary",
    title: "List my vocabulary",
    access: "owner",
    description: [
      "The student's saved words with translations and review schedule.",
      "Pass due: true for only the words ready to review now, or search with q.",
    ].join(" "),
    inputSchema: {
      q: z.string().max(200).optional(),
      sort: z.enum(["word", "created", "nextReview"]).optional(),
      order: z.enum(["asc", "desc"]).optional(),
      due: z.boolean().optional(),
      collectionId: uuid.optional(),
    },
    request: (args) => ({
      method: "GET",
      path: `/api/vocabulary${query({
        q: args.q as string | undefined,
        sort: args.sort as string | undefined,
        order: args.order as string | undefined,
        due: args.due === undefined ? undefined : String(args.due),
        collectionId: args.collectionId as string | undefined,
      })}`,
    }),
    extract: (payload) => field(payload, "vocabulary"),
  },
  {
    name: "list_my_vocabulary_folders",
    title: "List my vocabulary folders",
    access: "owner",
    description: "The student's vocabulary folders, for filing a new word into one of them.",
    request: () => ({ method: "GET", path: "/api/vocabulary/collections" }),
    extract: (payload) => field(payload, "collections"),
  },
  {
    name: "get_my_progress",
    title: "Get my progress",
    access: "owner",
    description:
      "The student's XP, streak and per-skill levels. Returns null before they have any recorded activity.",
    request: () => ({ method: "GET", path: "/api/progress" }),
    extract: (payload) => field(payload, "progress") ?? null,
  },
  {
    name: "list_my_tests",
    title: "List my tests",
    access: "owner",
    description:
      "The student's own test sessions with status and score, newest first. Narrow to one lecture with lectureId.",
    inputSchema: { lectureId: uuid.optional() },
    request: (args) => ({
      method: "GET",
      path: `/api/tests${query({ lectureId: args.lectureId as string | undefined })}`,
    }),
    extract: (payload) => field(payload, "tests"),
  },
  {
    name: "get_my_test",
    title: "Read one of my tests",
    access: "owner",
    description: [
      "One of the student's tests with every question: prompt, passage, options, correct answer,",
      "their own answer and any feedback. Read this before correcting a question they say looks wrong.",
    ].join(" "),
    inputSchema: { testId: uuid },
    request: (args) => ({ method: "GET", path: `/api/tests/${q(args.testId as string)}` }),
  },

  // ---- changing the student's own material ------------------------------------------
  {
    name: "update_my_tutorial",
    title: "Edit my lesson",
    access: "owner",
    description: [
      "Replace the whole markdown body of one of the student's lessons.",
      "This is not a patch: send the complete lesson, so read it with get_my_tutorial first",
      "and keep everything the student did not ask to change.",
    ].join(" "),
    inputSchema: { lectureId: uuid, content: z.string().min(1).max(100000) },
    request: (args) => ({
      method: "PUT",
      path: `/api/lectures/${q(args.lectureId as string)}/tutorial`,
      body: { content: args.content },
    }),
    extract: (payload) => field(payload, "tutorial"),
  },
  {
    name: "update_my_test_question",
    title: "Correct a question in my test",
    access: "owner",
    description: [
      "Fix a question in one of the student's own tests — a wrong option, a typo, a mis-keyed answer.",
      "Only the fields given are changed. Refused once the test is scored, because the stored score",
      "would no longer describe the question. Scores and feedback cannot be edited this way.",
    ].join(" "),
    inputSchema: {
      testId: uuid,
      questionId: uuid,
      question: z.string().min(1).max(2000).optional(),
      passage: z.string().max(10000).nullable().optional(),
      options: z.array(z.string().min(1).max(700)).min(2).max(6).optional(),
      correctAnswer: z.string().min(1).max(2000).optional(),
    },
    request: ({ testId, questionId, ...changes }) => ({
      method: "PATCH",
      path: `/api/tests/${q(testId as string)}/questions/${q(questionId as string)}`,
      // Re-parsed so a call carrying only ids is refused here, with the schema's own
      // message, rather than reaching the engine as an empty update.
      body: updateTestQuestionSchema.parse(changes),
    }),
    extract: (payload) => field(payload, "question"),
  },
  {
    name: "add_vocabulary_word",
    title: "Save a word",
    access: "owner",
    description:
      "Add one Finnish word to the student's vocabulary with its translation, optionally filed in a folder. It enters the spaced-repetition schedule immediately.",
    inputSchema: {
      word: z.string().min(1).max(200),
      translation: z.string().min(1).max(500),
      context: z.string().max(2000).optional(),
      collectionId: uuid.nullable().optional(),
    },
    request: (args) => ({ method: "POST", path: "/api/vocabulary", body: args }),
    extract: (payload) => field(payload, "vocabulary"),
  },
  {
    name: "update_vocabulary_word",
    title: "Edit a saved word",
    access: "owner",
    description:
      "Correct one of the student's saved words — its spelling, translation, example sentence or folder. Only the fields given are changed.",
    inputSchema: {
      vocabularyId: uuid,
      word: z.string().min(1).max(200).optional(),
      translation: z.string().min(1).max(500).optional(),
      context: z.string().max(2000).optional(),
      collectionId: uuid.nullable().optional(),
    },
    request: ({ vocabularyId, ...edit }) => ({
      method: "PUT",
      path: `/api/vocabulary/${q(vocabularyId as string)}`,
      body: edit,
    }),
    extract: (payload) => field(payload, "vocabulary"),
  },
  {
    name: "create_vocabulary_folder",
    title: "Create a vocabulary folder",
    access: "owner",
    description: "Make a new folder to group the student's words.",
    inputSchema: { name: z.string().trim().min(1).max(80) },
    request: (args) => ({ method: "POST", path: "/api/vocabulary/collections", body: args }),
    extract: (payload) => field(payload, "collection"),
  },
  {
    name: "review_vocabulary_word",
    title: "Record a word review",
    access: "owner",
    description: [
      "Record how well the student recalled one word, quality 0-5, which reschedules it (SM-2) and earns XP.",
      "Only for a review they actually did — never grade on their behalf.",
    ].join(" "),
    inputSchema: { vocabularyId: uuid, quality: z.number().int().min(0).max(5) },
    request: (args) => ({
      method: "POST",
      path: "/api/vocabulary/review",
      body: { vocabularyId: args.vocabularyId, quality: args.quality },
    }),
  },
  {
    name: "generate_my_test",
    title: "Generate a test for me",
    access: "owner",
    description:
      "Build a new practice test from one of the student's lectures or an admin default. Spends OpenRouter credits, so ask before using it unprompted.",
    inputSchema: {
      lectureId: uuid,
      subtest: z.enum(["reading", "writing", "listening", "speaking", "spelling"]),
      level: z.enum(["A1", "A2", "B1", "B2", "C1", "C2"]).optional(),
      questionCount: z.union([z.literal(5), z.literal(10), z.literal(15)]).optional(),
    },
    request: (args) => ({ method: "POST", path: "/api/tests", body: args }),
  },

  // ---- removing the student's own material ------------------------------------------
  {
    name: "delete_my_lecture",
    title: "Delete one of my lectures",
    access: "owner",
    description: [
      "Permanently delete one of the student's lectures. This also removes its uploaded files,",
      "its generated lesson and its tests. It cannot be undone, so confirm the title with the",
      "student before proposing it.",
    ].join(" "),
    inputSchema: { lectureId: uuid },
    request: (args) => ({ method: "DELETE", path: `/api/lectures/${q(args.lectureId as string)}` }),
    // The engine answers 204, so report what went.
    extract: (_payload, args) => ({ deleted: args.lectureId }),
  },
  {
    name: "delete_my_lecture_file",
    title: "Delete a file from my lecture",
    access: "owner",
    description:
      "Remove one uploaded file from one of the student's lectures, leaving the lecture itself. Cannot be undone.",
    inputSchema: { lectureId: uuid, fileId: uuid },
    request: (args) => ({
      method: "DELETE",
      path: `/api/lectures/${q(args.lectureId as string)}/files/${q(args.fileId as string)}`,
    }),
    extract: (_payload, args) => ({ deleted: args.fileId }),
  },
  {
    name: "delete_vocabulary_word",
    title: "Delete a saved word",
    access: "owner",
    description:
      "Remove one word from the student's vocabulary, losing its review history. Cannot be undone.",
    inputSchema: { vocabularyId: uuid },
    request: (args) => ({
      method: "DELETE",
      path: `/api/vocabulary/${q(args.vocabularyId as string)}`,
    }),
    extract: (_payload, args) => ({ deleted: args.vocabularyId }),
  },
]
