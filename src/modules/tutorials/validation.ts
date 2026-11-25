import { z } from "zod"
import {
  DIFFICULTY_VALUES,
  MAX_SCENARIO_PAGES,
  MIN_SCENARIO_PAGES,
} from "../lectures/scenarios.js"

export const updateTutorialSchema = z.object({
  content: z.string().min(1).max(100000),
})

export type UpdateTutorialInput = z.infer<typeof updateTutorialSchema>

/**
 * Options a student may change before regenerating a lesson. Every field is optional:
 * an omitted one keeps whatever the lecture already stores, which is what lets the
 * plain "generate" call post no body at all.
 *
 * `pages` and `scenarioDescription` only mean anything for a scenario lecture; the
 * service ignores them for an upload rather than rejecting them, so the same dialog
 * can post the same shape for both.
 */
export const regenerateTutorialSchema = z.object({
  difficulty: z.enum(DIFFICULTY_VALUES).optional(),
  /**
   * A free-text nudge for this one run — "more dialogue", "focus on the partitive".
   *
   * Not stored on the lecture: it steers a single generation rather than describing what
   * the lecture is, so the next regeneration starts from an empty box.
   */
  guidance: z.string().trim().max(1000).optional(),
  pages: z.number().int().min(MIN_SCENARIO_PAGES).max(MAX_SCENARIO_PAGES).optional(),
  scenarioDescription: z.string().trim().max(2000).optional(),
})

export type RegenerateTutorialInput = z.infer<typeof regenerateTutorialSchema>
