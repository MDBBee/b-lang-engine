import { z } from "zod"
import {
  generatedTaxiExamQuestionSchema,
  taxiExamSectionIdSchema,
} from "../../modules/taxi-exam/validators/index.js"
import { ADMIN_READ_ONLY, ADMIN_TOOLS } from "./admin-tools.js"
import { STUDENT_READ_ONLY, STUDENT_TOOLS } from "./student-tools.js"
import { field, q, query } from "./helpers.js"

export type ToolAccess = "auth" | "owner" | "admin"

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

export type ToolRequest = { method: HttpMethod; path: string; body?: unknown }

export type ToolDefinition = {
  name: string
  title: string
  description: string
  access: ToolAccess
  inputSchema?: z.ZodRawShape
  request: (args: Record<string, unknown>) => ToolRequest
  extract?: (payload: unknown, args: Record<string, unknown>) => unknown
}

const READ_ONLY = new Set<string>([
  "list_sections",
  "list_questions",
  "list_questions_needing_review",
  "get_question",
  "get_section_sources",
  "find_duplicate_questions",
  ...STUDENT_READ_ONLY,
  ...ADMIN_READ_ONLY,
])

export function isReadOnlyTool(name: string): boolean {
  return READ_ONLY.has(name)
}

const DESTRUCTIVE = new Set<string>([
  "delete_question",
  "delete_my_lecture",
  "delete_my_lecture_file",
  "delete_vocabulary_word",
])

export function isDestructiveTool(name: string): boolean {
  return DESTRUCTIVE.has(name)
}

export function toolAllowed(access: ToolAccess, role: string): boolean {
  return access === "admin" ? role === "admin" : true
}

export function allTools(): ToolDefinition[] {
  return [...TAXI_BANK_TOOLS, ...STUDENT_TOOLS, ...ADMIN_TOOLS]
}

export function findTool(name: string): ToolDefinition | undefined {
  return allTools().find((tool) => tool.name === name)
}

export function toolsForRole(role: string, options: { includeWrites: boolean }): ToolDefinition[] {
  return allTools().filter(
    (tool) =>
      toolAllowed(tool.access, role) && (options.includeWrites || isReadOnlyTool(tool.name)),
  )
}

const difficultySchema = z.enum(["normal", "hard"])
const optionSchema = z.object({
  id: z.enum(["A", "B", "C", "D"]),
  finnish: z.string().min(1).max(700),
  rationale: z.string().min(1).max(1000),
})

function summariseBankQuestion(row: unknown): unknown {
  if (!row || typeof row !== "object") return row
  const entry = row as Record<string, unknown>
  const question = (entry.question ?? {}) as Record<string, unknown>
  return {
    questionId: entry.questionId,
    difficulty: entry.difficulty,
    acceptedAt: entry.acceptedAt,
    reviewedAt: entry.reviewedAt,
    needsReview: question.needsReview === true,
    finnish: question.finnish,
  }
}

