import { Router } from "express";
import type { Response } from "express";
import { z } from "zod";
import { db } from "../../core/database/index.js";
import { taxiExamSets } from "../../core/database/schema.js";
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js";
import { finalizeLocalTaxiExamSet, generateTaxiExamSet, prepareLocalTaxiExamPlan } from "./service.js";
import { LLM_MODELS, LLM_PROVIDERS } from "../../core/llm/models.js";
import { TAXI_EXAM_SECTIONS, type TaxiExamQuestion } from "./questions.js";
import { getUserSettings } from "../settings/service.js";
import {
  generateTaxiExamSchema,
  startTaxiExamAttemptSchema,
  updateTaxiExamAttemptSchema,
} from "./validation.js";
import {
  acceptTaxiExamDraft,
  deleteTaxiExamDraft,
  getRecentTaxiQuestions,
  getTaxiExamSet,
  getTaxiExamSets,
  startTaxiExamAttempt,
  TaxiExamError,
  updateTaxiExamAttempt,
} from "./attempts.service.js";

const router = Router();
const setIdSchema = z.string().uuid();

router.get("/options", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const settings = await getUserSettings(req.user!.id);
  res.json({
    providers: LLM_PROVIDERS,
    models: LLM_MODELS,
    sections: TAXI_EXAM_SECTIONS,
    defaultProvider: settings.defaultProvider,
    defaultModel: settings.defaultModel,
  });
});

router.get("/sets", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    res.json({ sets: await getTaxiExamSets(req.user!.id) });
  } catch (error) {
    console.error("List taxi exam sets failed:", error);
    res.status(500).json({ error: "Could not load taxi exam tests.", code: "INTERNAL_ERROR" });
  }
});

const localPlanRequestSchema = z.object({
  model: z.string().min(1).max(200),
  questionCount: z.number().int().min(5).max(60).multipleOf(5).optional(),
  difficulty: z.enum(["normal", "hard"]).optional(),
  customPrompt: z.string().max(1200).optional(),
  sourceSetId: z.string().uuid().optional(),
}).refine(
  (input) => Boolean(input.sourceSetId || (input.questionCount !== undefined && input.difficulty !== undefined)),
  "Question count and difficulty are required for a new local test.",
);

async function resolveLocalGeneration(req: AuthRequest, body: z.infer<typeof localPlanRequestSchema>) {
  const sourceSet = body.sourceSetId
    ? await getTaxiExamSet(body.sourceSetId, req.user!.id)
    : null;
  const parsed = generateTaxiExamSchema.parse({
    questionCount: sourceSet?.questionCount ?? body.questionCount,
    difficulty: sourceSet?.difficulty ?? body.difficulty,
    provider: "ollama",
    model: body.model,
    customPrompt: body.customPrompt ?? sourceSet?.customPrompt ?? "",
  });
  const existingQuestions = await getRecentTaxiQuestions(req.user!.id, body.sourceSetId);
  return {
    input: parsed,
    sourceSetId: body.sourceSetId,
    blueprint: sourceSet?.questions as TaxiExamQuestion[] | undefined,
    existingQuestions,
  };
}

router.post("/local/plan", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = localPlanRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid local generation settings.", code: "VALIDATION_ERROR" });
  }
  try {
    const local = await resolveLocalGeneration(req, parsed.data);
    res.json({
      input: local.input,
      sourceSetId: local.sourceSetId,
      plan: prepareLocalTaxiExamPlan(local.input, local.existingQuestions, local.blueprint),
    });
  } catch (error) {
    if (error instanceof TaxiExamError) {
      res.status(error.status).json({ error: error.message, code: error.code });
    } else {
      res.status(400).json({ error: error instanceof Error ? error.message : "Could not prepare local generation.", code: "INVALID_INPUT" });
    }
  }
});

