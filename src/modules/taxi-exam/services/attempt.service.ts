import { randomInt } from "node:crypto";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../../core/database/index.js";
import { normalizeStem } from "./question-shaper.service.js";
import { taxiExamAttempts, taxiExamQuestionBank, taxiExamSets } from "../../../core/database/schema.js";
import type { TaxiExamAnswer, TaxiExamDifficulty, TaxiExamQuestion, TaxiExamSectionId } from "../questions.js";
import { TAXI_EXAM_SECTIONS } from "../questions.js";
import { resolveSectionCounts } from "./allocation.service.js";
import { TaxiExamError } from "../errors.js";
import type { ExistingTaxiExamQuestion } from "./duplicate-detector.service.js";

async function getSetRow(setId: string, userId: string) {
  const [set] = await db.select().from(taxiExamSets)
    .where(and(eq(taxiExamSets.id, setId), eq(taxiExamSets.userId, userId)))
    .limit(1);
  if (!set) throw new TaxiExamError("Taxi exam set not found.", 404, "SET_NOT_FOUND");
  return set;
}

async function getAttemptRow(attemptId: string, userId: string) {
  const [attempt] = await db.select().from(taxiExamAttempts)
    .where(and(eq(taxiExamAttempts.id, attemptId), eq(taxiExamAttempts.userId, userId)))
    .limit(1);
  if (!attempt) throw new TaxiExamError("Taxi exam attempt not found.", 404, "ATTEMPT_NOT_FOUND");
  return attempt;
}

async function finishAttempt(attempt: typeof taxiExamAttempts.$inferSelect, questions: TaxiExamQuestion[]) {
  const answers = (attempt.answers ?? {}) as Record<string, TaxiExamAnswer>;
  const correctCount = questions.filter(
    (question) => answers[question.id]?.checked && answers[question.id]?.optionId === question.correctOption,
  ).length;
  const finishedAt = new Date();

  const [updated] = await db.update(taxiExamAttempts).set({
    status: "completed",
    correctCount,
    finishedAt,
    deadlineAt: null,
    pausedAt: null,
    remainingSeconds: null,
    updatedAt: finishedAt,
  }).where(eq(taxiExamAttempts.id, attempt.id)).returning();

  return updated;
}

async function latestAttemptForSet(setId: string, userId: string) {
  const [attempt] = await db.select().from(taxiExamAttempts)
    .where(and(eq(taxiExamAttempts.setId, setId), eq(taxiExamAttempts.userId, userId)))
    .orderBy(desc(taxiExamAttempts.startedAt))
    .limit(1);
  return attempt ?? null;
}


function hasCompleteLearningHelp(question: TaxiExamQuestion) {
  return Boolean(
    question.english
    && question.questionBreakdown?.length
    && question.sources?.length
    && question.options.every((option) => option.english && option.rationale && option.breakdown?.length),
  );
}

