import { and, desc, eq } from "drizzle-orm";
import { db } from "../../core/database/index.js";
import { taxiExamAttempts, taxiExamSets } from "../../core/database/schema.js";
import type { TaxiExamAnswer, TaxiExamQuestion, TaxiExamSectionId } from "./questions.js";

export class TaxiExamError extends Error {
  constructor(message: string, public status = 400, public code = "TAXI_EXAM_ERROR") {
    super(message);
    this.name = "TaxiExamError";
  }
}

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

export async function getTaxiExamSets(userId: string) {
  const sets = await db.select({
    id: taxiExamSets.id,
    title: taxiExamSets.title,
    difficulty: taxiExamSets.difficulty,
    provider: taxiExamSets.provider,
    model: taxiExamSets.model,
    questionCount: taxiExamSets.questionCount,
    status: taxiExamSets.status,
    duplicateWarnings: taxiExamSets.duplicateWarnings,
    semanticDuplicateCheck: taxiExamSets.semanticDuplicateCheck,
    createdAt: taxiExamSets.createdAt,
    acceptedAt: taxiExamSets.acceptedAt,
  }).from(taxiExamSets)
    .where(eq(taxiExamSets.userId, userId))
    .orderBy(desc(taxiExamSets.createdAt));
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
  return sets.map((set) => ({ ...set, latestAttempt: latestBySet.get(set.id) ?? null }));
}

export async function getTaxiExamSet(setId: string, userId: string) {
  const set = await getSetRow(setId, userId);
  let attempt = await latestAttemptForSet(setId, userId);
  if (attempt?.status === "in_progress" && attempt.deadlineAt && attempt.deadlineAt <= new Date()) {
    await finishAttempt(attempt, set.questions as TaxiExamQuestion[]);
    attempt = await latestAttemptForSet(setId, userId);
  }
  return { ...set, latestAttempt: attempt };
}

export async function acceptTaxiExamDraft(setId: string, userId: string) {
  const set = await getSetRow(setId, userId);
  if (set.status !== "draft") throw new TaxiExamError("This set has already been accepted.", 409, "SET_NOT_DRAFT");

  const warnings = (set.duplicateWarnings ?? []) as { kind: string }[];
  if (warnings.some((warning) => warning.kind === "exact")) {
    throw new TaxiExamError("This draft contains an exact duplicate. Reword it before accepting.", 409, "EXACT_DUPLICATE");
  }

  const [updated] = await db.update(taxiExamSets).set({
    status: "ready",
    acceptedAt: new Date(),
  }).where(eq(taxiExamSets.id, setId)).returning();
  return updated;
}

export async function deleteTaxiExamDraft(setId: string, userId: string) {
  const set = await getSetRow(setId, userId);
  if (set.status !== "draft") throw new TaxiExamError("Only an unaccepted draft can be discarded.", 409, "SET_NOT_DRAFT");
  await db.delete(taxiExamSets).where(eq(taxiExamSets.id, setId));
}

export async function startTaxiExamAttempt(setId: string, userId: string, timeLimitMinutes: number) {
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

export async function updateTaxiExamAttempt(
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

export async function getRecentTaxiQuestions(userId: string, exceptSetId?: string): Promise<Array<{
  topic: TaxiExamSectionId;
  learningObjective: string;
  finnish: string;
  english: string;
  setTitle: string;
}>> {
  const sets = await db.select({ id: taxiExamSets.id, title: taxiExamSets.title, questions: taxiExamSets.questions })
    .from(taxiExamSets)
    .where(eq(taxiExamSets.userId, userId))
    .orderBy(desc(taxiExamSets.createdAt))
    .limit(20);

  return sets
    .filter((set) => set.id !== exceptSetId)
    .flatMap((set) => (set.questions as TaxiExamQuestion[]).map((question) => ({
      topic: question.topic,
      learningObjective: question.learningObjective,
      finnish: question.finnish,
      english: question.english,
      setTitle: set.title,
    })))
    .slice(0, 300);
}
