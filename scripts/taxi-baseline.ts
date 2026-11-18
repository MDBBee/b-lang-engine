/**
 * Phase 0 baseline for taxi-exam generation.
 *
 * Generates N questions per section through BatchGeneratorService and prints
 * success/failure counts grouped by error message. Makes real OpenRouter calls,
 * so keep N small.
 *
 *   pnpm tsx scripts/taxi-baseline.ts [model] [perSection]
 */
import { BatchGeneratorService } from "../src/modules/taxi-exam/services/batch-generator.service.js";
import { TAXI_EXAM_SECTIONS } from "../src/modules/taxi-exam/questions.js";
import type { GenerateTaxiExamInput } from "../src/modules/taxi-exam/validators/index.js";

const model = process.argv[2] ?? "openai/gpt-4o-mini";
const perSection = Number(process.argv[3] ?? 2);

const input: GenerateTaxiExamInput = {
  questionCount: perSection,
  sectionId: "all",
  difficulty: "normal",
  provider: "openrouter",
  model,
  customPrompt: "",
};

/** Collapses ids, counts and quotes so the same failure groups into one bucket. */
function failureKey(message: string) {
  return message
    .replace(/gen-[\w-]+/g, "gen-…")
    .replace(/\b\d+\b/g, "N")
    .slice(0, 160);
}

async function main() {
  const generator = new BatchGeneratorService();
  const failures = new Map<string, number>();
  let requested = 0;
  let succeeded = 0;

  for (const section of TAXI_EXAM_SECTIONS) {
    for (let index = 0; index < perSection; index += 1) {
      requested += 1;
      try {
        const question = await generator.generateQuestion(input, section.id, [], []);
        succeeded += 1;
        console.log(`ok   ${section.id} #${index + 1}  ${question.finnish.slice(0, 70)}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const key = failureKey(message);
        failures.set(key, (failures.get(key) ?? 0) + 1);
        console.log(`fail ${section.id} #${index + 1}  ${message.slice(0, 140)}`);
      }
    }
  }

  const failed = requested - succeeded;
  const top = [...failures.entries()].sort((left, right) => right[1] - left[1]);
  console.log("\n--- baseline ---");
  console.log(`model      ${model}`);
  console.log(`date       ${new Date().toISOString().slice(0, 10)}`);
  console.log(`requested  ${requested}`);
  console.log(`succeeded  ${succeeded}`);
  console.log(`failed     ${failed}`);
  console.log("top failure reasons:");
  for (const [message, count] of top) console.log(`  ${count}x ${message}`);
  console.log(`\nmarkdown row:\n| ${model} | ${new Date().toISOString().slice(0, 10)} | ${requested} | ${succeeded} | ${failed} | ${top.map(([message, count]) => `${count}x ${message}`).join("; ") || "-"} |`);
}

await main();
