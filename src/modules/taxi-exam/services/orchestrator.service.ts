import type { Response } from "express";
import { allocateSectionCounts, countPlannedQuestions } from "./allocation.service.js";
import { BatchGeneratorService, correctionForGenerationError } from "./batch-generator.service.js";
import { normalizeStem } from "./question-shaper.service.js";
import { markUnfinishedAsSkipped, progressCounts, type TaxiExamProgressStage, type TaxiExamTaskStatus } from "./progress.service.js";
import { DuplicateDetectorService, type ExistingTaxiExamQuestion } from "./duplicate-detector.service.js";
import type { GenerateTaxiExamInput } from "../validators/index.js";
import type { TaxiExamDifficulty, TaxiExamDuplicateWarning, TaxiExamQuestion, TaxiExamSectionId } from "../questions.js";
import { TAXI_EXAM_SECTIONS } from "../questions.js";
import { db } from "../../../core/database/index.js";
import { taxiExamQuestionBank, taxiExamSets } from "../../../core/database/schema.js";
import { and, desc, eq, inArray } from "drizzle-orm";
import { TaxiExamGenerationError } from "../errors.js";
import { LLMError } from "../../../core/llm/client.js";
import { logDevelopmentEvent, logLine } from "../../../core/logging.js";
import { env } from "../../../core/config.js";

export class GenerationOrchestratorService {
  private batchGenerator = new BatchGeneratorService();
  private duplicateDetector = new DuplicateDetectorService();

  /**
   * Create the draft set a generation run writes into. The draft keeps a long run
   * recoverable when the browser disconnects, and holds the questions for review.
   */
  private async createDraftSet(userId: string, input: GenerateTaxiExamInput, totalQuestions: number, sourceSetId?: string) {
    const scope = input.sectionId === "all"
      ? "all sections"
      : TAXI_EXAM_SECTIONS.find((section) => section.id === input.sectionId)?.title ?? input.sectionId;
    const [draft] = await db.insert(taxiExamSets).values({
      userId,
      title: `Taxi draft · ${scope} · ${totalQuestions} questions`,
      difficulty: input.difficulty,
      provider: input.provider,
      model: input.model,
      questionCount: 0,
      customPrompt: input.customPrompt,
      status: "draft",
      sourceSetId: sourceSetId ?? null,
      questions: [],
      duplicateWarnings: [],
      semanticDuplicateCheck: false,
      generationStatus: "generating",
    }).returning();
    return { id: draft.id, scope };
  }

