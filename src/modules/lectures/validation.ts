import { z } from "zod"
import { MAX_UPLOAD_MB_CEILING, MB } from "../../core/limits/activities.js"
import {
  CUSTOM_SCENARIO,
  DEFAULT_DIFFICULTY,
  DIFFICULTY_VALUES,
  MAX_SCENARIO_PAGES,
  MIN_SCENARIO_PAGES,
  SCENARIO_VALUES,
} from "./scenarios.js"

export const ALLOWED_CONTENT_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  // Plain text and Markdown. The browser reports an inconsistent type for .md — often
  // empty — so the upload dialog maps extension to type itself and sends one of these.
  "text/plain",
  "text/markdown",
])

/**
 * The absolute ceiling on one upload, in bytes.
 *
 * Not the limit a user meets: that is `uploadCapMbFor`, which an admin sets and may
 * override per person. This is the bound on *that* setting, so the two cannot disagree —
 * it is the same `MAX_UPLOAD_MB_CEILING` the admin field is capped at, and it exists
 * because the extraction pipeline holds the whole file in memory.
 */
export const MAX_FILE_SIZE = MAX_UPLOAD_MB_CEILING * MB

/**
 * Flat with a superRefine rather than a discriminated union: `source` carries a default
 * so that the existing upload clients, which post only `{ name }`, keep working
 * unchanged. The scenario fields are then required only on the scenario branch.
 */
export const createLectureSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    source: z.enum(["upload", "scenario"]).default("upload"),
    // Applies to both sources: an upload's tutorial is generated too.
    difficulty: z.enum(DIFFICULTY_VALUES).default(DEFAULT_DIFFICULTY),
    isDefault: z.boolean().default(false),
    scenario: z.string().optional(),
    scenarioDescription: z.string().trim().max(2000).optional(),
    pages: z.number().int().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.source !== "scenario") return

    if (!input.scenario || !SCENARIO_VALUES.includes(input.scenario)) {
      ctx.addIssue({
        code: "custom",
        path: ["scenario"],
        message: "Choose a scenario for this lecture.",
      })
    }
    if (input.scenario === CUSTOM_SCENARIO && !input.scenarioDescription) {
      ctx.addIssue({
        code: "custom",
        path: ["scenarioDescription"],
        message: "Describe the scenario you want to practise.",
      })
    }
    if (
      input.pages === undefined ||
      input.pages < MIN_SCENARIO_PAGES ||
      input.pages > MAX_SCENARIO_PAGES
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["pages"],
        message: `Choose between ${MIN_SCENARIO_PAGES} and ${MAX_SCENARIO_PAGES} pages.`,
      })
    }
  })

export type CreateLectureInput = z.infer<typeof createLectureSchema>

export const signUploadSchema = z.object({
  originalName: z.string().min(1).max(255),
  size: z.number().int().positive().max(MAX_FILE_SIZE),
  contentType: z.string().refine((t) => ALLOWED_CONTENT_TYPES.has(t), {
    message: "Unsupported file type",
  }),
  pageCount: z.number().int().min(0),
})

export const confirmUploadSchema = z.object({
  fileId: z.uuid(),
})
