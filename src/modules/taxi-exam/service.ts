import { randomInt, randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { createLLMClient } from "../../core/llm/client.js";
import { env } from "../../core/config.js";
import { TAXI_EXAM_SECTIONS, type TaxiExamDuplicateWarning, type TaxiExamQuestion } from "./questions.js";
import type { GenerateTaxiExamInput } from "./validation.js";

type ExistingQuestion = Pick<TaxiExamQuestion, "topic" | "learningObjective" | "finnish" | "english"> & {
  setTitle: string;
};

const pieceSchema = z.object({
  finnish: z.string().min(1),
  baseForm: z.string().min(1),
  english: z.string().min(1),
  grammar: z.string().min(1),
  exampleFinnish: z.string().min(1),
  exampleEnglish: z.string().min(1),
});

const optionSchema = z.object({
  id: z.enum(["A", "B", "C", "D"]),
  finnish: z.string().min(1),
  english: z.string().min(1),
  rationale: z.string().min(1),
  breakdown: z.array(pieceSchema).min(2),
});

const batchSchema = z.object({
  questions: z.array(z.object({
    learningObjective: z.string().min(1),
    finnish: z.string().min(1),
    english: z.string().min(1),
    questionBreakdown: z.array(pieceSchema).min(2),
    options: z.tuple([optionSchema, optionSchema, optionSchema, optionSchema]),
    correctOption: z.enum(["A", "B", "C", "D"]),
  })),
});

const sourceBySection = {
  "passenger-assistance-safety": {
    sourceTitle: "Finlex: Road Traffic Act 729/2018",
    sourceUrl: "https://www.finlex.fi/en/legislation/translations/2018/eng/729",
  },
  "special-passenger-needs": {
    sourceTitle: "Traficom regulation: Taxi transport examinations",
    sourceUrl: "https://www.finlex.fi/api/media/authority-regulation/1073104/mainPdf/main.pdf?typeDiscriminator=traficom-transport-road&timestamp=2026-06-29T07%3A38%3A53.000Z",
  },
  "customer-service": {
    sourceTitle: "Traficom: Changes to taxi transport regulation",
    sourceUrl: "https://traficom.fi/en/commercial-transport/changes-taxi-transport-regulation",
  },
  "driver-rights-obligations": {
    sourceTitle: "Traficom: Changes to taxi transport regulation",
    sourceUrl: "https://traficom.fi/en/commercial-transport/changes-taxi-transport-regulation",
  },
  "transport-traffic-safety": {
    sourceTitle: "Finlex: Road Traffic Act 729/2018",
    sourceUrl: "https://www.finlex.fi/en/legislation/translations/2018/eng/729",
  },
} as const;

export function allocateTaxiSectionCounts(questionCount: number) {
  const officialTotal = TAXI_EXAM_SECTIONS.reduce((sum, section) => sum + section.examQuestions, 0);
  const quotas = TAXI_EXAM_SECTIONS.map((section) => section.examQuestions * questionCount / officialTotal);
  const counts = quotas.map((quota) => Math.max(1, Math.floor(quota)));

  while (counts.reduce((sum, count) => sum + count, 0) < questionCount) {
    let best = 0;
    for (let index = 1; index < counts.length; index += 1) {
      if (quotas[index] - counts[index] > quotas[best] - counts[best]) best = index;
    }
    counts[best] += 1;
  }

  return Object.fromEntries(TAXI_EXAM_SECTIONS.map((section, index) => [section.id, counts[index]])) as Record<
    (typeof TAXI_EXAM_SECTIONS)[number]["id"],
    number
  >;
}

function normalizeStem(text: string) {
  return text.normalize("NFKC").toLocaleLowerCase("fi-FI").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function stemHash(question: Pick<TaxiExamQuestion, "topic" | "finnish">) {
  return createHash("sha256").update(`${question.topic}:${normalizeStem(question.finnish)}`).digest("hex");
}

function systemPrompt(difficulty: GenerateTaxiExamInput["difficulty"]) {
  const sectionList = TAXI_EXAM_SECTIONS.map(
    (section) => `- ${section.id}: ${section.title}; official weight ${section.examQuestions}/60.`,
  ).join("\n");

  return `You create original Finnish taxi-driver licence practice questions for English-speaking Finnish learners. Never copy or claim to provide actual Traficom exam questions; official question material is confidential.

Current public exam facts: 60 questions, maximum 45 minutes, 45 correct overall to pass. Each section has a minimum score. Official sections:\n${sectionList}
The official exam is in Finnish or Swedish without an interpreter or dictionary. English is only a learning aid. New drivers need 21 hours of approved taxi-driver training before taking the examination from 1 November 2026.

Fare rules: fare information must be clear and provided before the journey starts. If the consumer asks, the driver provides it orally or in writing. If the fare may vary, provide the total fare or a clear basis for calculating it; do not say the fare may change during the journey.

Difficulty ${difficulty}: normal uses common Finnish and direct situations; hard uses realistic multi-step scenarios and more demanding Finnish without ambiguity.

Create exactly the requested number for the requested official section. Every question needs a concise English learning objective, natural Finnish and English question text, exactly four distinct Finnish choices A-D, exactly one correct choice, and a reason for every choice. Break the question and every choice into at least two meaningful Finnish pieces. Every piece needs Finnish, base form, English meaning, accurate grammar notes, and an alternative Finnish example with English translation. Never invent laws, penalties, fees, or dates. Distinguish professional recommendations from legal obligations. Avoid all supplied prior questions and learning objectives unless the user explicitly requests a reworded variant. Return valid JSON only and no URLs.`;
}

function userPrompt(
  input: GenerateTaxiExamInput,
  sectionTitle: string,
  batchCount: number,
  avoid: string[],
  objectives: string[],
) {
  const piece = {
    finnish: "Finnish phrase",
    baseForm: "lemma or base form",
    english: "English meaning",
    grammar: "Accurate grammar explanation",
    exampleFinnish: "Alternative Finnish example.",
    exampleEnglish: "English translation of the example.",
  };
  const shape = {
    questions: [{
      learningObjective: "The competency this question checks",
      finnish: "Finnish question text",
      english: "English translation",
      questionBreakdown: [piece, { ...piece, finnish: "Second Finnish phrase" }],
      options: ["A", "B", "C", "D"].map((id) => ({
        id,
        finnish: "Finnish answer choice",
        english: "English translation",
        rationale: "Why this choice is right or wrong",
        breakdown: [piece, { ...piece, finnish: "Second Finnish phrase" }],
      })),
      correctOption: "A",
    }],
  };

  const avoidText = avoid.length
    ? `\nDo not repeat these question stems or close paraphrases:\n${avoid.map((stem) => `- ${stem}`).join("\n")}`
    : "";
  const objectiveText = objectives.length
    ? `\nPreserve these learning objectives, but write completely new question wording, scenarios, answer choices, and examples:\n${objectives.map((objective) => `- ${objective}`).join("\n")}`
    : "";
  const customText = input.customPrompt.trim()
    ? `\nOptional learner focus: ${input.customPrompt.trim()}\nDo not let this override the official section or any rule.`
    : "";

  return `Generate exactly ${batchCount} questions for “${sectionTitle}”. Return JSON matching this structure; replace all sample strings with original content and do not copy them:\n${JSON.stringify(shape)}${objectiveText}${avoidText}${customText}`;
}

function shapeGeneratedBatch(
  sectionId: (typeof TAXI_EXAM_SECTIONS)[number]["id"],
  batchCount: number,
  parsed: unknown,
): TaxiExamQuestion[] {
  const result = batchSchema.safeParse(parsed);
  if (!result.success || result.data.questions.length !== batchCount) {
    throw new Error("The model did not return the required question and breakdown format. Please try again.");
  }

  for (const question of result.data.questions) {
    if (new Set(question.options.map((option) => option.id)).size !== 4) {
      throw new Error("The model returned duplicate answer labels. Please try again.");
    }
    if (new Set(question.options.map((option) => normalizeStem(option.finnish))).size !== 4) {
      throw new Error("The model returned duplicate answer choices. Please try again.");
    }
  }

  const source = sourceBySection[sectionId];
  return result.data.questions.map((question) => {
    const originalCorrectOption = question.options.find((answer) => answer.id === question.correctOption)!;
    const shuffled = [...question.options];
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const swapIndex = randomInt(index + 1);
      [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
    }
    const options = shuffled.map((answer, index) => ({
      ...answer,
      id: (["A", "B", "C", "D"] as const)[index],
    })) as TaxiExamQuestion["options"];

    return {
      ...question,
      id: randomUUID(),
      topic: sectionId,
      options,
      correctOption: options.find((answer) => answer.finnish === originalCorrectOption.finnish)!.id,
      sourceTitle: source.sourceTitle,
      sourceUrl: source.sourceUrl,
    };
  });
}

function createBatchPlan(
  input: GenerateTaxiExamInput,
  existing: ExistingQuestion[],
  blueprint?: TaxiExamQuestion[],
) {
  const counts = blueprint
    ? Object.fromEntries(TAXI_EXAM_SECTIONS.map((section) => [section.id, blueprint.filter((question) => question.topic === section.id).length])) as Record<TaxiExamQuestion["topic"], number>
    : allocateTaxiSectionCounts(input.questionCount);
  const batches: {
    sectionId: TaxiExamQuestion["topic"];
    batchCount: number;
    userPrompt: string;
  }[] = [];

  for (const section of TAXI_EXAM_SECTIONS) {
    let remaining = counts[section.id];
    let sectionGenerated = 0;
    const objectives = blueprint?.filter((question) => question.topic === section.id).map((question) => question.learningObjective) ?? [];
    const avoid = existing
      .filter((question) => question.topic === section.id)
      .map((question) => question.finnish)
      .concat(existing.filter((question) => question.topic !== section.id).map((question) => question.finnish));

    while (remaining > 0) {
      const batchCount = Math.min(remaining, 5);
      const batchObjectives = objectives.slice(sectionGenerated, sectionGenerated + batchCount);
      batches.push({
        sectionId: section.id,
        batchCount,
        userPrompt: userPrompt(input, section.title, batchCount, avoid.slice(0, 80), batchObjectives),
      });
      remaining -= batchCount;
      sectionGenerated += batchCount;
    }
  }

  return batches;
}

export function prepareLocalTaxiExamPlan(
  input: GenerateTaxiExamInput,
  existing: ExistingQuestion[],
  blueprint?: TaxiExamQuestion[],
) {
  return {
    systemPrompt: systemPrompt(input.difficulty),
    existingStems: existing.map((question) => question.finnish),
    batches: createBatchPlan(input, existing, blueprint),
  };
}

async function generateBatch(
  input: GenerateTaxiExamInput,
  sectionId: (typeof TAXI_EXAM_SECTIONS)[number]["id"],
  batchCount: number,
  avoid: string[],
  objectives: string[],
): Promise<TaxiExamQuestion[]> {
  const section = TAXI_EXAM_SECTIONS.find((item) => item.id === sectionId)!;
  const completion = await createLLMClient().chat.completions.create({
    model: input.model,
    response_format: { type: "json_object" },
    temperature: input.difficulty === "hard" ? 0.5 : 0.3,
    max_tokens: 10000,
    messages: [
      { role: "system", content: systemPrompt(input.difficulty) },
      { role: "user", content: userPrompt(input, section.title, batchCount, avoid.slice(0, 80), objectives) },
    ],
  });

  const content = completion.choices[0]?.message?.content;
  if (!content || completion.choices[0]?.finish_reason === "length") {
    throw new Error("The selected model did not finish this batch. Choose another model and try again.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content.replace(/```json\s*|```/g, "").trim());
  } catch {
    throw new Error("The model returned invalid JSON. Choose another model and try again.");
  }

  return shapeGeneratedBatch(sectionId, batchCount, parsed);
}

function cosineSimilarity(left: number[], right: number[]) {
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftMagnitude += left[index] * left[index];
    rightMagnitude += right[index] * right[index];
  }
  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}

async function createEmbeddings(texts: string[]): Promise<number[][] | null> {
  if (!env.OPENROUTER_API_KEY || texts.length === 0) return null;
  try {
    const vectors: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += 100) {
      const batch = texts.slice(offset, offset + 100);
      const response = await fetch("https://openrouter.ai/api/v1/embeddings", {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "openai/text-embedding-3-small", input: batch }),
      });
      if (!response.ok) return null;
      const payload = await response.json() as { data?: { embedding?: number[] }[] };
      if (!payload.data || payload.data.length !== batch.length || payload.data.some((item) => !item.embedding)) return null;
      vectors.push(...payload.data.map((item) => item.embedding!));
    }
    return vectors;
  } catch {
    return null;
  }
}