const localFinalizeSchema = z.object({
  input: generateTaxiExamSchema,
  sourceSetId: z.string().uuid().optional(),
  batches: z.array(z.object({
    sectionId: z.enum([
      "passenger-assistance-safety",
      "special-passenger-needs",
      "customer-service",
      "driver-rights-obligations",
      "transport-traffic-safety",
    ]),
    questions: z.unknown(),
  })).max(60),
});

router.post("/local/finalize", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = localFinalizeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid local generation result.", code: "VALIDATION_ERROR" });
  }
  if (parsed.data.input.provider !== "ollama") {
    return res.status(400).json({ error: "Local generation requires the Ollama provider.", code: "VALIDATION_ERROR" });
  }

  try {
    const sourceSet = parsed.data.sourceSetId
      ? await getTaxiExamSet(parsed.data.sourceSetId, req.user!.id)
      : null;
    if (sourceSet && (sourceSet.questionCount !== parsed.data.input.questionCount || sourceSet.difficulty !== parsed.data.input.difficulty)) {
      return res.status(400).json({ error: "Reword settings must match the source draft.", code: "VALIDATION_ERROR" });
    }
    const existingQuestions = await getRecentTaxiQuestions(req.user!.id, parsed.data.sourceSetId);
    const generated = await finalizeLocalTaxiExamSet(
      parsed.data.input,
      parsed.data.batches,
      existingQuestions,
      sourceSet?.questions as TaxiExamQuestion[] | undefined,
    );
    const draft = await saveDraft(req.user!.id, generated, parsed.data.sourceSetId);
    res.status(201).json({
      set: {
        id: draft.id,
        title: draft.title,
        difficulty: draft.difficulty,
        provider: draft.provider,
        model: draft.model,
        questionCount: draft.questionCount,
        status: draft.status,
        createdAt: draft.createdAt,
        acceptedAt: draft.acceptedAt,
        duplicateWarnings: draft.duplicateWarnings,
        semanticDuplicateCheck: draft.semanticDuplicateCheck,
        latestAttempt: null,
      },
    });
  } catch (error) {
    if (error instanceof TaxiExamError) {
      res.status(error.status).json({ error: error.message, code: error.code });
    } else {
      res.status(400).json({ error: error instanceof Error ? error.message : "Could not validate the local generation.", code: "INVALID_GENERATION" });
    }
  }
});

async function streamDraft(
  req: AuthRequest,
  res: Response,
  input: z.infer<typeof generateTaxiExamSchema>,
  sourceSetId?: string,
  blueprint?: TaxiExamQuestion[],
) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.write(": generation started\n\n");

  const sendEvent = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  try {
    const previousQuestions = await getRecentTaxiQuestions(req.user!.id, sourceSetId);
    const generated = await generateTaxiExamSet(input, (progress) => {
      sendEvent({ type: "progress", ...progress });
    }, previousQuestions, blueprint);

    const draft = await saveDraft(req.user!.id, generated, sourceSetId);

    sendEvent({ type: "complete", set: draft });
  } catch (error) {
    console.error("Taxi exam generation failed:", error);
    sendEvent({
      type: "error",
      error: error instanceof Error ? error.message : "Could not generate this draft.",
    });
  } finally {
    res.end();
  }
}

async function saveDraft(
  userId: string,
  generated: Awaited<ReturnType<typeof generateTaxiExamSet>> | Awaited<ReturnType<typeof finalizeLocalTaxiExamSet>>,
  sourceSetId?: string,
) {
  const [draft] = await db.insert(taxiExamSets).values({
    userId,
    title: generated.title,
    difficulty: generated.difficulty,
    provider: generated.provider,
    model: generated.model,
    questionCount: generated.questionCount,
    customPrompt: generated.customPrompt || null,
    status: "draft",
    sourceSetId: sourceSetId ?? null,
    questions: generated.questions,
    duplicateWarnings: generated.duplicateWarnings,
    semanticDuplicateCheck: generated.semanticDuplicateCheck,
  }).returning();
  return draft;
}