export class AttemptService {
  async getTaxiExamSets(userId: string) {
    const sets = await db.select({
      id: taxiExamSets.id,
      title: taxiExamSets.title,
      difficulty: taxiExamSets.difficulty,
      provider: taxiExamSets.provider,
      model: taxiExamSets.model,
      questionCount: taxiExamSets.questionCount,
      status: taxiExamSets.status,
      generationStatus: taxiExamSets.generationStatus,
      duplicateWarnings: taxiExamSets.duplicateWarnings,
      semanticDuplicateCheck: taxiExamSets.semanticDuplicateCheck,
      createdAt: taxiExamSets.createdAt,
      acceptedAt: taxiExamSets.acceptedAt,
    }).from(taxiExamSets)
      .where(eq(taxiExamSets.userId, userId))
      .orderBy(desc(taxiExamSets.createdAt));
    const acceptedRows = sets.length
      ? await db.select({ setId: taxiExamQuestionBank.sourceSetId, questionId: taxiExamQuestionBank.sourceQuestionId })
        .from(taxiExamQuestionBank)
        .where(and(
          inArray(taxiExamQuestionBank.sourceSetId, sets.map((set) => set.id)),
          // Only include rows with non-null sourceSetId
        ))
      : [];
    const acceptedBySet = new Map<string, Set<string>>();
    for (const row of acceptedRows) {
      if (!row.setId) continue; // Skip rows without source set
      const questionIds = acceptedBySet.get(row.setId) ?? new Set<string>();
      questionIds.add(row.questionId);
      acceptedBySet.set(row.setId, questionIds);
    }
    
    let attempts = await db.select().from(taxiExamAttempts)
      .where(eq(taxiExamAttempts.userId, userId))
      .orderBy(desc(taxiExamAttempts.startedAt));
    
    for (const attempt of attempts) {
      if (attempt.status === "in_progress" && attempt.deadlineAt && attempt.deadlineAt <= new Date()) {
        const set = await getSetRow(attempt.setId, userId);
        await finishAttempt(attempt, set.questions as TaxiExamQuestion[]);
      }
    }
    
    attempts = await db.select().from(taxiExamAttempts)
      .where(eq(taxiExamAttempts.userId, userId))
      .orderBy(desc(taxiExamAttempts.startedAt));
    
    const latestBySet = new Map<string, (typeof attempts)[number]>();
    for (const attempt of attempts) {
      if (!latestBySet.has(attempt.setId)) latestBySet.set(attempt.setId, attempt);
    }
    
    return sets.map((set) => ({
      ...set,
      acceptedQuestionCount: acceptedBySet.get(set.id)?.size ?? 0,
      latestAttempt: latestBySet.get(set.id) ?? null,
    }));
  }

  async getTaxiExamSet(setId: string, userId: string) {
    const set = await getSetRow(setId, userId);
    let attempt = await latestAttemptForSet(setId, userId);
    if (attempt?.status === "in_progress" && attempt.deadlineAt && attempt.deadlineAt <= new Date()) {
      await finishAttempt(attempt, set.questions as TaxiExamQuestion[]);
      attempt = await latestAttemptForSet(setId, userId);
    }
    const acceptedRows = await db.select({ questionId: taxiExamQuestionBank.sourceQuestionId })
      .from(taxiExamQuestionBank)
      .where(eq(taxiExamQuestionBank.sourceSetId, setId));
    const acceptedQuestionIds = acceptedRows.map((row) => row.questionId);
    return { ...set, latestAttempt: attempt, acceptedQuestionIds, acceptedQuestionCount: acceptedQuestionIds.length };
  }

