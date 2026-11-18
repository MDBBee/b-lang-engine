import { db } from "../src/core/database/index.js";
import { user } from "../src/core/database/schema.js";
import { AttemptService } from "../src/modules/taxi-exam/services/attempt.service.js";

const service = new AttemptService();

const sections = await service.getTaxiExamBankAvailability();
console.log("BANK:", sections.map((s) => `${s.id}=${s.availableQuestions}(n${s.byDifficulty.normal}/h${s.byDifficulty.hard})`).join(" "));

const [admin] = await db.select().from(user).limit(1);
if (!admin) {
  console.log("no user found");
  process.exit(0);
}

const result = await service.createBankExam(admin.id, {
  totalQuestions: 60,
  difficulty: "any",
  timeLimitMinutes: 45,
  allowPartial: false,
});
if (!result.ok) {
  console.log("SHORTFALL:", JSON.stringify(result.shortfall), "requested", result.requestedTotal);
} else {
  console.log("BUILT set:", result.set.id, "questions", result.set.questionCount, "attempt", result.attempt.id);
  const byTopic: Record<string, number> = {};
  for (const q of result.set.questions as { topic: string }[]) byTopic[q.topic] = (byTopic[q.topic] ?? 0) + 1;
  console.log("SPLIT:", JSON.stringify(byTopic));
}

const partial = await service.createBankExam(admin.id, {
  totalQuestions: 60,
  difficulty: "any",
  timeLimitMinutes: 45,
  allowPartial: true,
});
console.log("PARTIAL:", partial.ok ? `built ${partial.set.questionCount} questions` : "still short");

process.exit(0);