router.post("/generate", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = generateTaxiExamSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid settings.", code: "VALIDATION_ERROR" });
  }
  if (parsed.data.provider !== "openrouter") {
    return res.status(400).json({ error: "Use the local generation flow for Ollama.", code: "LOCAL_PROVIDER_REQUIRED" });
  }
  await streamDraft(req, res, parsed.data);
});

router.post("/sets/:id/reword", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = setIdSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Test set not found.", code: "NOT_FOUND" });

  const customPromptSchema = z.object({ customPrompt: z.string().max(1200).optional() });
  const body = customPromptSchema.safeParse(req.body ?? {});
  if (!body.success) return res.status(400).json({ error: "Invalid reword request.", code: "VALIDATION_ERROR" });

  try {
    const original = await getTaxiExamSet(id.data, req.user!.id);
    if (original.provider === "ollama") {
      return res.status(409).json({ error: "Use local Ollama generation to reword this draft.", code: "LOCAL_PROVIDER_REQUIRED" });
    }
    const parsed = generateTaxiExamSchema.parse({
      questionCount: original.questionCount,
      difficulty: original.difficulty,
      provider: original.provider,
      model: original.model,
      customPrompt: body.data.customPrompt ?? original.customPrompt ?? "",
    });
    await streamDraft(req, res, parsed, original.id, original.questions as TaxiExamQuestion[]);
  } catch (error) {
    if (error instanceof TaxiExamError) {
      res.status(error.status).json({ error: error.message, code: error.code });
    } else {
      console.error("Reword taxi exam set failed:", error);
      res.status(500).json({ error: "Could not reword this test set.", code: "INTERNAL_ERROR" });
    }
  }
});

router.get("/sets/:id", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = setIdSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Test set not found.", code: "NOT_FOUND" });
  try {
    res.json({ set: await getTaxiExamSet(id.data, req.user!.id) });
  } catch (error) {
    sendTaxiExamError(error, res);
  }
});

router.post("/sets/:id/accept", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = setIdSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Draft not found.", code: "NOT_FOUND" });
  try {
    res.json({ set: await acceptTaxiExamDraft(id.data, req.user!.id) });
  } catch (error) {
    sendTaxiExamError(error, res);
  }
});

router.delete("/sets/:id", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = setIdSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Draft not found.", code: "NOT_FOUND" });
  try {
    await deleteTaxiExamDraft(id.data, req.user!.id);
    res.json({ success: true });
  } catch (error) {
    sendTaxiExamError(error, res);
  }
});

router.post("/sets/:id/start", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = setIdSchema.safeParse(req.params.id);
  const input = startTaxiExamAttemptSchema.safeParse(req.body);
  if (!id.success) return res.status(404).json({ error: "Test set not found.", code: "NOT_FOUND" });
  if (!input.success) return res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid timer setting.", code: "VALIDATION_ERROR" });
  try {
    const attempt = await startTaxiExamAttempt(id.data, req.user!.id, input.data.timeLimitMinutes);
    res.status(201).json({ attempt });
  } catch (error) {
    sendTaxiExamError(error, res);
  }
});

router.patch("/attempts/:id", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = setIdSchema.safeParse(req.params.id);
  const input = updateTaxiExamAttemptSchema.safeParse(req.body);
  if (!id.success) return res.status(404).json({ error: "Test attempt not found.", code: "NOT_FOUND" });
  if (!input.success) return res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid test update.", code: "VALIDATION_ERROR" });
  try {
    const attempt = await updateTaxiExamAttempt(id.data, req.user!.id, input.data);
    res.json({ attempt });
  } catch (error) {
    sendTaxiExamError(error, res);
  }
});

function sendTaxiExamError(error: unknown, res: Response) {
  if (error instanceof TaxiExamError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  console.error("Taxi exam request failed:", error);
  res.status(500).json({ error: "Could not complete this taxi exam request.", code: "INTERNAL_ERROR" });
}

export default router;