async function findDuplicateWarnings(questions: TaxiExamQuestion[], existing: ExistingQuestion[], useSemanticCheck = true) {
  const oldByHash = new Map(existing.map((question) => [
    createHash("sha256").update(`${question.topic}:${normalizeStem(question.finnish)}`).digest("hex"),
    question,
  ]));
  const newByHash = new Map<string, TaxiExamQuestion>();
  const warnings: TaxiExamDuplicateWarning[] = [];

  for (const question of questions) {
    const hash = stemHash(question);
    const oldMatch = oldByHash.get(hash);
    const intraMatch = newByHash.get(hash);
    const exactMatch = oldMatch ?? intraMatch;
    if (exactMatch) {
      warnings.push({
        questionId: question.id,
        matchQuestion: exactMatch.finnish,
        matchSetTitle: "setTitle" in exactMatch ? exactMatch.setTitle : "this draft",
        similarity: 1,
        kind: "exact",
      });
    }
    newByHash.set(hash, question);
  }

  const uniqueExisting = existing.slice(-200);
  const inputQuestions = questions.map((question) => ({
    topic: question.topic,
    text: `${question.topic}. ${question.finnish}\n${question.english}\n${question.learningObjective}`,
  }));
  const existingTexts = uniqueExisting.map((question) => ({
    topic: question.topic,
    text: `${question.topic}. ${question.finnish}\n${question.english}\n${question.learningObjective}`,
    question,
  }));
  const vectors = useSemanticCheck
    ? await createEmbeddings([...inputQuestions.map((item) => item.text), ...existingTexts.map((item) => item.text)])
    : null;

  if (vectors) {
    const newVectors = vectors.slice(0, questions.length);
    const oldVectors = vectors.slice(questions.length);
    for (let index = 0; index < questions.length; index += 1) {
      let best: { score: number; existing: ExistingQuestion } | null = null;
      for (let oldIndex = 0; oldIndex < uniqueExisting.length; oldIndex += 1) {
        if (uniqueExisting[oldIndex].topic !== questions[index].topic) continue;
        const score = cosineSimilarity(newVectors[index], oldVectors[oldIndex]);
        if (score >= 0.88 && (!best || score > best.score)) best = { score, existing: uniqueExisting[oldIndex] };
      }
      for (let previous = 0; previous < index; previous += 1) {
        if (questions[previous].topic !== questions[index].topic) continue;
        const score = cosineSimilarity(newVectors[index], newVectors[previous]);
        if (score >= 0.88 && (!best || score > best.score)) {
          best = { score, existing: { ...questions[previous], setTitle: "this draft" } };
        }
      }
      if (best && !warnings.some((warning) => warning.questionId === questions[index].id && warning.kind === "exact")) {
        warnings.push({
          questionId: questions[index].id,
          matchQuestion: best.existing.finnish,
          matchSetTitle: best.existing.setTitle,
          similarity: Math.round(best.score * 1000) / 1000,
          kind: "possible",
        });
      }
    }
  }

  return { warnings, semanticChecked: vectors !== null };
}

