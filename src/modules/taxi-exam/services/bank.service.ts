import { and, asc, desc, eq, ne } from "drizzle-orm";
import { db } from "../../../core/database/index.js";
import { taxiExamQuestionBank } from "../../../core/database/schema.js";
import { TaxiExamError, TaxiExamSourceEvidenceError } from "../errors.js";
import type { TaxiExamDifficulty, TaxiExamQuestion, TaxiExamSectionId } from "../questions.js";
import {
  generateTaxiExamSchema,
  taxiExamSavedQuestionSchema,
  type GenerateBankQuestionsInput,
  type UpdateBankQuestionInput,
} from "../validators/index.js";
import { normalizeStem } from "./question-shaper.service.js";
import { AttemptService } from "./attempt.service.js";
import { BatchGeneratorService } from "./batch-generator.service.js";
import { LocalGenerationService } from "./local-generation.service.js";

export type BankQuestion = {
  questionId: string;
  difficulty: TaxiExamDifficulty;
  acceptedAt: string;
  question: TaxiExamQuestion;
};

/**
 * Read and write the shared taxi-exam question bank.
 *
 * The bank is shared between admins, so a question is addressed by its
 * questionId alone and not scoped to whoever generated it. Both the admin HTTP
 * routes and the MCP tools go through this one service.
 */
export class TaxiExamBankService {
  private attempts = new AttemptService();
  private batchGenerator = new BatchGeneratorService();
  private localGeneration = new LocalGenerationService();

  /** Sections with their approved counts, split by difficulty. */
  listSections() {
    return this.attempts.getTaxiExamBankAvailability();
  }

  async listSectionQuestions(
    sectionId: TaxiExamSectionId,
    difficulty?: TaxiExamDifficulty,
  ): Promise<BankQuestion[]> {
    const rows = await db.select({
      questionId: taxiExamQuestionBank.questionId,
      difficulty: taxiExamQuestionBank.difficulty,
      acceptedAt: taxiExamQuestionBank.acceptedAt,
      question: taxiExamQuestionBank.question,
    }).from(taxiExamQuestionBank)
      .where(and(
        eq(taxiExamQuestionBank.sectionId, sectionId),
        eq(taxiExamQuestionBank.status, "published"),
        ...(difficulty ? [eq(taxiExamQuestionBank.difficulty, difficulty)] : []),
      ))
      // A batch save stamps every question with one acceptedAt, so the id breaks
      // the tie and keeps the review order stable across reloads.
      .orderBy(desc(taxiExamQuestionBank.acceptedAt), asc(taxiExamQuestionBank.questionId));

    return rows.map((row) => toBankQuestion(row));
  }

  /** Apply wording corrections to a question already in the bank. */
  async updateQuestion(questionId: string, input: UpdateBankQuestionInput): Promise<BankQuestion> {
    const [row] = await db.select().from(taxiExamQuestionBank)
      .where(and(
        eq(taxiExamQuestionBank.questionId, questionId),
        eq(taxiExamQuestionBank.status, "published"),
      ))
      .limit(1);
    if (!row) throw new TaxiExamError("Question not found.", 404, "QUESTION_NOT_FOUND");

    const stored = row.question as TaxiExamQuestion;
    const difficulty = input.difficulty ?? (row.difficulty as TaxiExamDifficulty);
    const merged = mergeQuestionEdit(stored, input);

    // The saved-question schema carries the cross-field rules an edit can break,
    // such as two options ending up with the same text.
    const parsed = taxiExamSavedQuestionSchema.safeParse(merged);
    if (!parsed.success) {
      throw new TaxiExamError(
        parsed.error.issues[0]?.message ?? "The edited question is not valid.",
        400,
        "VALIDATION_ERROR",
      );
    }

    if (merged.finnish !== stored.finnish || difficulty !== row.difficulty) {
      await assertNoDuplicateStem(row.sectionId, difficulty, questionId, merged.finnish);
    }

    const [updated] = await db.update(taxiExamQuestionBank)
      .set({ question: parsed.data, difficulty })
      .where(eq(taxiExamQuestionBank.questionId, questionId))
      .returning({
        questionId: taxiExamQuestionBank.questionId,
        difficulty: taxiExamQuestionBank.difficulty,
        acceptedAt: taxiExamQuestionBank.acceptedAt,
        question: taxiExamQuestionBank.question,
      });

    return toBankQuestion(updated);
  }

  async deleteQuestion(questionId: string) {
    const result = await db.delete(taxiExamQuestionBank)
      .where(eq(taxiExamQuestionBank.questionId, questionId));
    if (result.rowCount === 0) {
      throw new TaxiExamError("Question not found.", 404, "QUESTION_NOT_FOUND");
    }
  }

