import { MAX_ALL_SECTION_QUESTIONS, TAXI_EXAM_SECTIONS, type TaxiExamQuestion, type TaxiExamSectionId } from "../questions.js";

export type TaxiExamGenerationSelection = "all" | TaxiExamSectionId;
export type TaxiExamSectionCounts = Record<TaxiExamSectionId, number>;

export function allocateSectionCounts(
  questionCount: number,
  selection: TaxiExamGenerationSelection,
  blueprint?: TaxiExamQuestion[],
): TaxiExamSectionCounts {
  return Object.fromEntries(TAXI_EXAM_SECTIONS.map((section) => [
    section.id,
    blueprint
      ? blueprint.filter((question) => question.topic === section.id).length
      : (selection === "all" || selection === section.id) ? questionCount : 0,
  ])) as TaxiExamSectionCounts;
}

export function countPlannedQuestions(counts: TaxiExamSectionCounts) {
  return Object.values(counts).reduce((total, count) => total + count, 0);
}

/**
 * Split a total across weighted parts with the largest-remainder method, so the
 * result always adds up to the total.
 */
export function allocateByWeights(total: number, weights: number[]): number[] {
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0 || weightSum <= 0) return weights.map(() => 0);

  const exact = weights.map((weight) => (total * weight) / weightSum);
  const counts = exact.map(Math.floor);
  let remainder = total - counts.reduce((sum, count) => sum + count, 0);

  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((left, right) => right.fraction - left.fraction);

  for (const { index } of order) {
    if (remainder <= 0) break;
    counts[index] += 1;
    remainder -= 1;
  }
  return counts;
}

/**
 * Section counts for an exam. Without manual counts the official exam weights
 * (15/15/10/10/10) decide the split.
 */
export function resolveSectionCounts(
  total: number,
  manual?: Partial<Record<TaxiExamSectionId, number>>,
): TaxiExamSectionCounts {
  if (manual) {
    return Object.fromEntries(TAXI_EXAM_SECTIONS.map((section) => [
      section.id,
      manual[section.id] ?? 0,
    ])) as TaxiExamSectionCounts;
  }
  const counts = allocateByWeights(total, TAXI_EXAM_SECTIONS.map((section) => section.examQuestions));
  return Object.fromEntries(TAXI_EXAM_SECTIONS.map((section, index) => [
    section.id,
    counts[index],
  ])) as TaxiExamSectionCounts;
}

export function getGenerationSettingsFromBlueprint(blueprint: TaxiExamQuestion[]) {
  const counts = allocateSectionCounts(0, "all", blueprint);
  const activeSections = TAXI_EXAM_SECTIONS.filter((section) => counts[section.id] > 0);
  const selection: TaxiExamGenerationSelection = activeSections.length === 1 ? activeSections[0].id : "all";
  const largestSectionCount = Math.max(1, ...Object.values(counts));

  return {
    sectionId: selection,
    questionCount: selection === "all" ? Math.min(largestSectionCount, MAX_ALL_SECTION_QUESTIONS) : largestSectionCount,
  };
}
