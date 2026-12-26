import { z } from "zod"
import { DIFFICULTY_VALUES, MAX_SCENARIO_PAGES, MIN_SCENARIO_PAGES } from "../lectures/scenarios.js"

export const updateTutorialSchema = z.object({
  content: z.string().min(1).max(100000),
})

export const regenerateTutorialSchema = z.object({
  difficulty: z.enum(DIFFICULTY_VALUES).optional(),
  guidance: z.string().trim().max(1000).optional(),
  pages: z.number().int().min(MIN_SCENARIO_PAGES).max(MAX_SCENARIO_PAGES).optional(),
  scenarioDescription: z.string().trim().max(2000).optional(),
})

export type RegenerateTutorialInput = z.infer<typeof regenerateTutorialSchema>
