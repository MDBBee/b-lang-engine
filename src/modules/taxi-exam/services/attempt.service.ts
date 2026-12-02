import { randomInt } from "node:crypto";
import { and, or, count, desc, eq, inArray } from "drizzle-orm";
import { db } from "../../../core/database/index.js";
import { lockBank, stemKey } from "./question-uniqueness.service.js";
import { questionTail, recordTails, tailKey, takenTails } from "./question-tail.service.js";
import { taxiExamAttempts, taxiExamQuestionBank, taxiExamSets, contentShares } from "../../../core/database/schema.js";
import { taxiSetSharedWith } from "../../shares/access.js";
import type { TaxiExamAnswer, TaxiExamDifficulty, TaxiExamQuestion, TaxiExamSectionId } from "../questions.js";
import { TAXI_EXAM_SECTIONS } from "../questions.js";
import { resolveSectionCounts } from "./allocation.service.js";
import { TaxiExamError } from "../errors.js";
import type { ExistingTaxiExamQuestion } from "./duplicate-detector.service.js";

/**
 * One set this user may use: their own, or one shared with them and not yet revoked.
 *
 * The single chokepoint for a set — every read and every attempt goes through it, so
 * widening it here is what makes a shared exam answerable, and what makes a revoked one
 * stop answering. Attempts are already per-user rows keyed on (setId, userId), so the set
 * itself is never duplicated: the recipient writes their own attempt against the original.
 */