  async acceptTaxiExamQuestion(setId: string, questionId: string, userId: string) {
    return db.transaction(async (tx) => {
      const [set] = await tx.select().from(taxiExamSets)
        .where(and(eq(taxiExamSets.id, setId), eq(taxiExamSets.userId, userId)))
        .limit(1);
      if (!set) throw new TaxiExamError("Taxi exam set not found.", 404, "SET_NOT_FOUND");

      const questions = set.questions as TaxiExamQuestion[];
      const question = questions.find((item) => item.id === questionId);
      if (!question) throw new TaxiExamError("Question not found in this draft.", 404, "QUESTION_NOT_FOUND");

      const [alreadyAccepted] = await tx.select({
        questionId: taxiExamQuestionBank.sourceQuestionId,
        difficulty: taxiExamQuestionBank.difficulty,
        acceptedAt: taxiExamQuestionBank.acceptedAt,
      }).from(taxiExamQuestionBank)
        .where(and(
          eq(taxiExamQuestionBank.sourceSetId, setId),
          eq(taxiExamQuestionBank.sourceQuestionId, questionId),
        ))
        .limit(1);
      if (alreadyAccepted) return { ...alreadyAccepted, alreadyAccepted: true };
      if (set.status !== "draft") throw new TaxiExamError("Only questions from an unaccepted draft can be accepted.", 409, "SET_NOT_DRAFT");
      if (!hasCompleteLearningHelp(question)) {
        throw new TaxiExamError("This question is missing required English help or source evidence.", 409, "QUESTION_CONTENT_INCOMPLETE");
      }

      const difficulty = set.difficulty === "hard" ? "hard" : "normal";
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${question.topic}), hashtext(${difficulty}))`);

      const matchingRows = await tx.select({ question: taxiExamQuestionBank.question })
        .from(taxiExamQuestionBank)
        .where(and(
          eq(taxiExamQuestionBank.sectionId, question.topic),
          eq(taxiExamQuestionBank.difficulty, difficulty),
          eq(taxiExamQuestionBank.status, "published"),
        ))
        .orderBy(desc(taxiExamQuestionBank.acceptedAt));
      const candidateStem = normalizeStem(question.finnish);
      const duplicate = matchingRows.some((row) => {
        const bankQuestion = row.question as TaxiExamQuestion;
        return typeof bankQuestion.finnish === "string" && normalizeStem(bankQuestion.finnish) === candidateStem;
      });
      const recentSets = await tx.select({ id: taxiExamSets.id, questions: taxiExamSets.questions })
        .from(taxiExamSets)
        .where(and(eq(taxiExamSets.userId, userId), eq(taxiExamSets.difficulty, difficulty)))
        .orderBy(desc(taxiExamSets.createdAt));
      const duplicateInDraft = recentSets
        .filter((recentSet) => recentSet.id !== setId)
        .some((recentSet) => (recentSet.questions as TaxiExamQuestion[]).some((recentQuestion) =>
          recentQuestion.topic === question.topic && normalizeStem(recentQuestion.finnish) === candidateStem,
        ));
      if (duplicate || duplicateInDraft) {
        throw new TaxiExamError("This question exactly matches another saved question or a published bank question.", 409, "EXACT_DUPLICATE");
      }

      const [accepted] = await tx.insert(taxiExamQuestionBank).values({
        sectionId: question.topic,
        difficulty,
        questionId: question.id,
        question,
        sourceSetId: setId,
        sourceQuestionId: question.id,
        createdBy: userId,
      }).onConflictDoNothing().returning({
        questionId: taxiExamQuestionBank.sourceQuestionId,
        difficulty: taxiExamQuestionBank.difficulty,
        acceptedAt: taxiExamQuestionBank.acceptedAt,
      });

      if (accepted) return { ...accepted, alreadyAccepted: false };

      const [conflicted] = await tx.select({
        questionId: taxiExamQuestionBank.sourceQuestionId,
        difficulty: taxiExamQuestionBank.difficulty,
        acceptedAt: taxiExamQuestionBank.acceptedAt,
      }).from(taxiExamQuestionBank)
        .where(and(
          eq(taxiExamQuestionBank.sourceSetId, setId),
          eq(taxiExamQuestionBank.sourceQuestionId, questionId),
        ))
        .limit(1);
      if (!conflicted) throw new TaxiExamError("Could not accept this question into the bank.", 500, "QUESTION_ACCEPT_FAILED");
      return { ...conflicted, alreadyAccepted: true };
    });
  }

  async acceptTaxiExamDraft(setId: string, userId: string) {
    return db.transaction(async (tx) => {
      const [set] = await tx.select().from(taxiExamSets)
        .where(and(eq(taxiExamSets.id, setId), eq(taxiExamSets.userId, userId)))
        .limit(1);
      if (!set) throw new TaxiExamError("Taxi exam set not found.", 404, "SET_NOT_FOUND");
      if (set.status !== "draft") throw new TaxiExamError("This set has already been accepted.", 409, "SET_NOT_DRAFT");

      const warnings = (set.duplicateWarnings ?? []) as { kind: string }[];
      if (warnings.some((warning) => warning.kind === "exact")) {
        throw new TaxiExamError("This draft contains an exact duplicate. Reword it before accepting.", 409, "EXACT_DUPLICATE");
      }

      const questions = set.questions as TaxiExamQuestion[];
      const incompleteHelp = questions.some((question) =>
        !question.english
        || !question.questionBreakdown?.length
        || !question.sources?.length
        || question.options.some((option) => !option.english || !option.rationale || !option.breakdown?.length),
      );
      if (!questions.length || incompleteHelp) {
        throw new TaxiExamError("Every bank question must include complete English help and source evidence. Regenerate this older draft before accepting it.", 409, "QUESTION_CONTENT_INCOMPLETE");
      }

      const difficulty = set.difficulty === "hard" ? "hard" : "normal";
      const sectionIds = [...new Set(questions.map((question) => question.topic))].sort();
      for (const sectionId of sectionIds) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${sectionId}), hashtext(${difficulty}))`);
      }
      const bankRows = await tx.select({ sectionId: taxiExamQuestionBank.sectionId, question: taxiExamQuestionBank.question })
        .from(taxiExamQuestionBank)
        .where(and(
          inArray(taxiExamQuestionBank.sectionId, sectionIds),
          eq(taxiExamQuestionBank.difficulty, difficulty),
          eq(taxiExamQuestionBank.status, "published"),
        ));
      const bankStems = new Set(bankRows.map((row) => {
        const question = row.question as TaxiExamQuestion;
        return `${row.sectionId}:${normalizeStem(question.finnish)}`;
      }));
      const draftStems = new Set<string>();
      for (const question of questions) {
        const stem = `${question.topic}:${normalizeStem(question.finnish)}`;
        if (bankStems.has(stem) || draftStems.has(stem)) {
          throw new TaxiExamError("This draft repeats a question in the same topic and difficulty as an existing bank question.", 409, "EXACT_DUPLICATE");
        }
        draftStems.add(stem);
      }

      const now = new Date();
      await tx.insert(taxiExamQuestionBank).values(questions.map((question) => ({
        sectionId: question.topic,
        difficulty,
        questionId: question.id,
        question,
        sourceSetId: set.id,
        sourceQuestionId: question.id,
        createdBy: userId,
        acceptedAt: now,
      }))).onConflictDoNothing();

      const [updated] = await tx.update(taxiExamSets).set({
        status: "ready",
        acceptedAt: now,
      }).where(eq(taxiExamSets.id, setId)).returning();
      return updated;
    });
  }

  async saveGeneratedQuestionsToBank(userId: string, difficulty: TaxiExamDifficulty, questions: TaxiExamQuestion[]) {
    return db.transaction(async (tx) => {
      const sectionIds = [...new Set(questions.map((question) => question.topic))].sort();
      for (const sectionId of sectionIds) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${sectionId}), hashtext(${difficulty}))`);
      }
      const existingIdRows = await tx.select({ questionId: taxiExamQuestionBank.questionId })
        .from(taxiExamQuestionBank)
        .where(inArray(taxiExamQuestionBank.questionId, questions.map((question) => question.id)));
      const existingIds = new Set(existingIdRows.map((row) => row.questionId));
      const existingRows = await tx.select({
        questionId: taxiExamQuestionBank.questionId,
        sectionId: taxiExamQuestionBank.sectionId,
        question: taxiExamQuestionBank.question,
      })
        .from(taxiExamQuestionBank)
        .where(and(
          inArray(taxiExamQuestionBank.sectionId, sectionIds),
          eq(taxiExamQuestionBank.difficulty, difficulty),
          eq(taxiExamQuestionBank.status, "published"),
        ));
      const existingStems = new Set(existingRows.map((row) => {
        const question = row.question as TaxiExamQuestion;
        return `${row.sectionId}:${normalizeStem(question.finnish)}`;
      }));

      // A repeat must not discard the whole batch, so duplicates are skipped and reported.
      const seenStems = new Set<string>();
      const questionsToInsert: TaxiExamQuestion[] = [];
      const skipped: { questionId: string; reason: "already_saved" | "duplicate_in_bank" | "duplicate_in_batch" }[] = [];
      for (const question of questions) {
        if (existingIds.has(question.id)) {
          skipped.push({ questionId: question.id, reason: "already_saved" });
          continue;
        }
        const stem = `${question.topic}:${normalizeStem(question.finnish)}`;
        if (existingStems.has(stem)) {
          skipped.push({ questionId: question.id, reason: "duplicate_in_bank" });
          continue;
        }
        if (seenStems.has(stem)) {
          skipped.push({ questionId: question.id, reason: "duplicate_in_batch" });
          continue;
        }
        seenStems.add(stem);
        questionsToInsert.push(question);
      }

      const acceptedAt = new Date();
      if (questionsToInsert.length) {
        await tx.insert(taxiExamQuestionBank).values(questionsToInsert.map((question) => ({
          sectionId: question.topic,
          difficulty,
          questionId: question.id,
          question,
          sourceSetId: null,
          sourceQuestionId: question.id,
          createdBy: userId,
          acceptedAt,
        })));
      }

      return {
        savedCount: questionsToInsert.length,
        requestedCount: questions.length,
        skippedCount: skipped.length,
        skipped,
      };
    });
  }

  async getTaxiExamBankSections() {
    const counts = await db.select({
      sectionId: taxiExamQuestionBank.sectionId,
      questionCount: count(),
    }).from(taxiExamQuestionBank)
      .where(eq(taxiExamQuestionBank.status, "published"))
      .groupBy(taxiExamQuestionBank.sectionId);
    const countBySection = new Map(counts.map((item) => [item.sectionId, item.questionCount]));
    return TAXI_EXAM_SECTIONS.map((section) => ({
      ...section,
      availableQuestions: countBySection.get(section.id) ?? 0,
    }));
  }

  /** Approved questions per section, split by difficulty, so an exam can be sized. */
  async getTaxiExamBankAvailability() {
    const rows = await db.select({
      sectionId: taxiExamQuestionBank.sectionId,
      difficulty: taxiExamQuestionBank.difficulty,
      questionCount: count(),
    }).from(taxiExamQuestionBank)
      .where(eq(taxiExamQuestionBank.status, "published"))
      .groupBy(taxiExamQuestionBank.sectionId, taxiExamQuestionBank.difficulty);

    const bySection = new Map<string, { total: number; normal: number; hard: number }>();
    for (const row of rows) {
      const entry = bySection.get(row.sectionId) ?? { total: 0, normal: 0, hard: 0 };
      entry.total += row.questionCount;
      if (row.difficulty === "hard") entry.hard += row.questionCount;
      else entry.normal += row.questionCount;
      bySection.set(row.sectionId, entry);
    }

    return TAXI_EXAM_SECTIONS.map((section) => {
      const entry = bySection.get(section.id) ?? { total: 0, normal: 0, hard: 0 };
      return {
        ...section,
        availableQuestions: entry.total,
        byDifficulty: { normal: entry.normal, hard: entry.hard },
        hasQuestions: entry.total > 0,
      };
    });
  }

  async createBankSectionAttempt(sectionId: TaxiExamSectionId, userId: string, timeLimitMinutes: number) {
    const section = TAXI_EXAM_SECTIONS.find((item) => item.id === sectionId);
    if (!section) throw new TaxiExamError("Taxi exam section not found.", 404, "SECTION_NOT_FOUND");

    const previousSets = await db.select().from(taxiExamSets)
      .where(and(eq(taxiExamSets.userId, userId), eq(taxiExamSets.bankSectionId, sectionId)))
      .orderBy(desc(taxiExamSets.createdAt));
    for (const previous of previousSets) {
      const attempt = await latestAttemptForSet(previous.id, userId);
      if (attempt?.status === "in_progress") {
        return { set: previous, attempt: await this.startTaxiExamAttempt(previous.id, userId, timeLimitMinutes) };
      }
    }

    const bankRows = await db.select({ question: taxiExamQuestionBank.question })
      .from(taxiExamQuestionBank)
      .where(and(
        eq(taxiExamQuestionBank.sectionId, sectionId),
        eq(taxiExamQuestionBank.status, "published"),
      ))
      .orderBy(desc(taxiExamQuestionBank.acceptedAt))
      .limit(section.examQuestions * 3);
    if (!bankRows.length) {
      throw new TaxiExamError("There are no approved questions in this section yet.", 409, "QUESTION_BANK_EMPTY");
    }

    const available = bankRows.map((row) => row.question as TaxiExamQuestion);
    shuffle(available);
    const questions = available.slice(0, section.examQuestions);
    const [set] = await db.insert(taxiExamSets).values({
      userId,
      title: `Taxi practice · ${section.title}`,
      difficulty: "normal",
      provider: "question_bank",
      model: "question-bank",
      questionCount: questions.length,
      customPrompt: null,
      status: "ready",
      questions,
      duplicateWarnings: [],
      semanticDuplicateCheck: true,
      generationStatus: "complete",
      bankSectionId: sectionId,
    }).returning();

    const attempt = await this.startTaxiExamAttempt(set.id, userId, timeLimitMinutes);
    return { set, attempt };
  }

  /**
   * Build an exam of the requested shape from the approved bank questions.
   * Returns the shortfall when the bank cannot cover the request, so the user
   * decides whether to start a smaller exam.
   */
  async createBankExam(
    userId: string,
    input: {
      totalQuestions: number;
      sectionCounts?: Partial<Record<TaxiExamSectionId, number>>;
      difficulty: "any" | "normal" | "hard";
      timeLimitMinutes: number;
      allowPartial: boolean;
    },
  ) {
    const counts = resolveSectionCounts(input.totalQuestions, input.sectionCounts);
    const availability = await this.getTaxiExamBankAvailability();
    const availableBySection = new Map(availability.map((section) => [section.id, section]));

    const shortfall: { sectionId: TaxiExamSectionId; title: string; needed: number; available: number }[] = [];
    for (const section of TAXI_EXAM_SECTIONS) {
      const needed = counts[section.id];
      if (!needed) continue;
      const bank = availableBySection.get(section.id);
      const usable = input.difficulty === "any"
        ? bank?.availableQuestions ?? 0
        : bank?.byDifficulty[input.difficulty] ?? 0;
      if (usable < needed) {
        shortfall.push({ sectionId: section.id, title: section.title, needed, available: usable });
      }
    }

    if (shortfall.length && !input.allowPartial) {
      return { ok: false as const, shortfall, requestedTotal: input.totalQuestions };
    }

    const questions: TaxiExamQuestion[] = [];
    for (const section of TAXI_EXAM_SECTIONS) {
      const needed = counts[section.id];
      if (!needed) continue;
      const conditions = [
        eq(taxiExamQuestionBank.sectionId, section.id),
        eq(taxiExamQuestionBank.status, "published"),
      ];
      if (input.difficulty !== "any") {
        conditions.push(eq(taxiExamQuestionBank.difficulty, input.difficulty));
      }
      const rows = await db.select({ question: taxiExamQuestionBank.question })
        .from(taxiExamQuestionBank)
        .where(and(...conditions))
        .orderBy(desc(taxiExamQuestionBank.acceptedAt));
      const pool = rows.map((row) => row.question as TaxiExamQuestion);
      shuffle(pool);
      questions.push(...pool.slice(0, needed));
    }

    if (!questions.length) {
      throw new TaxiExamError("There are no approved questions in the bank yet.", 409, "QUESTION_BANK_EMPTY");
    }

    const [set] = await db.insert(taxiExamSets).values({
      userId,
      title: `Taxi practice · ${questions.length} questions`,
      difficulty: input.difficulty === "hard" ? "hard" : "normal",
      provider: "question_bank",
      model: "question-bank",
      questionCount: questions.length,
      customPrompt: null,
      status: "ready",
      questions,
      duplicateWarnings: [],
      semanticDuplicateCheck: true,
      generationStatus: "complete",
      bankSectionId: null,
    }).returning();

    const attempt = await this.startTaxiExamAttempt(set.id, userId, input.timeLimitMinutes);
    return { ok: true as const, set, attempt, requestedTotal: input.totalQuestions };
  }

  /** Store one locally generated question in a draft run. */
  async appendLocalDraftQuestion(draftId: string, question: TaxiExamQuestion, userId: string) {
    const set = await getSetRow(draftId, userId);
    const questions = [...(set.questions as TaxiExamQuestion[]), question];
    await db.update(taxiExamSets).set({ questions, questionCount: questions.length }).where(eq(taxiExamSets.id, draftId));
  }

  /**
   * Close a locally generated draft: store the questions the browser produced and
   * the final status so the run can be reviewed later.
   */
  async finalizeLocalDraft(setId: string, userId: string, generationStatus: "complete" | "partial" | "failed") {
    const set = await getSetRow(setId, userId);
    const questions = set.questions as TaxiExamQuestion[];
    const [updated] = await db.update(taxiExamSets).set({
      title: `Taxi draft · local · ${questions.length} questions`,
      questionCount: questions.length,
      generationStatus,
    }).where(eq(taxiExamSets.id, setId)).returning();
    return updated;
  }

  async deleteTaxiExamDraft(setId: string, userId: string) {
    const set = await getSetRow(setId, userId);
    if (set.status !== "draft") throw new TaxiExamError("Only an unaccepted draft can be discarded.", 409, "SET_NOT_DRAFT");
    if (set.generationStatus === "generating") throw new TaxiExamError("Wait for generation to finish before discarding this draft.", 409, "GENERATION_ACTIVE");
    const [accepted] = await db.select({ id: taxiExamQuestionBank.id })
      .from(taxiExamQuestionBank)
      .where(eq(taxiExamQuestionBank.sourceSetId, setId))
      .limit(1);
    if (accepted) throw new TaxiExamError("This draft has accepted questions and is retained for bank-source history.", 409, "DRAFT_HAS_ACCEPTED_QUESTIONS");
    await db.delete(taxiExamSets).where(eq(taxiExamSets.id, setId));
  }

  async startTaxiExamAttempt(setId: string, userId: string, timeLimitMinutes: number) {
    const set = await getSetRow(setId, userId);
    if (set.status !== "ready") throw new TaxiExamError("Preview and accept this set before starting it.", 409, "SET_NOT_READY");

    let latest = await latestAttemptForSet(setId, userId);
    if (latest?.status === "in_progress" && latest.deadlineAt && latest.deadlineAt <= new Date()) {
      await finishAttempt(latest, set.questions as TaxiExamQuestion[]);
      latest = await latestAttemptForSet(setId, userId);
    }
    if (latest?.status === "in_progress") return latest;

    const startedAt = new Date();
    const deadlineAt = timeLimitMinutes > 0
      ? new Date(startedAt.getTime() + timeLimitMinutes * 60_000)
      : null;
    const [attempt] = await db.insert(taxiExamAttempts).values({
      userId,
      setId,
      status: "in_progress",
      timeLimitMinutes,
      currentQuestionIndex: 0,
      answers: {},
      startedAt,
      deadlineAt,
    }).returning();
    return attempt;
  }

  async updateTaxiExamAttempt(
    attemptId: string,
    userId: string,
    action:
      | { action: "answer"; questionId: string; optionId: TaxiExamAnswer["optionId"]; checked: boolean; currentQuestionIndex: number }
      | { action: "position"; currentQuestionIndex: number }
      | { action: "pause" }
      | { action: "resume" }
      | { action: "finish" },
  ) {
    const attempt = await getAttemptRow(attemptId, userId);
    const set = await getSetRow(attempt.setId, userId);
    const questions = set.questions as TaxiExamQuestion[];

    if (attempt.status === "completed") return attempt;
    if (attempt.deadlineAt && attempt.deadlineAt <= new Date()) return finishAttempt(attempt, questions);
    if (attempt.pausedAt && action.action !== "resume" && action.action !== "finish") {
      throw new TaxiExamError("Resume the timer before changing this test.", 409, "ATTEMPT_PAUSED");
    }

    if (action.action === "finish") return finishAttempt(attempt, questions);

    if (action.action === "pause") {
      if (attempt.timeLimitMinutes === 0) throw new TaxiExamError("Untimed practice does not need pausing.", 409, "NO_TIMER");
      if (attempt.pausedAt) return attempt;
      const remainingSeconds = attempt.deadlineAt
        ? Math.max(0, Math.ceil((attempt.deadlineAt.getTime() - Date.now()) / 1000))
        : attempt.remainingSeconds ?? 0;
      if (remainingSeconds === 0) return finishAttempt(attempt, questions);
      const [paused] = await db.update(taxiExamAttempts).set({
        pausedAt: new Date(),
        deadlineAt: null,
        remainingSeconds,
        updatedAt: new Date(),
      }).where(eq(taxiExamAttempts.id, attempt.id)).returning();
      return paused;
    }

    if (action.action === "resume") {
      if (!attempt.pausedAt) return attempt;
      const now = new Date();
      const [resumed] = await db.update(taxiExamAttempts).set({
        pausedAt: null,
        deadlineAt: new Date(now.getTime() + (attempt.remainingSeconds ?? 0) * 1000),
        remainingSeconds: null,
        updatedAt: now,
      }).where(eq(taxiExamAttempts.id, attempt.id)).returning();
      return resumed;
    }

    if (action.action === "position") {
      if (action.currentQuestionIndex >= questions.length) {
        throw new TaxiExamError("Question index is outside this test.", 400, "QUESTION_INDEX_INVALID");
      }
      const [updated] = await db.update(taxiExamAttempts).set({
        currentQuestionIndex: action.currentQuestionIndex,
        updatedAt: new Date(),
      }).where(eq(taxiExamAttempts.id, attempt.id)).returning();
      return updated;
    }

    const questionExists = questions.some((question) => question.id === action.questionId);
    if (!questionExists) throw new TaxiExamError("Question does not belong to this test.", 400, "QUESTION_NOT_IN_SET");
    if (action.currentQuestionIndex >= questions.length) {
      throw new TaxiExamError("Question index is outside this test.", 400, "QUESTION_INDEX_INVALID");
    }
    const answers = { ...(attempt.answers as Record<string, TaxiExamAnswer> ?? {}) };
    answers[action.questionId] = { optionId: action.optionId, checked: action.checked };
    const [updated] = await db.update(taxiExamAttempts).set({
      answers,
      currentQuestionIndex: action.currentQuestionIndex,
      updatedAt: new Date(),
    }).where(eq(taxiExamAttempts.id, attempt.id)).returning();
    return updated;
  }

  async getRecentTaxiQuestions(userId: string, exceptSetId?: string): Promise<ExistingTaxiExamQuestion[]> {
    const [sets, bankRows] = await Promise.all([
      db.select({ id: taxiExamSets.id, title: taxiExamSets.title, difficulty: taxiExamSets.difficulty, questions: taxiExamSets.questions })
        .from(taxiExamSets)
        .where(eq(taxiExamSets.userId, userId))
        .orderBy(desc(taxiExamSets.createdAt))
        .limit(20),
      db.select({ question: taxiExamQuestionBank.question, difficulty: taxiExamQuestionBank.difficulty })
        .from(taxiExamQuestionBank)
        .where(eq(taxiExamQuestionBank.status, "published"))
        .orderBy(desc(taxiExamQuestionBank.acceptedAt))
        .limit(300),
    ]);

    const personalQuestions = sets
      .filter((set) => set.id !== exceptSetId)
      .flatMap((set) => (set.questions as TaxiExamQuestion[]).map((question) => ({
        topic: question.topic,
        learningObjective: question.learningObjective,
        finnish: question.finnish,
        difficulty: (set.difficulty === "hard" ? "hard" : "normal") as TaxiExamDifficulty,
        setTitle: set.title,
      })));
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

    return [...bankQuestions, ...personalQuestions];
  }

  async getBankQuestionsByUser(userId: string): Promise<TaxiExamQuestion[]> {
    const rows = await db.select({ question: taxiExamQuestionBank.question })
      .from(taxiExamQuestionBank)
      .where(and(eq(taxiExamQuestionBank.createdBy, userId), eq(taxiExamQuestionBank.status, "published")))
      .orderBy(desc(taxiExamQuestionBank.acceptedAt));
    
    return rows.map((row) => row.question as TaxiExamQuestion);
  }

  async deleteBankQuestion(questionId: string, userId: string) {
    const result = await db.delete(taxiExamQuestionBank)
      .where(and(
        eq(taxiExamQuestionBank.questionId, questionId),
        eq(taxiExamQuestionBank.createdBy, userId),
      ));
    
    if (result.rowCount === 0) {
      throw new TaxiExamError("Question not found or you don't have permission to delete it.", 404, "QUESTION_NOT_FOUND");
    }
  }
}

function shuffle<T>(items: T[]) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
  }
}