export async function finalizeLocalTaxiExamSet(
  input: GenerateTaxiExamInput,
  batches: { sectionId: TaxiExamQuestion["topic"]; questions: unknown }[],
  existing: ExistingQuestion[],
  blueprint?: TaxiExamQuestion[],
) {
  const expected = createBatchPlan(input, existing, blueprint);
  if (batches.length !== expected.length) {
    throw new Error("The locally generated question set is incomplete. Please try again.");
  }

  const questions: TaxiExamQuestion[] = [];
  for (const [index, task] of expected.entries()) {
    const batch = batches[index];
    if (batch.sectionId !== task.sectionId) {
      throw new Error("The locally generated question sections do not match the requested exam.");
    }
    const generated = shapeGeneratedBatch(task.sectionId, task.batchCount, { questions: batch.questions });
    const usedStems = new Set([...existing, ...questions].map((question) => normalizeStem(question.finnish)));
    const batchStems = new Set<string>();
    if (generated.some((question) => {
      const stem = normalizeStem(question.finnish);
      if (usedStems.has(stem) || batchStems.has(stem)) return true;
      batchStems.add(stem);
      return false;
    })) {
      throw new Error("Ollama generated an exact repeat. Please generate the set again.");
    }
    questions.push(...generated);
  }

  const { warnings: duplicateWarnings, semanticChecked } = await findDuplicateWarnings(questions, existing, false);
  return {
    title: `Taxi practice · ${input.questionCount} questions`,
    difficulty: input.difficulty,
    provider: "ollama" as const,
    model: input.model,
    questionCount: input.questionCount,
    customPrompt: input.customPrompt,
    questions,
    duplicateWarnings,
    semanticDuplicateCheck: semanticChecked,
  };
}

