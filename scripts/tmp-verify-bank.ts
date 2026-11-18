import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../src/core/database/index.js";
import { taxiExamQuestionBank, user } from "../src/core/database/schema.js";
import { TaxiExamBankService } from "../src/modules/taxi-exam/services/bank.service.js";
import { TaxiExamError } from "../src/modules/taxi-exam/errors.js";
import type { TaxiExamQuestion } from "../src/modules/taxi-exam/questions.js";

const bank = new TaxiExamBankService();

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

console.log("\n--- updateQuestion: learningObjective round trip ---");
const originalObjective = first.question.learningObjective;
const updated = await bank.updateQuestion(first.questionId, { learningObjective: "VERIFY SCRIPT OBJECTIVE" });
console.log(`after update: ${updated.question.learningObjective}`);
console.log(`english kept: ${updated.question.english !== undefined}`);
console.log(`sources kept: ${updated.question.sources?.length ?? 0}`);
const reverted = await bank.updateQuestion(first.questionId, { learningObjective: originalObjective });
console.log(`reverted to: ${reverted.question.learningObjective === originalObjective}`);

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

console.log("\n--- final counts (must match the first listing) ---");
for (const section of await bank.listSections()) {
  console.log(`${section.id}: total=${section.availableQuestions} normal=${section.byDifficulty.normal} hard=${section.byDifficulty.hard}`);
}

process.exit(0);
