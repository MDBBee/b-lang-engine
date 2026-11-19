import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../src/core/database/index.js";
import { taxiExamQuestionBank, user } from "../src/core/database/schema.js";
import { TaxiExamBankService } from "../src/modules/taxi-exam/services/bank.service.js";
import { AttemptService } from "../src/modules/taxi-exam/services/attempt.service.js";
import { stemKey } from "../src/modules/taxi-exam/services/question-uniqueness.service.js";
import { TaxiExamError } from "../src/modules/taxi-exam/errors.js";
import type { TaxiExamQuestion } from "../src/modules/taxi-exam/questions.js";

const bank = new TaxiExamBankService();
const attempts = new AttemptService();

async function dbStemKey(questionId: string): Promise<string | null> {
  const [row] = await db.select({ stemKey: taxiExamQuestionBank.stemKey })
    .from(taxiExamQuestionBank)
    .where(eq(taxiExamQuestionBank.questionId, questionId))
    .limit(1);
  return row?.stemKey ?? null;
}

const [admin] = await db.select().from(user).where(eq(user.role, "admin")).limit(1);
if (!admin) {
  console.log("no admin user");
  process.exit(1);
}

console.log("--- listSections ---");
const sections = await bank.listSections();
for (const section of sections) {
  console.log(`${section.id}: total=${section.availableQuestions} normal=${section.byDifficulty.normal} hard=${section.byDifficulty.hard}`);
}

const populated = sections.find((section) => section.availableQuestions > 0);
if (!populated) {
  console.log("bank is empty, nothing to read back");
  process.exit(0);
}

console.log(`\n--- listSectionQuestions(${populated.id}) ---`);
const questions = await bank.listSectionQuestions(populated.id);
console.log(`rows=${questions.length}`);
const first = questions[0];
console.log(`first: ${first.questionId} [${first.difficulty}] ${first.question.finnish.slice(0, 70)}`);

console.log(`\n--- listSectionQuestions(${populated.id}, "hard") ---`);
const hardOnly = await bank.listSectionQuestions(populated.id, "hard");
console.log(`hard rows=${hardOnly.length} (expected ${populated.byDifficulty.hard})`);

console.log("\n--- updateQuestion: duplicate stem is rejected ---");
const sameDifficulty = questions.filter((item) => item.difficulty === first.difficulty);
if (sameDifficulty.length > 1) {
  const other = sameDifficulty[1];
  try {
    await bank.updateQuestion(first.questionId, { finnish: other.question.finnish });
    console.log("NOT REJECTED - unexpected");
  } catch (error) {
    const code = error instanceof TaxiExamError ? `${error.status} ${error.code}` : "unexpected error";
    console.log(`rejected with: ${code}`);
  }
} else {
  console.log("skipped: only one question at this difficulty");
}

console.log("\n--- updateQuestion: unknown id is a 404 ---");
try {
  await bank.updateQuestion(randomUUID(), { needsReview: true });
  console.log("NOT REJECTED - unexpected");
} catch (error) {
  console.log(`rejected with: ${error instanceof TaxiExamError ? `${error.status} ${error.code}` : "unexpected error"}`);
}

console.log("\n--- deleteQuestion: throwaway row ---");
const throwawayId = randomUUID();
const throwaway: TaxiExamQuestion = { ...first.question, id: throwawayId, finnish: `VERIFY SCRIPT ${throwawayId}` };
await db.insert(taxiExamQuestionBank).values({
  sectionId: populated.id,
  difficulty: "normal",
  questionId: throwawayId,
  question: throwaway,
  sourceSetId: null,
  sourceQuestionId: throwawayId,
  createdBy: admin.id,
});
console.log(`inserted ${throwawayId}`);
await bank.deleteQuestion(throwawayId);
const remaining = await db.select({ id: taxiExamQuestionBank.id })
  .from(taxiExamQuestionBank)
  .where(and(eq(taxiExamQuestionBank.questionId, throwawayId)));
console.log(`rows left after delete: ${remaining.length}`);

console.log("\n--- deleteQuestion: unknown id is a 404 ---");
try {
  await bank.deleteQuestion(randomUUID());
  console.log("NOT REJECTED - unexpected");
} catch (error) {
  console.log(`rejected with: ${error instanceof TaxiExamError ? `${error.status} ${error.code}` : "unexpected error"}`);
}

