/**
 * DB-backed LLM catalogue: the model list an admin maintains at runtime.
 *
 * This file is deliberately separate from `models.ts`, which must stay free of any
 * database import. `modules/taxi-exam/validators` imports `models.ts`, and the MCP
 * server imports those validators while running with no DATABASE_URL — pulling `db`
 * into that chain would make `core/config.ts` throw at import time and the MCP
 * server would not start.
 *
 * Where a model may be used is **derived from its capabilities**, never typed in:
 * each task has a requirement (see TASK_REQUIREMENTS), and an admin can only opt a
 * capable model *out* of a task via `disabledFor`.
 *
 * Queries sort by `sortOrder` then `value`: the seeded rows share one `createdAt`,
 * so ordering by that would tie and return rows arbitrarily.
 */
import { asc } from "drizzle-orm"
import { db } from "../database/index.js"
import { llmModels } from "../database/schema.js"
import { LLMError } from "./client.js"
import { API_KEY_ENV_PATTERN, LLM_TASKS, type LlmApplication, type LlmTask } from "./models.js"

export type LlmModel = typeof llmModels.$inferSelect
export type { LlmApplication, LlmTask } from "./models.js"
export type ProbeVerdict = "pass" | "fail" | "inconclusive"

/**
 * Whether a capability counts. A probe "pass" proves it and a "fail" disproves it.
 * Until a probe has run — or when it was "inconclusive" — the provider's declared
 * claim is trusted, so an unverified model keeps working where its claim fits.
 */
function capable(declared: boolean, probed: string | null): boolean {
  if (probed === "pass") return true
  if (probed === "fail") return false
  return declared
}

/** Streaming has no declared column: assumed until a probe disproves it. */
function streams(model: LlmModel): boolean {
  return model.probedStreaming !== "fail"
}

/** What each task needs from a model. */
const TASK_REQUIREMENTS: Record<LlmTask, (model: LlmModel) => boolean> = {
  tutorial: streams,
  evaluation: streams,
  chatbot: streams,
  // Generation sends a json_schema response_format; a model that failed the measured
  // baseline is excluded however capable its parameters look (openrouter/free: 2/10).
  "taxi-exam": (model) =>
    capable(model.declaredStructuredOutputs, model.probedStructuredOutputs) &&
    model.taxiExamBaseline !== "failed",
  /**
   * Translating a lesson needs JSON-schema output, and nothing more.
   *
   * It is its own task rather than a reuse of `taxi-exam` so that translation can be
   * pointed at a different model from question generation — which is the whole point of
   * `app_settings.translateModel` — without inheriting a baseline that measures something
   * else. No `taxiExamBaseline` check for that reason: that baseline scores question
   * generation against the Finnish legal corpus and says nothing about translating prose.
   *
   * **A reasoning model is allowed here, deliberately.** This requirement briefly also
   * demanded `declaredReasoning === false`, because translating is mechanical and the
   * measured cost of a thinking model doing it was 11 reasoning tokens per 1 of answer
   * (see `tutorials/translation.service.ts`). That was reverted on 2026-12-09: no free
   * OpenRouter model is both non-reasoning and JSON-schema capable, so the rule left the
   * pool empty and translation impossible. The reasoning cost is real but it is a cost,
   * not a fault — and `llm_models.declaredReasoning` still records which models pay it,
   * so the choice stays visible in the Models dialog.
   */
  translation: (model) => capable(model.declaredStructuredOutputs, model.probedStructuredOutputs),
  vision: (model) => capable(model.declaredVision, model.probedVision),
}

/** Tasks the model is able to do, before the admin's opt-outs. TTS models do no chat tasks. */
export function capableTasks(model: LlmModel): LlmTask[] {
  if (model.application !== "text-vision") return []
  return LLM_TASKS.filter((task) => TASK_REQUIREMENTS[task](model))
}