export const TAXI_BANK_TOOLS: ToolDefinition[] = [
  {
    name: "list_sections",
    title: "List exam sections",
    access: "auth",
    description:
      "The five taxi-exam sections with how many approved questions each holds, split by difficulty.",
    request: () => ({ method: "GET", path: "/api/taxi-exam/bank/sections" }),
    extract: (payload) => field(payload, "sections"),
  },
  {
    name: "list_questions",
    title: "List bank questions",
    access: "admin",
    description: [
      "List one section's questions: id, difficulty, acceptedAt, reviewedAt, needsReview",
      "and the Finnish stem. Answers, rationales, sources and the learning objective are",
      "left out so a whole section fits — read one question in full with get_question.",
      "reviewedAt null means nobody has cleared it yet; needsReview true means the",
      "generator or the repeat guard flagged it. All question content is Finnish.",
    ].join(" "),
    inputSchema: {
      sectionId: taxiExamSectionIdSchema,
      difficulty: difficultySchema.optional(),
      limit: z.number().int().min(1).max(50).optional().describe("Default 20."),
      offset: z.number().int().min(0).optional().describe("Skip this many, for the next page."),
    },
    request: (args) => ({
      method: "GET",
      path: `/api/taxi-exam/bank/questions${query({
        sectionId: args.sectionId as string,
        difficulty: args.difficulty as string | undefined,
        limit: String(typeof args.limit === "number" ? args.limit : 20),
        offset: typeof args.offset === "number" ? String(args.offset) : undefined,
      })}`,
    }),
    extract: (payload) => {
      const questions = field(payload, "questions")
      return Array.isArray(questions) ? questions.map(summariseBankQuestion) : questions
    },
  },
  {
    name: "get_question",
    title: "Get one bank question",
    access: "admin",
    description: [
      "Read a single bank question in full. Pass either its UUID (`questionId`) or a section",
      "id plus a 1-based `position` (newest first, the same order list_questions uses).",
      "Use this instead of list_questions when only one question is needed — the list is large.",
    ].join(" "),
    inputSchema: {
      questionId: z.string().min(1).optional(),
      sectionId: taxiExamSectionIdSchema.optional(),
      position: z.number().int().min(1).optional(),
    },
    request: (args) => {
      if (typeof args.questionId === "string" && args.questionId.length > 0) {
        return { method: "GET", path: `/api/taxi-exam/bank/questions/${q(args.questionId)}` }
      }
      if (typeof args.sectionId === "string" && typeof args.position === "number") {
        return {
          method: "GET",
          path: `/api/taxi-exam/bank/sections/${q(args.sectionId)}/questions/at/${args.position}`,
        }
      }
      throw new Error("Provide either questionId, or sectionId and position.")
    },
    extract: (payload) => field(payload, "question"),
  },
  {
    name: "get_section_sources",
    title: "Get corpus passages",
    access: "admin",
    description: [
      "Finnish legal corpus passages for one section, to ground a new question.",
      "Every quote in create_question's sourceReferences must be copied verbatim from the",
      "`text` returned here — the evidence check rejects a quote no source carries.",
    ].join(" "),
    inputSchema: {
      sectionId: taxiExamSectionIdSchema,
      focus: z
        .string()
        .max(200)
        .optional()
        .describe("Narrows the keyword search, e.g. a topic or term."),
    },
    request: (args) => ({
      method: "GET",
      path: `/api/taxi-exam/bank/sources${query({
        sectionId: args.sectionId as string,
        focus: args.focus as string | undefined,
      })}`,
    }),
    extract: (payload) => field(payload, "passages"),
  },
  {
    name: "list_questions_needing_review",
    title: "List questions needing review",
    access: "admin",
    description: [
      "The review queue: questions nobody has cleared yet (reviewedAt null) or that a",
      "generator flagged (needsReview true), newest first, with per-section totals.",
      "Use this to answer how many are pending or which they are — do not list whole",
      "sections to work that out. Clear them with mark_questions_reviewed.",
    ].join(" "),
    inputSchema: {
      sectionId: taxiExamSectionIdSchema.optional().describe("Omit for the whole bank."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("How many questions to return. Default 25."),
    },
    request: (args) => ({
      method: "GET",
      path: `/api/taxi-exam/bank/questions/pending-review${query({
        sectionId: args.sectionId as string | undefined,
        limit: typeof args.limit === "number" ? String(args.limit) : undefined,
      })}`,
    }),
    extract: (payload) => {
      if (!payload || typeof payload !== "object") return payload
      const body = payload as Record<string, unknown>
      return {
        ...body,
        questions: Array.isArray(body.questions)
          ? body.questions.map(summariseBankQuestion)
          : body.questions,
      }
    },
  },
  {
    name: "mark_questions_reviewed",
    title: "Mark several questions reviewed",
    access: "admin",
    description: [
      "Clear the new / needs-review tags on up to 50 questions in one call, the same as",
      "pressing Reviewed on each in the admin UI. Use this to clear a generated batch;",
      "get the ids from list_questions_needing_review. Reports each id's outcome, so one",
      "stale id does not undo the rest.",
    ].join(" "),
    inputSchema: { questionIds: z.array(z.string().min(1)).min(1).max(50) },
    request: (args) => ({
      method: "POST",
      path: "/api/taxi-exam/bank/questions/reviewed",
      body: args,
    }),
  },
  {
    name: "create_question",
    title: "Create a bank question",
    access: "admin",
    description: [
      "Save one agent-written question to the bank. All content must be Finnish.",
      "Each sourceReferences quote must come verbatim from get_section_sources text;",
      "the corpus evidence check runs before the save and rejects anything it cannot find.",
      "sourceReferences entries need type, sourceType, versionDate and effectiveFrom (nullable, not optional).",
    ].join(" "),
    inputSchema: {
      sectionId: taxiExamSectionIdSchema,
      difficulty: difficultySchema,
      question: generatedTaxiExamQuestionSchema,
    },
    request: (args) => ({ method: "POST", path: "/api/taxi-exam/bank/questions", body: args }),
  },
  {
    name: "generate_questions",
    title: "Generate questions into the bank",
    access: "admin",
    description:
      "Have the engine generate grounded questions with an LLM and save them straight to the bank. Spends OpenRouter credits.",
    inputSchema: {
      sectionId: taxiExamSectionIdSchema,
      difficulty: difficultySchema,
      count: z.number().int().min(1).max(10),
      model: z.string().min(1).max(200).optional(),
    },
    request: (args) => ({
      method: "POST",
      path: "/api/taxi-exam/bank/questions/generate",
      body: args,
    }),
  },
  {
    name: "update_question",
    title: "Correct a bank question",
    access: "admin",
    description: [
      "Fix the wording of a question already in the bank. Finnish only.",
      "The section, the question id and the cited sources cannot be changed: an edit corrects",
      "wording, it does not re-ground the question. Changing the stem drops its English help;",
      "changing an option's text drops that option's help.",
    ].join(" "),
    inputSchema: {
      questionId: z.string().min(1),
      difficulty: difficultySchema.optional(),
      learningObjective: z.string().min(1).max(300).optional(),
      finnish: z.string().min(1).max(1200).optional(),
      options: z.array(optionSchema).length(4).optional(),
      correctOption: z.enum(["A", "B", "C", "D"]).optional(),
      needsReview: z.boolean().optional(),
    },
    request: ({ questionId, ...edit }) => ({
      method: "PATCH",
      path: `/api/taxi-exam/bank/questions/${q(questionId as string)}`,
      body: edit,
    }),
    extract: (payload) => field(payload, "question"),
  },
  {
    name: "find_duplicate_questions",
    title: "Audit duplicate questions",
    access: "admin",
    description: [
      "Audit the shared bank for duplicates: exact stem-key groups across the whole bank,",
      "and near-duplicate pairs within a section. Read-only; resolve hits with update_question",
      "or delete_question. Pass sectionId to narrow the audit to one section.",
    ].join(" "),
    inputSchema: { sectionId: taxiExamSectionIdSchema.optional() },
    request: (args) => ({
      method: "GET",
      path: `/api/taxi-exam/bank/duplicates${query({ sectionId: args.sectionId as string | undefined })}`,
    }),
    extract: (payload) => field(payload, "duplicates"),
  },
  {
    name: "generate_question_help",
    title: "Generate English help",
    access: "admin",
    description: [
      "Generate the English translation of one bank question: a literal and a logical rendering",
      "of the stem and of each of the four answers, and nothing else.",
      "The question must be verified first (reviewed and not flagged for review); the help is",
      "generated once, cached on the question, and deleted automatically when it is edited.",
    ].join(" "),
    inputSchema: { questionId: z.string().min(1) },
    request: (args) => ({
      method: "POST",
      path: `/api/taxi-exam/bank/questions/${q(args.questionId as string)}/help`,
    }),
    extract: (payload) => field(payload, "help"),
  },
  {
    name: "mark_question_reviewed",
    title: "Mark a question reviewed",
    access: "admin",
    description:
      "Clear the new / needs-review tags on one question, the same as the Reviewed button in the admin UI.",
    inputSchema: { questionId: z.string().min(1) },
    request: (args) => ({
      method: "POST",
      path: `/api/taxi-exam/bank/questions/${q(args.questionId as string)}/reviewed`,
    }),
    extract: (payload) => field(payload, "question"),
  },
  {
    name: "delete_question",
    title: "Delete a bank question",
    access: "admin",
    description: "Remove one question from the shared bank. Exams already built keep their copy.",
    inputSchema: { questionId: z.string().min(1) },
    request: (args) => ({
      method: "DELETE",
      path: `/api/taxi-exam/bank/questions/${q(args.questionId as string)}`,
    }),
    extract: (_payload, args) => ({ deleted: args.questionId }),
  },
]
