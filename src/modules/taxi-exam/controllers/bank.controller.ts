import type { Response } from "express";
import type { AuthRequest } from "../../../core/auth/middleware.js";
import {
  bankMarkManyReviewedSchema,
  bankPendingReviewQuerySchema,
  bankQuestionListQuerySchema,
  bankSourcesQuerySchema,
  createBankQuestionSchema,
  generateBankQuestionsSchema,
  taxiExamSectionIdSchema,
  updateBankQuestionSchema,
} from "../validators/index.js";
import { TaxiExamBankService } from "../services/bank.service.js";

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

    const questions = await this.bankService.listSectionQuestions(
      parsed.data.sectionId,
      parsed.data.difficulty,
      { limit: parsed.data.limit, offset: parsed.data.offset },
    );
    res.json({ questions });
  }

  /** GET /api/taxi-exam/bank/sources - Corpus passages to ground a new question. */
  async listSources(req: AuthRequest, res: Response) {
    const parsed = bankSourcesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? "Invalid sources query.",
        code: "VALIDATION_ERROR",
      });
    }

    res.json({ passages: await this.bankService.sectionSources(parsed.data.sectionId, parsed.data.focus) });
  }

  /** POST /api/taxi-exam/bank/questions - Save one agent-written question. */
  async createQuestion(req: AuthRequest, res: Response) {
    const parsed = createBankQuestionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? "Invalid question.",
        code: "VALIDATION_ERROR",
      });
    }

    const result = await this.bankService.createQuestion(
      req.user!.id,
      parsed.data.sectionId,
      parsed.data.difficulty,
      parsed.data.question,
    );
    res.status(201).json(result);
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

    const result = await this.bankService.generateQuestions(req.user!.id, parsed.data);
    res.status(201).json(result);
  }

  /** GET /api/taxi-exam/bank/questions/:id - One question by UUID. */
  async getQuestion(req: AuthRequest, res: Response) {
    const question = await this.bankService.getQuestionById(req.params.id as string);
    res.json({ question });
  }

  /** GET /api/taxi-exam/bank/sections/:sectionId/questions/at/:position - By 1-based position. */
  async getQuestionAt(req: AuthRequest, res: Response) {
    const sectionParsed = taxiExamSectionIdSchema.safeParse(req.params.sectionId);
    if (!sectionParsed.success) {
      return res.status(400).json({ error: "Invalid section id.", code: "VALIDATION_ERROR" });
    }
    const position = Number(req.params.position);
    const question = await this.bankService.getQuestionByPosition(sectionParsed.data, position);
    res.json({ question });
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

    const question = await this.bankService.updateQuestion(req.params.id as string, parsed.data);
    res.json({ question });
  }

  /** POST /api/taxi-exam/bank/questions/:id/help - English help, generated on demand. */
  async questionHelp(req: AuthRequest, res: Response) {
    const help = await this.bankService.questionHelp(req.params.id as string, req.user!.id);
    res.json({ help });
  }

  /** GET /api/taxi-exam/bank/duplicates - Audit exact and near-duplicate questions. */
  async findDuplicates(req: AuthRequest, res: Response) {
    const parsed = taxiExamSectionIdSchema.optional().safeParse(req.query.sectionId);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid section id.", code: "VALIDATION_ERROR" });
    }

    res.json({ duplicates: await this.bankService.findDuplicates(parsed.data) });
  }

  /** GET /api/taxi-exam/bank/questions/pending-review - The review queue. */
  async listPendingReview(req: AuthRequest, res: Response) {
    const parsed = bankPendingReviewQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? "Invalid review queue query.",
        code: "VALIDATION_ERROR",
      });
    }

    res.json(await this.bankService.listPendingReview(parsed.data.sectionId, parsed.data.limit));
  }

  /** POST /api/taxi-exam/bank/questions/reviewed - Clear the tags on several questions. */
  async markManyReviewed(req: AuthRequest, res: Response) {
    const parsed = bankMarkManyReviewedSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? "Invalid question id list.",
        code: "VALIDATION_ERROR",
      });
    }

    res.json(await this.bankService.markManyReviewed(parsed.data.questionIds));
  }

  /** POST /api/taxi-exam/bank/questions/:id/reviewed - Clear the needs-review tag. */
  async markReviewed(req: AuthRequest, res: Response) {
    const question = await this.bankService.markReviewed(req.params.id as string);
    res.json({ question });
  }

  /** DELETE /api/taxi-exam/bank/questions/:id - Remove one question. */
  async deleteQuestion(req: AuthRequest, res: Response) {
    await this.bankService.deleteQuestion(req.params.id as string);
    res.status(204).send();
  }
}