function isEligible(model: LlmModel, task: LlmTask): boolean {
  // Same guard as `capableTasks`: a speech model does no text task. It was missing here,
  // so three `audio-tts` models sat in every text fallback chain and each one failed with
  // "returned nothing" before a real model was reached — noise the student saw verbatim.
  if (model.application !== "text-vision") return false
  return TASK_REQUIREMENTS[task](model) && !model.disabledFor.includes(task)
}

/**
 * Whether a role may be *offered* this model.
 *
 * Separate from `isEligible`, which is about capability: a locked model stays eligible
 * and keeps serving every fallback chain the app drives itself. This only governs what a
 * person is shown and allowed to save.
 *
 * **Only `pro` is restricted.** An admin may choose anything, and a plain `user` chooses
 * nothing at all — their models are whatever an admin set for the public tier, which must
 * not silently fall back just because that model is locked away from Pro pickers.
 */
export function offeredTo(model: { proLocked: boolean }, role: string | null | undefined): boolean {
  return role !== "pro" || !model.proLocked
}

/** Capable of the task, not opted out of it, and offerable to this role. */
export async function isModelOfferedFor(
  value: string,
  task: LlmTask,
  role: string | null | undefined,
): Promise<boolean> {
  const model = await findModel(value)
  return model !== null && isEligible(model, task) && offeredTo(model, role)
}

/**
 * Free models are tried first so a fallback chain spends nothing it need not.
 * Uses the declared pricing when known, else the `:free` naming rule.
 */
function isFreeModel(model: LlmModel): boolean {
  if (model.pricingIn !== null && model.pricingOut !== null) {
    return Number(model.pricingIn) === 0 && Number(model.pricingOut) === 0
  }
  return model.value.includes(":free") || model.value === "openrouter/free"
}

/**
 * Tasks whose fallback chain puts free models first.
 *
 * Inherited exactly from the old hardcoded lists, which were not uniform:
 * tutorials and evaluation were free-first, while chat and taxi-exam kept
 * declaration order, so the paid `openai/gpt-4o-mini` led both. Preserved so the
 * refactor changed no behaviour; change it deliberately, or via `sortOrder`.
 */
const FREE_FIRST_TASKS: LlmTask[] = ["tutorial", "evaluation"]

/**
 * The catalogue in memory.
 *
 * Every read in this file funnels through `listModels`, and `apiKeyFor` runs on **every
 * model call**, so an uncached catalogue puts a database round trip on the hot path of an
 * app whose whole queue design exists to keep Postgres asleep. That is the reasoning
 * `core/runtime-flags.ts` already states for the settings row; this is the same move for
 * the model rows.
 *
 * **Cleared on write, not waited out.** Every `llm_models` write calls
 * `forgetModelCatalogue()`, so an admin's change is visible on their next request rather
 * than after a delay. The hour is only a backstop for a write this process never saw —
 * `db:studio`, `db:seed`, or a script. It assumes **one engine instance**, as the rate
 * limiter's `windows` map and the in-process queue already do; with a second instance an
 * outside edit reaches it up to an hour late.
 *
 * **Rows are shared, not copied.** No caller mutates one today — every one destructures,
 * maps or filters — so a defensive copy would cost memory for nothing. A caller that
 * wants to sort rows or edit a field must copy first.
 */
const CACHE_MS = 60 * 60 * 1000
let cached: { models: LlmModel[]; at: number } | null = null

/**
 * Bumped by every clear.
 *
 * A read that began before a write must not store its now-stale rows after it: with an
 * hour-long window that entry would outlive the change it missed, which is the one way a
 * long cache turns a saved edit into a silently ignored one.
 */
let generation = 0

/** Drop the cached rows. Call after **every** `llm_models` write. */
export function forgetModelCatalogue(): void {
  cached = null
  generation += 1
}

/** Every model in the catalogue, in fallback-chain order. */
export async function listModels(): Promise<LlmModel[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.models

  const readAt = generation
  const models = await db
    .select()
    .from(llmModels)
    .orderBy(asc(llmModels.sortOrder), asc(llmModels.value))

  // Stored only on a clean read: a failed query throws, as it did before, and a write
  // that landed mid-query leaves these rows unstored rather than cached as fresh.
  if (generation === readAt) cached = { models, at: Date.now() }
  return models
}