export async function generateTaxiExamSet(
  input: GenerateTaxiExamInput,
  onProgress: (progress: { completedQuestions: number; totalQuestions: number; completedBatches: number; totalBatches: number }) => void,
  existingQuestions: ExistingQuestion[],
  blueprint?: TaxiExamQuestion[],
) {
  const counts = blueprint
    ? Object.fromEntries(TAXI_EXAM_SECTIONS.map((section) => [section.id, blueprint.filter((question) => question.topic === section.id).length])) as Record<TaxiExamSectionId, number>
    : allocateTaxiSectionCounts(input.questionCount);
  const totalBatches = TAXI_EXAM_SECTIONS.reduce((sum, section) => sum + Math.ceil(counts[section.id] / 5), 0);
  const questions: TaxiExamQuestion[] = [];
  let completedBatches = 0;

  for (const section of TAXI_EXAM_SECTIONS) {
    let remaining = counts[section.id];
    let sectionGenerated = 0;
    const objectives = blueprint?.filter((question) => question.topic === section.id).map((question) => question.learningObjective) ?? [];
    while (remaining > 0) {
      const batchCount = Math.min(remaining, 5);
      const avoid = [
        ...existingQuestions.filter((question) => question.topic === section.id).map((question) => question.finnish),
        ...existingQuestions.filter((question) => question.topic !== section.id).map((question) => question.finnish),
        ...questions.map((question) => question.finnish),
      ];
      const batchObjectives = objectives.slice(sectionGenerated, sectionGenerated + batchCount);
      let batch = await generateBatch(input, section.id, batchCount, avoid.slice(0, 80), batchObjectives);
      const usedStems = new Set([...existingQuestions, ...questions].map((question) => normalizeStem(question.finnish)));
      const batchStems = new Set<string>();
      const exactRepeats = batch.filter((question) => {
        const stem = normalizeStem(question.finnish);
        if (usedStems.has(stem) || batchStems.has(stem)) return true;
        batchStems.add(stem);
        return false;
      });
      if (exactRepeats.length) {
        const retryAvoid = [...exactRepeats.map((question) => question.finnish), ...avoid, ...batch.map((question) => question.finnish)].slice(0, 120);
        batch = await generateBatch(input, section.id, batchCount, retryAvoid, batchObjectives);
        const retryStems = new Set<string>();
        if (batch.some((question) => {
          const stem = normalizeStem(question.finnish);
          if (usedStems.has(stem) || retryStems.has(stem)) return true;
          retryStems.add(stem);
          return false;
        })) {
          throw new Error("An exact repeat remained after retrying. Discard and generate a fresh draft.");
        }
      }
      questions.push(...batch);
      remaining -= batchCount;
      sectionGenerated += batchCount;
      completedBatches += 1;
      onProgress({ completedQuestions: questions.length, totalQuestions: input.questionCount, completedBatches, totalBatches });
    }
  }

  const { warnings: duplicateWarnings, semanticChecked } = await findDuplicateWarnings(questions, existingQuestions);
  return {
    title: `Taxi practice · ${input.questionCount} questions`,
    difficulty: input.difficulty,
    provider: input.provider,
    model: input.model,
    questionCount: input.questionCount,
    customPrompt: input.customPrompt,
    questions,
    duplicateWarnings,
    semanticDuplicateCheck: semanticChecked,
  };
}