async function getSetRow(setId: string, userId: string) {
  const [set] = await db.select().from(taxiExamSets)
    .where(and(
      eq(taxiExamSets.id, setId),
      or(eq(taxiExamSets.userId, userId), taxiSetSharedWith(userId, taxiExamSets.id)),
    ))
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
  // Scored on the answer itself, not on whether the student revealed it mid-test.
  // `checked` only records that "Check answer" was pressed, so requiring it here scored
  // a whole test as zero whenever the student simply answered and finished — which is
  // the normal way through. A skipped question has no option and counts as incorrect.
  const correctCount = questions.filter(
    (question) => !answers[question.id]?.skipped
      && answers[question.id]?.optionId === question.correctOption,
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
      ownerId: taxiExamSets.userId,
    }).from(taxiExamSets)
      .where(or(eq(taxiExamSets.userId, userId), taxiSetSharedWith(userId, taxiExamSets.id)))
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
    
    // Which of these sets this user has an accepted share out on. One query rather than a
    // correlated subquery per row, since the ids are already in hand.
    const sharedOut = sets.length
      ? await db.select({ taxiSetId: contentShares.taxiSetId })
        .from(contentShares)
        .where(and(
          eq(contentShares.fromUserId, userId),
          eq(contentShares.status, "accepted"),
          inArray(contentShares.taxiSetId, sets.map((set) => set.id)),
        ))
      : [];
    const sharedSetIds = new Set(sharedOut.map((row) => row.taxiSetId).filter(Boolean) as string[]);

    const latestBySet = new Map<string, (typeof attempts)[number]>();
    for (const attempt of attempts) {
      if (!latestBySet.has(attempt.setId)) latestBySet.set(attempt.setId, attempt);
    }
    
    // Answered here rather than handing the browser an owner id to compare against
    // itself: the library has no session of its own. The two names match the lecture and
    // test lists, so one badge component reads all three.
    return sets.map(({ ownerId, ...set }) => ({
      ...set,
      sharedWithMe: ownerId !== userId,
      sharedByMe: sharedSetIds.has(set.id),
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
    // Said on the set screen as well as the library card: a shared exam can be taken away
    // between one visit and the next, so the page itself has to admit whose it is.
    const [sharedOut] = await db.select({ id: contentShares.id })
      .from(contentShares)
      .where(and(
        eq(contentShares.taxiSetId, setId),
        eq(contentShares.fromUserId, userId),
        eq(contentShares.status, "accepted"),
      ))
      .limit(1);
    return {
      ...set,
      sharedWithMe: set.userId !== userId,
      sharedByMe: Boolean(sharedOut),
      latestAttempt: attempt,
      acceptedQuestionIds,
      acceptedQuestionCount: acceptedQuestionIds.length,
    };
  }

  /**
   * Save validated questions to the shared bank, dropping repeats.
   *
   * Two guards, both plain string comparisons so a save costs no model tokens: the
   * stem key across the whole bank, and the question tail within one section and
   * difficulty.
   */
  async saveGeneratedQuestionsToBank(userId: string, difficulty: TaxiExamDifficulty, questions: TaxiExamQuestion[]) {
    return db.transaction(async (tx) => {
      await lockBank(tx);
      const existingIdRows = await tx.select({ questionId: taxiExamQuestionBank.questionId })
        .from(taxiExamQuestionBank)
        .where(inArray(taxiExamQuestionBank.questionId, questions.map((question) => question.id)));
      const existingIds = new Set(existingIdRows.map((row) => row.questionId));
      // Whole-bank scope: a repeat is keyed on the stem alone, across every section and
      // difficulty, so the same question as "hard" in another section is still a repeat.
      const existingRows = await tx.select({ question: taxiExamQuestionBank.question })
        .from(taxiExamQuestionBank)
        .where(eq(taxiExamQuestionBank.status, "published"));
      const existingStems = new Set(existingRows.map((row) => stemKey((row.question as TaxiExamQuestion).finnish)));

      // Tail guard: the last ten words of the stem, scoped to section + difficulty, so a
      // question that ends the same way as one already saved at this difficulty is a repeat.
      // Cheap enough to run on every save, and the same tail is still allowed as "hard".
      const taken = await takenTails(tx, [...new Set(questions.map((question) => question.topic))], difficulty);

      // A repeat must not discard the whole batch, so duplicates are skipped and reported.
      const seenStems = new Set<string>();
      const toInsert: { question: TaxiExamQuestion; tail: string }[] = [];
      const skipped: {
        questionId: string;
        reason: "already_saved" | "duplicate_in_bank" | "duplicate_in_batch" | "duplicate_tail";
      }[] = [];
      for (const question of questions) {
        if (existingIds.has(question.id)) {
          skipped.push({ questionId: question.id, reason: "already_saved" });
          continue;
        }
        const key = stemKey(question.finnish);
        if (existingStems.has(key)) {
          skipped.push({ questionId: question.id, reason: "duplicate_in_bank" });
          continue;
        }
        if (seenStems.has(key)) {
          skipped.push({ questionId: question.id, reason: "duplicate_in_batch" });
          continue;
        }
        // Checked against the same set the accepted questions are added to, so a repeat
        // inside this batch is caught as well as one already in the bank.
        const tail = questionTail(question.finnish);
        const scope = tailKey(question.topic, difficulty, tail);
        if (taken.has(scope)) {
          skipped.push({ questionId: question.id, reason: "duplicate_tail" });
          continue;
        }
        seenStems.add(key);
        taken.add(scope);
        toInsert.push({ question, tail });
      }

      const acceptedAt = new Date();
      if (toInsert.length) {
        await tx.insert(taxiExamQuestionBank).values(toInsert.map(({ question }) => ({
          sectionId: question.topic,
          difficulty,
          questionId: question.id,
          question,
          stemKey: stemKey(question.finnish),
          sourceSetId: null,
          sourceQuestionId: question.id,
          createdBy: userId,
          acceptedAt,
        })));
        await recordTails(tx, toInsert.map(({ question, tail }) => ({
          sectionId: question.topic,
          difficulty,
          questionId: question.id,
          tail,
        })));
      }

      return {
        savedCount: toInsert.length,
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
      | { action: "answer"; questionId: string; optionId: TaxiExamQuestion["correctOption"]; checked: boolean; currentQuestionIndex: number }
      | { action: "skip"; questionId: string; skipped: boolean; currentQuestionIndex: number }
      | { action: "position"; currentQuestionIndex: number }
      | { action: "pause" }
      | { action: "resume" }
      | { action: "remove_timer" }
      | { action: "finish" },
  ) {
    const attempt = await getAttemptRow(attemptId, userId);
    const set = await getSetRow(attempt.setId, userId);
    const questions = set.questions as TaxiExamQuestion[];

    if (attempt.status === "completed") return attempt;
    if (attempt.deadlineAt && attempt.deadlineAt <= new Date()) return finishAttempt(attempt, questions);
    if (attempt.pausedAt && action.action !== "resume" && action.action !== "remove_timer" && action.action !== "finish") {
      throw new TaxiExamError("Resume the timer before changing this test.", 409, "ATTEMPT_PAUSED");
    }

    if (action.action === "finish") {
      const answers = (attempt.answers ?? {}) as Record<string, TaxiExamAnswer>;
      const incomplete = questions.some(
        (question) => !answers[question.id]?.optionId && !answers[question.id]?.skipped,
      );
      if (incomplete) {
        throw new TaxiExamError("Answer or skip every question before finishing.", 409, "ATTEMPT_INCOMPLETE");
      }
      return finishAttempt(attempt, questions);
    }

    if (action.action === "remove_timer") {
      const [updated] = await db.update(taxiExamAttempts).set({
        timeLimitMinutes: 0,
        deadlineAt: null,
        pausedAt: null,
        remainingSeconds: null,
        updatedAt: new Date(),
      }).where(eq(taxiExamAttempts.id, attempt.id)).returning();
      return updated;
    }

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

    if (action.action === "skip") {
      const questionExists = questions.some((question) => question.id === action.questionId);
      if (!questionExists) throw new TaxiExamError("Question does not belong to this test.", 400, "QUESTION_NOT_IN_SET");
      if (action.currentQuestionIndex >= questions.length) {
        throw new TaxiExamError("Question index is outside this test.", 400, "QUESTION_INDEX_INVALID");
      }

      const answers = { ...(attempt.answers as Record<string, TaxiExamAnswer> ?? {}) };
      if (action.skipped) {
        answers[action.questionId] = { checked: false, skipped: true };
      } else {
        delete answers[action.questionId];
      }

      const [updated] = await db.update(taxiExamAttempts).set({
        answers,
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

}

function shuffle<T>(items: T[]) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
  }
}
