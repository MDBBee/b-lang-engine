import type { Response } from "express";
import type { AuthRequest } from "../../../core/auth/middleware.js";
import {
  bankQuestionListQuerySchema,
  generateBankQuestionsSchema,
  updateBankQuestionSchema,
} from "../validators/index.js";
import { TaxiExamBankService } from "../services/bank.service.js";
import { TaxiExamError } from "../errors.js";

/** Admin management of the shared question bank. */
export class BankController {
  private bankService = new TaxiExamBankService();

  /** GET /api/taxi-exam/bank/questions - One section, newest first. */
  async listQuestions(req: AuthRequest, res: Response) {
    const parsed = bankQuestionListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? "Invalid question bank query.",
        code: "VALIDATION_ERROR",
      });
    }

    try {
      const questions = await this.bankService.listSectionQuestions(
        parsed.data.sectionId,
        parsed.data.difficulty,
      );
      res.json({ questions });
    } catch (error) {
      respondWithError(res, error, "List bank questions failed:", "Could not load bank questions.");
    }
  }

  /** POST /api/taxi-exam/bank/questions/generate - Generate straight into the bank. */
  async generateQuestions(req: AuthRequest, res: Response) {
    const parsed = generateBankQuestionsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? "Invalid generation settings.",
        code: "VALIDATION_ERROR",
      });
    }

    try {
      const result = await this.bankService.generateQuestions(req.user!.id, parsed.data);
      res.status(201).json(result);
    } catch (error) {
      respondWithError(res, error, "Generate bank questions failed:", "Could not generate questions.");
    }
  }

  /** PATCH /api/taxi-exam/bank/questions/:id - Correct one question. */
  async updateQuestion(req: AuthRequest, res: Response) {
    const parsed = updateBankQuestionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? "Invalid question edit.",
        code: "VALIDATION_ERROR",
      });
    }

    try {
      const question = await this.bankService.updateQuestion(req.params.id as string, parsed.data);
      res.json({ question });
    } catch (error) {
      respondWithError(res, error, "Update bank question failed:", "Could not update this question.");
    }
  }

  /** DELETE /api/taxi-exam/bank/questions/:id - Remove one question. */
  async deleteQuestion(req: AuthRequest, res: Response) {
    try {
      await this.bankService.deleteQuestion(req.params.id as string);
      res.status(204).send();
    } catch (error) {
      respondWithError(res, error, "Delete bank question failed:", "Could not delete this question.");
    }
  }
}

function respondWithError(res: Response, error: unknown, logPrefix: string, fallback: string) {
  if (error instanceof TaxiExamError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  console.error(logPrefix, error);
  res.status(500).json({ error: fallback, code: "INTERNAL_ERROR" });
}