  /**
   * Generate questions in parallel and stream validated questions to the preview client.
   */
  async streamGeneration(
    userId: string,
    input: GenerateTaxiExamInput,
    res: Response,
    options: {
      existingQuestions?: ExistingTaxiExamQuestion[];
      blueprint?: TaxiExamQuestion[];
      clientRequestId?: string;
      sourceSetId?: string;
    } = {},
  ) {
    const { existingQuestions: existingQuestionsOverride, blueprint, clientRequestId, sourceSetId } = options;
    logLine(`[taxi-exam] stream.opened ${JSON.stringify({ clientRequestId, userId, provider: input.provider, model: input.model, sectionId: input.sectionId, questionCount: input.questionCount })}`);

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    logDevelopmentEvent("taxi_exam.sse.opened", {
      clientRequestId,
      userId,
      provider: input.provider,
      model: input.model,
      sectionId: input.sectionId,
      questionCount: input.questionCount,
    });

    // A cancel or a dropped connection must stop the LLM calls, not just stop
    // writing to a dead socket.
    const abort = new AbortController();
    let cancelled = false;
    res.on("close", () => {
      if (res.writableEnded) return;
      cancelled = true;
      abort.abort();
      logDevelopmentEvent("taxi_exam.sse.cancelled", { clientRequestId });
      logLine(`[taxi-exam] stream.cancelled ${JSON.stringify({ clientRequestId })}`);
    });

    const sendEvent = (type: string, data: object) => {
      // Check all possible connection states before writing
      if (res.destroyed || res.writableEnded || !res.writable) {
        return; // Client disconnected or stream closed
      }
      
      try {
        if (!res.headersSent) {
          // Headers not sent yet - something went wrong
          console.error('Attempting to send SSE event before headers');
          return;
        }
        res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`);
      } catch (error) {
        // Client likely disconnected - silently ignore
        if (error instanceof Error && 'code' in error && error.code === 'ECONNRESET') {
          return;
        }
        throw error;
      }
    };
    
    let totalQuestions = 0;
    const taskStates: TaxiExamTaskStatus[] = [];
    const generatedQuestions: TaxiExamQuestion[] = [];
    const failedSections: string[] = [];
    const failures: { sectionTitle: string; message: string }[] = [];
    /** One entry per distinct message: a provider-wide fault hits every task. */
    const addFailure = (sectionTitle: string, message: string) => {
      if (!failures.some((failure) => failure.message === message)) {
        failures.push({ sectionTitle, message });
      }
    };
    let draft: { id: string; scope: string } | null = null;
    let draftWrites: Promise<unknown> = Promise.resolve();

    /** One progress shape for every event, so the counters always add up. */
    const progressPayload = (stage: TaxiExamProgressStage) => ({
      stage,
      ...progressCounts(taskStates),
      total: totalQuestions || taskStates.length,
      tasks: taskStates,
    });
    const sendProgress = (stage: TaxiExamProgressStage) => sendEvent("progress", progressPayload(stage));
    
    try {
      const counts = allocateSectionCounts(input.questionCount, input.sectionId, blueprint);
      totalQuestions = countPlannedQuestions(counts);
      
      // Determine which sections to generate
      const activeSections = TAXI_EXAM_SECTIONS.filter((section) => counts[section.id] > 0);
      const existingQuestions = existingQuestionsOverride ?? await this.getExistingQuestions(
        userId,
        activeSections.map((section) => section.id),
        input.difficulty,
      );
      logDevelopmentEvent("taxi_exam.generation_planned", {
        clientRequestId,
        totalQuestions,
        counts,
        activeSections: activeSections.map((section) => section.id),
        existingQuestions: existingQuestions.length,
      });
      
      // Create task queue: one task per question to generate
      interface GenerationTask {
        section: typeof TAXI_EXAM_SECTIONS[number];
        objective?: string;
      }
      
      const tasks: GenerationTask[] = [];
      for (const section of activeSections) {
        const sectionCount = counts[section.id];
        const sectionObjectives = blueprint?.filter((q) => q.topic === section.id).map((q) => q.learningObjective) ?? [];

        for (let i = 0; i < sectionCount; i++) {
          tasks.push({
            section,
            objective: sectionObjectives[i],
          });
        }
      }

      tasks.forEach((task, index) => taskStates.push({
        index: index + 1,
        section: task.section.title,
        state: "pending",
      }));

      // The draft set keeps the run recoverable: questions are stored as they validate,
      // so a browser disconnect no longer discards a completed generation.
      const createdDraft = await this.createDraftSet(userId, input, totalQuestions, sourceSetId);
      draft = createdDraft;
      const persistDraftQuestions = (questions: TaxiExamQuestion[]) => {
        draftWrites = draftWrites.then(() => db.update(taxiExamSets)
          .set({ questions, questionCount: questions.length })
          .where(eq(taxiExamSets.id, createdDraft.id)));
        return draftWrites;
      };

      sendEvent("start", {
        draftId: createdDraft.id,
        sectionCount: activeSections.length,
        ...progressPayload("generating"),
      });
      
      // Process tasks with concurrency limit of 2
      const CONCURRENCY_LIMIT = 2;
      const executing: Promise<void>[] = [];
      let quotaExhausted = false;
      
      logDevelopmentEvent("taxi_exam.generation_started", { clientRequestId, tasks: tasks.length, concurrency: CONCURRENCY_LIMIT });
      
      for (const [taskIndex, task] of tasks.entries()) {
        if (quotaExhausted || cancelled) break;
        const promise = (async () => {
          try {
            taskStates[taskIndex].state = "generating";
            sendProgress("generating");
            
            // Stems this task already produced and the engine rejected. They stay in the
            // avoid list so the retry asks for something else instead of the same question.
            const rejectedStems: string[] = [];
            const categoryAvoid = () => [
              ...rejectedStems,
              ...generatedQuestions
                .filter((question) => question.topic === task.section.id)
                .map((question) => question.finnish),
              ...existingQuestions
                .filter((question) => question.topic === task.section.id && question.difficulty === input.difficulty)
                .map((question) => question.finnish),
            ].slice(0, 120);

            // Flaky models fail in recoverable ways (truncated output, wrong question
            // count, an unnecessary source gap). The task is retried with a correction
            // instead of dropping the question.
            const objectives = task.objective ? [task.objective] : [];
            let instructions: string | undefined;
            let batch: TaxiExamQuestion[] | null = null;
            let accepted = false;
            let lastError: unknown = null;

            for (let attempt = 1; attempt <= MAX_TASK_ATTEMPTS; attempt += 1) {
              try {
                const generated = await this.batchGenerator.generateQuestion(
                  input,
                  task.section.id,
                  categoryAvoid(),
                  objectives,
                  instructions,
                  abort.signal,
                );
                const repeated = this.duplicateDetector.findExactDuplicate(
                  generated,
                  input.difficulty,
                  existingQuestions,
                  generatedQuestions,
                );
                if (!repeated) {
                  batch = [generated];
                  accepted = true;
                  break;
                }
                rejectedStems.push(generated.finnish);
                lastError = new TaxiExamGenerationError("A repeated question remained after regeneration for this topic and difficulty.");
                instructions = "Your previous attempt repeated a question that already exists in this topic and difficulty. Write a different scenario with different answer choices.";
              } catch (error) {
                lastError = error;
                if (cancelled) break;
                if (isQuotaFailure(error)) {
                  quotaExhausted = true;
                  break;
                }
                instructions = correctionForGenerationError(error);
              }

              logDevelopmentEvent("taxi_exam.task_retry", {
                sectionId: task.section.id,
                currentBatch: taskIndex + 1,
                attempt,
                maxAttempts: MAX_TASK_ATTEMPTS,
                error: lastError instanceof Error ? lastError.message : String(lastError),
                correction: instructions ?? null,
              });
              if (attempt < MAX_TASK_ATTEMPTS) {
                taskStates[taskIndex].state = "retrying";
                sendProgress("generating");
              }
            }

            if (!accepted || !batch?.length) {
              throw lastError ?? new TaxiExamGenerationError("No validated question was submitted.");
            }
            
            const question = batch[0];
            generatedQuestions.push(question);
            taskStates[taskIndex].state = "succeeded";
            await persistDraftQuestions([...generatedQuestions]);

            sendEvent("question", { question, ...progressPayload("generating") });
          } catch (error) {
            const message = getGenerationErrorMessage(error);
            if (isQuotaFailure(error) || cancelled) {
              taskStates[taskIndex].state = "skipped";
              addFailure(task.section.title, message);
              return;
            }
            taskStates[taskIndex].state = "failed";
            failedSections.push(`${task.section.title}`);
            addFailure(
              task.section.title,
              env.NODE_ENV === "development" || isActionableFailure(message)
                ? message
                : "Question generation failed. Check the engine logs.",
            );
            logDevelopmentEvent("taxi_exam.parallel_question_failed", {
              sectionId: task.section.id,
              error: message,
            });
          } finally {
            sendProgress("generating");
          }
        })().finally(() => {
          executing.splice(executing.indexOf(promise), 1);
        });
        
        executing.push(promise);
        
        // Enforce concurrency limit
        if (executing.length >= CONCURRENCY_LIMIT) {
          await Promise.race(executing);
        }
      }
      
      // Wait for all remaining tasks to complete
      await Promise.allSettled(executing);

      markUnfinishedAsSkipped(taskStates);
      sendProgress("finalizing");
      const { warnings: duplicateWarnings, semanticChecked } = await this.duplicateDetector.findDuplicateWarnings(
        generatedQuestions,
        existingQuestions,
        input.difficulty,
      );

      // A cancelled or partly skipped run is partial, never "complete".
      const finalCounts = progressCounts(taskStates);
      const generationStatus = finalCounts.failed || finalCounts.skipped || cancelled ? "partial" : "complete";
      await this.finalizeDraft(
        draft,
        generatedQuestions,
        duplicateWarnings,
        semanticChecked,
        draftWrites,
        generationStatus,
      );

      logLine(`[taxi-exam] stream.completed ${JSON.stringify({ clientRequestId, draftId: draft?.id, ...finalCounts, totalQuestions, cancelled })}`);

      sendEvent("complete", {
        ...progressPayload("finalizing"),
        questionCount: generatedQuestions.length,
        totalRequested: totalQuestions,
        generationStatus,
        cancelled,
        failedSections: failedSections.length > 0 ? failedSections : undefined,
        failures: failures.length > 0 ? failures : undefined,
        duplicateWarnings,
        semanticDuplicateCheck: semanticChecked,
      });
      logDevelopmentEvent("taxi_exam.sse.completed", { clientRequestId, ...finalCounts, totalQuestions, cancelled });
      
      res.end();
    } catch (error) {
      logDevelopmentEvent("taxi_exam.sse.failed", {
        clientRequestId,
        ...progressCounts(taskStates),
        totalQuestions,
        error: error instanceof Error ? error.message : String(error),
      });
      logLine(`[taxi-exam] stream.failed ${JSON.stringify({ clientRequestId, error: error instanceof Error ? error.message : String(error) })}`);
      await this.finalizeDraft(draft, generatedQuestions, [], false, draftWrites, cancelled ? "partial" : "failed");
      sendEvent("error", {
        error: error instanceof Error ? error.message : "Generation failed",
        code: error instanceof TaxiExamGenerationError ? "GENERATION_FAILED" : "INTERNAL_ERROR",
        ...progressPayload("finalizing"),
      });
      res.end();
    }
  }

  /**
   * Close a generation draft: store the questions, the duplicate warnings and the
   * final status so the run can be reviewed later even if the client disconnected.
   */
  private async finalizeDraft(
    draft: { id: string; scope: string } | null,
    questions: TaxiExamQuestion[],
    duplicateWarnings: TaxiExamDuplicateWarning[],
    semanticDuplicateCheck: boolean,
    pendingWrites: Promise<unknown>,
    generationStatus?: "complete" | "partial" | "failed",
  ) {
    if (!draft) return;
    await pendingWrites.catch(() => undefined);
    const status = generationStatus ?? (questions.length ? "complete" : "failed");
    await db.update(taxiExamSets).set({
      title: `Taxi draft · ${draft.scope} · ${questions.length} questions`,
      questions,
      questionCount: questions.length,
      duplicateWarnings,
      semanticDuplicateCheck,
      generationStatus: status,
    }).where(eq(taxiExamSets.id, draft.id));
  }

  /**
   * Get existing questions for a user (bank + sets) to avoid duplicates
   */
  private async getExistingQuestions(
    userId: string,
    sectionIds: TaxiExamSectionId[],
    difficulty: GenerateTaxiExamInput["difficulty"],
  ): Promise<ExistingTaxiExamQuestion[]> {
    try {
      const [sets, bankRows] = await Promise.all([
        db.select({ 
          id: taxiExamSets.id,
          title: taxiExamSets.title, 
          difficulty: taxiExamSets.difficulty,
          questions: taxiExamSets.questions 
        })
          .from(taxiExamSets)
          .where(and(eq(taxiExamSets.userId, userId), eq(taxiExamSets.difficulty, difficulty)))
          .orderBy(desc(taxiExamSets.createdAt))
          .limit(20),
        db.select({ question: taxiExamQuestionBank.question, difficulty: taxiExamQuestionBank.difficulty })
          .from(taxiExamQuestionBank)
          .where(and(
            eq(taxiExamQuestionBank.status, "published"),
            eq(taxiExamQuestionBank.difficulty, difficulty),
            inArray(taxiExamQuestionBank.sectionId, sectionIds),
          ))
          .orderBy(desc(taxiExamQuestionBank.acceptedAt)),
      ]);
      
      // Extract questions from user's sets
      const setQuestions = sets.flatMap((set) => {
        const questions = set.questions as TaxiExamQuestion[];
        if (!Array.isArray(questions)) return [];
        return questions.filter((question) => sectionIds.includes(question.topic)).map((q) => ({
          topic: q.topic,
          learningObjective: q.learningObjective,
          finnish: q.finnish,
          difficulty: (set.difficulty === "hard" ? "hard" : "normal") as TaxiExamDifficulty,
          setTitle: set.title,
        }));
      });
      
      // Extract questions from shared bank
      const bankQuestions = bankRows.map((row) => {
        const question = row.question as TaxiExamQuestion;
        return {
          topic: question.topic,
          learningObjective: question.learningObjective,
          finnish: question.finnish,
          difficulty: (row.difficulty === "hard" ? "hard" : "normal") as TaxiExamDifficulty,
          setTitle: "Shared question bank",
        };
      });
      
      return [...bankQuestions, ...setQuestions];
    } catch (error) {
      logDevelopmentEvent("taxi_exam.get_existing_questions_error", {
        error: error instanceof Error ? error.message : String(error),
      });
      // Return empty array on error rather than crashing
      return [];
    }
  }
}

/**
 * Attempts per question task before it is dropped. The generator itself already
 * makes one repair attempt per call, so this caps a question at four calls.
 */
const MAX_TASK_ATTEMPTS = 2;

/** True when the provider refused because the allowance is spent, not because of a blip. */
function isQuotaFailure(error: unknown): boolean {
  return error instanceof LLMError && error.code === "QUOTA_EXCEEDED";
}

/**
 * Failures the admin can act on: a spent quota, an unusable model or provider,
 * a corpus gap, or a citation the corpus does not support. These are shown in
 * the preview rather than hidden behind "check the engine logs".
 */
function isActionableFailure(message: string) {
  return /quota|structured output|not an allowed taxi-exam model|Source gap|not supported by any passage|is not in the knowledge base/i.test(message);
}

function getGenerationErrorMessage(error: unknown) {  const fallback = error instanceof Error ? error.message : String(error);
  if (!error || typeof error !== "object") return fallback;

  const cause = (error as { cause?: { code?: unknown; column?: unknown } }).cause;
  if (cause?.code === "23502" && cause.column === "source_set_id") {
    return "Question generated, but the database rejected the direct bank save because source_set_id is still NOT NULL.";
  }

  const raw = (error as { error?: { metadata?: { raw?: unknown } } }).error?.metadata?.raw;
  if (typeof raw !== "string") return fallback;

  try {
    const payload = JSON.parse(raw) as { error?: { message?: unknown } };
    return typeof payload.error?.message === "string" ? payload.error.message : fallback;
  } catch {
    return fallback;
  }
}
