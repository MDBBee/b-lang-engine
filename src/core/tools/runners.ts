/**
 * The in-app door's tool execution: the same catalogue as the MCP (`registry.ts`),
 * but run as a direct service call inside the logged-in request instead of an HTTP
 * round trip with a bearer token.
 *
 * This module imports the database, so the MCP server must never import it. That is
 * exactly why it is separate from `registry.ts`, which stays DB-free (see the note
 * at the top of that file).
 */
import { z } from "zod"
import { TaxiExamBankService } from "../../modules/taxi-exam/services/bank.service.js"
import { TaxiExamError } from "../../modules/taxi-exam/errors.js"
import type { TaxiExamDifficulty, TaxiExamSectionId } from "../../modules/taxi-exam/questions.js"
import type {
  GenerateBankQuestionsInput,
  UpdateBankQuestionInput,
} from "../../modules/taxi-exam/validators/index.js"
import { findTool, toolAllowed } from "./registry.js"

export class ToolError extends Error {
  constructor(
    message: string,
    public code: string,
    public status = 400,
  ) {
    super(message)
    this.name = "ToolError"
  }
}

export type ToolContext = { userId: string; role: string }

const bank = new TaxiExamBankService()

type Runner = (ctx: ToolContext, args: Record<string, unknown>) => Promise<unknown> | unknown

const RUNNERS: Record<string, Runner> = {
  list_sections: () => bank.listSections(),
  list_questions: (_ctx, args) =>
    bank.listSectionQuestions(
      args.sectionId as TaxiExamSectionId,
      args.difficulty as TaxiExamDifficulty | undefined,
    ),
  get_question: (_ctx, args) => {
    if (typeof args.questionId === "string" && args.questionId.length > 0) {
      return bank.getQuestionById(args.questionId)
    }
    if (typeof args.sectionId === "string" && typeof args.position === "number") {
      return bank.getQuestionByPosition(args.sectionId as TaxiExamSectionId, args.position)
    }
    throw new TaxiExamError(
      "Provide either questionId, or sectionId and position.",
      400,
      "VALIDATION_ERROR",
    )
  },
  get_section_sources: (_ctx, args) =>
    bank.sectionSources(
      args.sectionId as TaxiExamSectionId,
      (args.focus as string | undefined) ?? "",
    ),
  find_duplicate_questions: (_ctx, args) =>
    bank.findDuplicates(args.sectionId as TaxiExamSectionId | undefined),
  create_question: (ctx, args) =>
    bank.createQuestion(
      ctx.userId,
      args.sectionId as TaxiExamSectionId,
      args.difficulty as TaxiExamDifficulty,
      args.question,
    ),
  generate_questions: (ctx, args) =>
    bank.generateQuestions(ctx.userId, args as unknown as GenerateBankQuestionsInput),
  update_question: (_ctx, args) => {
    const { questionId, ...edit } = args
    return bank.updateQuestion(questionId as string, edit as UpdateBankQuestionInput)
  },
  generate_question_help: (_ctx, args) => bank.questionHelp(args.questionId as string),
  mark_question_reviewed: (_ctx, args) => bank.markReviewed(args.questionId as string),
  delete_question: async (_ctx, args) => {
    await bank.deleteQuestion(args.questionId as string)
    return { deleted: args.questionId }
  },
}

/**
 * Validate and run one tool as this user.
 *
 * The access check lives here because this is the trust boundary: it applies the same
 * whether the call was proposed by the model or confirmed by the user, so a confirmed
 * write can never reach a service the caller is not allowed to touch.
 */
export async function executeTool(
  name: string,
  rawArgs: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  const tool = findTool(name)
  if (!tool) throw new ToolError(`Unknown tool: ${name}`, "UNKNOWN_TOOL", 404)
  if (!toolAllowed(tool.access, ctx.role)) {
    throw new ToolError(`${name} is available to admins only.`, "FORBIDDEN", 403)
  }

  const runner = RUNNERS[name]
  if (!runner) throw new ToolError(`${name} has no in-app runner.`, "TOOL_NOT_RUNNABLE", 501)

  const args = tool.inputSchema ? z.object(tool.inputSchema).parse(rawArgs) : {}
  return runner(ctx, args as Record<string, unknown>)
}