  /**
   * Save a question written by an agent. The corpus evidence check runs first,
   * so a cited quote that no source carries is rejected rather than stored.
   */
  async createQuestion(
    userId: string,
    sectionId: TaxiExamSectionId,
    difficulty: TaxiExamDifficulty,
    rawQuestion: unknown,
  ) {
    let question: TaxiExamQuestion;
    try {
      question = await this.localGeneration.validateQuestion(sectionId, "", rawQuestion);
    } catch (error) {
      if (error instanceof TaxiExamSourceEvidenceError) {
        throw new TaxiExamError(error.message, 400, "SOURCE_EVIDENCE_INVALID");
      }
      if (error instanceof TaxiExamError) throw error;
      throw new TaxiExamError(
        error instanceof Error ? error.message : "The question is not valid.",
        400,
        "INVALID_QUESTION",
      );
    }

    const saved = await this.attempts.saveGeneratedQuestionsToBank(userId, difficulty, [question]);
    return { question, ...saved };
  }

  /**
   * Generate questions straight into the bank, one LLM call each.
   *
   * Unlike the SSE path this returns once, so a failed question is reported
   * instead of ending the run.
   */
  async generateQuestions(userId: string, input: GenerateBankQuestionsInput) {
    const settings = generateTaxiExamSchema.parse({
      questionCount: input.count,
      sectionId: input.sectionId,
      difficulty: input.difficulty,
      provider: "openrouter",
      model: input.model,
      customPrompt: "",
    });

    const existing = await this.listSectionQuestions(input.sectionId);
    const avoid = existing.map((item) => item.question.finnish);
    const questions: TaxiExamQuestion[] = [];
    const failures: { message: string }[] = [];

    for (let index = 0; index < input.count; index += 1) {
      try {
        const question = await this.batchGenerator.generateQuestion(settings, input.sectionId, avoid, []);
        questions.push(question);
        avoid.push(question.finnish);
      } catch (error) {
        failures.push({ message: error instanceof Error ? error.message : "Generation failed." });
      }
    }

    if (!questions.length) {
      return { savedCount: 0, requestedCount: input.count, skippedCount: 0, skipped: [], failures };
    }

    const saved = await this.attempts.saveGeneratedQuestionsToBank(userId, input.difficulty, questions);
    return { ...saved, failures };
  }
}

function toBankQuestion(row: {
  questionId: string;
  difficulty: string;
  acceptedAt: Date;
  question: unknown;
}): BankQuestion {
  return {
    questionId: row.questionId,
    difficulty: row.difficulty as TaxiExamDifficulty,
    acceptedAt: row.acceptedAt.toISOString(),
    question: row.question as TaxiExamQuestion,
  };
}

/**
 * Merge an edit into the stored question.
 *
 * Changed Finnish drops the English help generated from the old wording, so it
 * is rebuilt on demand instead of being served stale.
 */
export function mergeQuestionEdit(stored: TaxiExamQuestion, input: UpdateBankQuestionInput): TaxiExamQuestion {
  const merged: TaxiExamQuestion = { ...stored };
  if (input.learningObjective !== undefined) merged.learningObjective = input.learningObjective;
  if (input.correctOption !== undefined) merged.correctOption = input.correctOption;
  if (input.needsReview !== undefined) merged.needsReview = input.needsReview;

  if (input.finnish !== undefined && input.finnish !== stored.finnish) {
    merged.finnish = input.finnish;
    delete merged.english;
    delete merged.questionBreakdown;
  }

  if (input.options) {
    const editsById = new Map(input.options.map((option) => [option.id, option]));
    merged.options = stored.options.map((option) => {
      const edit = editsById.get(option.id);
      if (!edit) return option;
      const next = { ...option, finnish: edit.finnish, rationale: edit.rationale };
      if (edit.finnish !== option.finnish) {
        delete next.english;
        delete next.breakdown;
      }
      return next;
    });
  }

  return merged;
}

/** Guard the one-question-per-stem rule the save path also enforces. */
async function assertNoDuplicateStem(
  sectionId: string,
  difficulty: TaxiExamDifficulty,
  questionId: string,
  finnish: string,
) {
  const rows = await db.select({ question: taxiExamQuestionBank.question })
    .from(taxiExamQuestionBank)
    .where(and(
      eq(taxiExamQuestionBank.sectionId, sectionId),
      eq(taxiExamQuestionBank.difficulty, difficulty),
      eq(taxiExamQuestionBank.status, "published"),
      ne(taxiExamQuestionBank.questionId, questionId),
    ));

  const stem = normalizeStem(finnish);
  if (rows.some((row) => normalizeStem((row.question as TaxiExamQuestion).finnish) === stem)) {
    throw new TaxiExamError(
      "Another question in this section already asks this.",
      409,
      "DUPLICATE_QUESTION",
    );
  }
}