console.log("\n--- Increment 1/5: help gate, help-clearing edit, stem_key on save and edit ---");
const withHelpId = randomUUID();
const withHelp: TaxiExamQuestion = {
  ...first.question,
  id: withHelpId,
  // Deliberately unlike any real question so the paraphrase guard does not flag it.
  learningObjective: `VERIFY SCRIPT HELP OBJECTIVE ${withHelpId}`,
  finnish: `VERIFY HELP ${withHelpId}: kuvitteellinen kysymys punaisista omenoista ja keltaisista banaaneista.`,
  correctOption: "A",
  english: "verify-script translation",
  questionBreakdown: [
    { finnish: "sana", baseForm: "sana", english: "word", grammar: "n", exampleFinnish: "a", exampleEnglish: "b" },
    { finnish: "toinen", baseForm: "toinen", english: "second", grammar: "n", exampleFinnish: "a", exampleEnglish: "b" },
  ],
  options: first.question.options.map((option) => ({
    ...option,
    english: "opt",
    englishRationale: "why",
    breakdown: [{ finnish: "x", baseForm: "x", english: "x", grammar: "x", exampleFinnish: "x", exampleEnglish: "x" }],
  })),
};
const savedWithHelp = await attempts.saveGeneratedQuestionsToBank(admin.id, "normal", [withHelp]);
console.log(`saved with help: savedCount=${savedWithHelp.savedCount}`);
console.log(`stem_key on save matches: ${(await dbStemKey(withHelpId)) === stemKey(withHelp.finnish)}`);

const cachedHelp = await bank.questionHelp(withHelpId);
console.log(`cached help returned even though unverified: ${cachedHelp.englishTranslation === "verify-script translation"}`);

await bank.updateQuestion(withHelpId, { correctOption: "B" });
const afterCorrect = await bank.listSectionQuestions(withHelp.topic);
const clearedRow = afterCorrect.find((item) => item.questionId === withHelpId);
console.log(`correctOption edit cleared help: ${clearedRow?.question.english === undefined}`);

const newFinnish = `VERIFY HELP EDITED ${withHelpId}`;
await bank.updateQuestion(withHelpId, { finnish: newFinnish });
console.log(`stem_key on edit matches: ${(await dbStemKey(withHelpId)) === stemKey(newFinnish)}`);

console.log("\n--- Increment 1: help on an unverified question with no cache is 409 ---");
const unverifiedId = randomUUID();
const unverified: TaxiExamQuestion = {
  ...first.question,
  id: unverifiedId,
  // Deliberately unlike any real question (and unlike withHelp) so it saves cleanly.
  learningObjective: `VERIFY SCRIPT UNVERIFIED OBJECTIVE ${unverifiedId}`,
  finnish: `VERIFY UNVERIFIED ${unverifiedId}: kuvitteellinen kysymys sinisistä autoista ja vihreistä polkupyöristä.`,
  english: undefined,
  questionBreakdown: undefined,
  options: first.question.options.map((option) => ({ ...option, english: undefined, englishRationale: undefined, breakdown: undefined })),
};
await attempts.saveGeneratedQuestionsToBank(admin.id, "normal", [unverified]);
try {
  await bank.questionHelp(unverifiedId);
  console.log("NOT REJECTED - unexpected");
} catch (error) {
  console.log(`rejected with: ${error instanceof TaxiExamError ? `${error.status} ${error.code}` : "unexpected error"}`);
}

console.log("\n--- Increment 4: same stem at the other difficulty, or another section, is skipped ---");
const otherSection = sections.find((section) => section.id !== unverified.topic)!.id;
const crossDifficulty = await attempts.saveGeneratedQuestionsToBank(admin.id, "hard", [{ ...unverified, id: randomUUID() }]);
const crossSection = await attempts.saveGeneratedQuestionsToBank(admin.id, "normal", [{ ...unverified, id: randomUUID(), topic: otherSection }]);
console.log(`other difficulty skipped: ${crossDifficulty.skipped[0]?.reason === "duplicate_in_bank"}`);
console.log(`other section skipped: ${crossSection.skipped[0]?.reason === "duplicate_in_bank"}`);

await bank.deleteQuestion(withHelpId);
await bank.deleteQuestion(unverifiedId);
console.log("cleaned up throwaway rows");

console.log("\n--- final counts (must match the first listing) ---");
for (const section of await bank.listSections()) {
  console.log(`${section.id}: total=${section.availableQuestions} normal=${section.byDifficulty.normal} hard=${section.byDifficulty.hard}`);
}

process.exit(0);