/** The models able to do one task and not opted out of it, in fallback-chain order. */
export async function getModelsForTask(task: LlmTask): Promise<LlmModel[]> {
  const rows = (await listModels()).filter((model) => isEligible(model, task))
  if (!FREE_FIRST_TASKS.includes(task)) return rows
  return [...rows.filter(isFreeModel), ...rows.filter((row) => !isFreeModel(row))]
}

/** Model ids for one task. A query, not a constant: callers must await it. */
export async function getModelList(task: LlmTask): Promise<string[]> {
  return (await getModelsForTask(task)).map((model) => model.value)
}

/** All models of a given application, in catalogue order. */
export async function getModelsForApplication(application: LlmApplication): Promise<LlmModel[]> {
  return (await listModels()).filter((model) => model.application === application)
}

/**
 * Chat models that can drive a tool loop.
 *
 * Uses the same `capable` rule as every other capability: a passed probe proves it, a
 * failed probe disqualifies, and otherwise the provider's declaration is trusted. An
 * earlier version demanded a passed probe here, because a model that advertises `tools`
 * and then answers in prose makes the loop do nothing. That cost more than it saved: no
 * seeded model has ever been probed, so the chatbot silently had no tools at all until
 * an admin verified a model by hand. The failure it guarded against is mild — the loop
 * sees no tool calls, breaks, and answers in prose, which is what it would have done
 * anyway — while the cost was the whole feature being dark.
 */
export async function getToolCallingChatModels(): Promise<string[]> {
  const rows = await getModelsForTask("chatbot")
  return rows
    .filter((model) => capable(model.declaredToolCalling, model.probedToolCalling))
    .map((model) => model.value)
}

/**
 * One model by its id.
 *
 * Reads the same cached rows as everything else rather than querying for one: `apiKeyFor`
 * calls this on every model call, and `value` is unique, so the lookup is a scan of a few
 * dozen rows already in memory.
 */
export async function findModel(value: string): Promise<LlmModel | null> {
  return (await listModels()).find((model) => model.value === value) ?? null
}

/** True when the model exists, is capable of the task, and is not opted out of it. */
export async function isModelEnabledFor(value: string, task: LlmTask): Promise<boolean> {
  const model = await findModel(value)
  return model !== null && isEligible(model, task)
}

/**
 * Why a model cannot be used for taxi-exam generation, or null if it can.
 * Policy lives here rather than in a zod refine, because only a query knows it.
 */
export async function taxiExamModelRejection(value: string): Promise<string | null> {
  const allowed = await getModelsForTask("taxi-exam")
  if (allowed.some((model) => model.value === value)) return null

  const names = allowed.map((model) => model.value).join(", ")
  const known = await findModel(value)
  if (known?.taxiExamBaseline === "failed") {
    return `${known.label} failed the taxi-exam generation baseline and is not offered. Pick one of: ${names}.`
  }
  if (known) {
    return `${known.label} is not available for taxi-exam generation, which needs JSON-schema output. Pick one of: ${names}.`
  }
  return `"${value}" is not an allowed taxi-exam model. Pick one of: ${names}.`
}

/**
 * The API key to call this model with: the value of its `apiKeyEnv` variable.
 * Models outside the catalogue (e.g. a fallback id) use OPENROUTER_API_KEY.
 * A missing key throws instead of silently falling back to another account's key.
 */
export async function apiKeyFor(value: string): Promise<string> {
  const name = (await findModel(value))?.apiKeyEnv ?? "OPENROUTER_API_KEY"
  const key = API_KEY_ENV_PATTERN.test(name) ? process.env[name] : undefined
  if (!key) {
    throw new LLMError(`${name} is not set, so ${value} cannot be called.`, "LLM_NOT_CONFIGURED")
  }
  return key
}
