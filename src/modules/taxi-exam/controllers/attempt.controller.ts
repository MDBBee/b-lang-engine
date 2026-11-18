import type { Request, Response } from "express";
import type { AuthRequest } from "../../../core/auth/middleware.js";
import { startBankExamSchema, startTaxiExamAttemptSchema, taxiExamSectionIdSchema, updateTaxiExamAttemptSchema } from "../validators/index.js";
import { AttemptService } from "../services/attempt.service.js";
import { TaxiExamError } from "../errors.js";

export class AttemptController {
  private attemptService = new AttemptService();

  async listBankSections(_req: Request, res: Response) {
    res.json({ sections: await this.attemptService.getTaxiExamBankAvailability() });
  }

  async listBankSummary(_req: Request, res: Response) {
    res.json({ sections: await this.attemptService.getTaxiExamBankSections() });
  }

  /** GET /api/taxi-exam/sets - List the signed-in user's sets. */
  async listSets(req: AuthRequest, res: Response) {
    try {
      res.json({ sets: await this.attemptService.getTaxiExamSets(req.user!.id) });
    } catch (error) {
      if (error instanceof TaxiExamError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else {
        console.error("List taxi exam sets failed:", error);
        res.status(500).json({ error: "Could not load taxi exam tests.", code: "INTERNAL_ERROR" });
      }
    }
  }

  /** GET /api/taxi-exam/sets/:id - Load one set with its latest attempt. */
  async getSet(req: AuthRequest, res: Response) {
    try {
      const set = await this.attemptService.getTaxiExamSet(req.params.id as string, req.user!.id);
      res.json({ set });
    } catch (error) {
      if (error instanceof TaxiExamError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else {
        console.error("Get taxi exam set failed:", error);
        res.status(500).json({ error: "Could not load this test.", code: "INTERNAL_ERROR" });
      }
    }
  }

  /** POST /api/taxi-exam/sets/:id/questions/:questionId/accept - Accept one question into the bank. */
  async acceptQuestion(req: AuthRequest, res: Response) {
    try {
      const result = await this.attemptService.acceptTaxiExamQuestion(
        req.params.id as string,
        req.params.questionId as string,
        req.user!.id,
      );
      res.json({ questionId: result.questionId });
    } catch (error) {
      if (error instanceof TaxiExamError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else {
        console.error("Accept taxi exam question failed:", error);
        res.status(500).json({ error: "Could not accept this question.", code: "INTERNAL_ERROR" });
      }
    }
  }

  /** DELETE /api/taxi-exam/sets/:id - Discard an unaccepted draft. */
  async deleteSet(req: AuthRequest, res: Response) {
    try {
      await this.attemptService.deleteTaxiExamDraft(req.params.id as string, req.user!.id);
      res.json({ success: true });
    } catch (error) {
      if (error instanceof TaxiExamError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else {
        console.error("Delete taxi exam draft failed:", error);
        res.status(500).json({ error: "Could not discard this draft.", code: "INTERNAL_ERROR" });
      }
    }
  }

  /** Build an exam of the requested shape from the approved bank questions. */
  async startBankExam(req: AuthRequest, res: Response) {
    const input = startBankExamSchema.safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid exam settings.", code: "VALIDATION_ERROR" });
    }
    try {
      const result = await this.attemptService.createBankExam(req.user!.id, input.data);
      if (!result.ok) {
        return res.status(409).json({
          error: "The question bank does not hold enough approved questions for this exam.",
          code: "QUESTION_BANK_SHORT",
          shortfall: result.shortfall,
          requestedTotal: result.requestedTotal,
        });
      }
      res.status(201).json({ setId: result.set.id, attempt: result.attempt, questionCount: result.set.questionCount });
    } catch (error) {
      if (error instanceof TaxiExamError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else {
        console.error("Start taxi bank exam failed:", error);
        res.status(500).json({ error: "Could not start this exam.", code: "INTERNAL_ERROR" });
      }
    }
  }

  async startBankSection(req: AuthRequest, res: Response) {
    const sectionId = taxiExamSectionIdSchema.safeParse(req.params.sectionId);
    const input = startTaxiExamAttemptSchema.safeParse(req.body);
    if (!sectionId.success) return res.status(404).json({ error: "Taxi exam section not found.", code: "SECTION_NOT_FOUND" });
    if (!input.success) return res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid timer setting.", code: "VALIDATION_ERROR" });
    try {
      const result = await this.attemptService.createBankSectionAttempt(sectionId.data, req.user!.id, input.data.timeLimitMinutes);
      res.status(201).json({ setId: result.set.id, attempt: result.attempt });
    } catch (error) {
      if (error instanceof TaxiExamError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else {
        console.error("Start taxi bank section failed:", error);
        res.status(500).json({ error: "Could not start this taxi exam section.", code: "INTERNAL_ERROR" });
      }
    }
  }

  /**
   * POST /api/taxi-exam/sets/:id/start - Start attempt
   */
  async startAttempt(req: AuthRequest, res: Response) {
    try {
      const setId = req.params.id as string;
      const userId = req.user!.id;
      const validated = startTaxiExamAttemptSchema.parse(req.body);
      
      const attempt = await this.attemptService.startTaxiExamAttempt(
        setId,
        userId,
        validated.timeLimitMinutes,
      );
      
      res.json({ attempt });
    } catch (error) {
      if (error instanceof TaxiExamError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else {
        console.error("Start taxi exam attempt failed:", error);
        res.status(500).json({ error: "Could not start attempt.", code: "INTERNAL_ERROR" });
      }
    }
  }

  /**
   * PATCH /api/taxi-exam/attempts/:id - Update attempt (answer/pause/resume/finish)
   */
  async updateAttempt(req: AuthRequest, res: Response) {
    try {
      const attemptId = req.params.id as string;
      const userId = req.user!.id;
      const validated = updateTaxiExamAttemptSchema.parse(req.body);
      
      const updated = await this.attemptService.updateTaxiExamAttempt(
        attemptId,
        userId,
        validated as any,
      );
      
      res.json({ attempt: updated });
    } catch (error) {
      if (error instanceof TaxiExamError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else {
        console.error("Update taxi exam attempt failed:", error);
        res.status(500).json({ error: "Could not update attempt.", code: "INTERNAL_ERROR" });
      }
    }
  }
}
