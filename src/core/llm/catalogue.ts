import { asc } from "drizzle-orm"
import { db } from "../database/index.js"
import { llmModels } from "../database/schema.js"
import { LLMError } from "./client.js"
import { API_KEY_ENV_PATTERN, LLM_TASKS, type LlmApplication, type LlmTask } from "./models.js"

export type LlmModel = typeof llmModels.$inferSelect
export type { LlmApplication, LlmTask } from "./models.js"
export type ProbeVerdict = "pass" | "fail" | "inconclusive"

function capable(declared: boolean, probed: string | null): boolean {
  if (probed === "pass") return true
  if (probed === "fail") return false
  return declared
}

function streams(model: LlmModel): boolean {
  return model.probedStreaming !== "fail"
}

const TASK_REQUIREMENTS: Record<LlmTask, (model: LlmModel) => boolean> = {
  tutorial: streams,
  evaluation: streams,
  chatbot: streams,
  "taxi-exam": (model) =>
    capable(model.declaredStructuredOutputs, model.probedStructuredOutputs) &&
    model.taxiExamBaseline !== "failed",
  translation: (model) => capable(model.declaredStructuredOutputs, model.probedStructuredOutputs),
  vision: (model) => capable(model.declaredVision, model.probedVision),
}

export function capableTasks(model: LlmModel): LlmTask[] {
  if (model.application !== "text-vision") return []
  return LLM_TASKS.filter((task) => TASK_REQUIREMENTS[task](model))
}

function isEligible(model: LlmModel, task: LlmTask): boolean {
  if (model.application !== "text-vision") return false
  return TASK_REQUIREMENTS[task](model) && !model.disabledFor.includes(task)
}

export type ModelLocks = { proLocked: boolean; userLocked: boolean }

export function offeredTo(model: ModelLocks, role: string | null | undefined): boolean {
  if (role === "admin") return true
  return role === "pro" ? !model.proLocked : !model.userLocked
}

export async function isModelOfferedFor(
  value: string,
  task: LlmTask,
  role: string | null | undefined,
): Promise<boolean> {
  const model = await findModel(value)
  return model !== null && isEligible(model, task) && offeredTo(model, role)
}

function isFreeModel(model: LlmModel): boolean {
  if (model.pricingIn !== null && model.pricingOut !== null) {
    return Number(model.pricingIn) === 0 && Number(model.pricingOut) === 0
  }
  return model.value.includes(":free") || model.value === "openrouter/free"
}

const FREE_FIRST_TASKS: LlmTask[] = ["tutorial", "evaluation"]

const CACHE_MS = 60 * 60 * 1000
let cached: { models: LlmModel[]; at: number } | null = null

let generation = 0

export function forgetModelCatalogue(): void {
  cached = null
  generation += 1
}

export async function listModels(): Promise<LlmModel[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.models

  const readAt = generation
  const models = await db
    .select()
    .from(llmModels)
    .orderBy(asc(llmModels.sortOrder), asc(llmModels.value))

  if (generation === readAt) cached = { models, at: Date.now() }
  return models
}

export async function getModelsForTask(task: LlmTask): Promise<LlmModel[]> {
  const rows = (await listModels()).filter((model) => isEligible(model, task))
  if (!FREE_FIRST_TASKS.includes(task)) return rows
  return [...rows.filter(isFreeModel), ...rows.filter((row) => !isFreeModel(row))]
}

export async function getModelList(task: LlmTask): Promise<string[]> {
  return (await getModelsForTask(task)).map((model) => model.value)
}

export async function getModelsForApplication(application: LlmApplication): Promise<LlmModel[]> {
  return (await listModels()).filter((model) => model.application === application)
}

export async function getToolCallingChatModels(): Promise<string[]> {
  const rows = await getModelsForTask("chatbot")
  return rows
    .filter((model) => capable(model.declaredToolCalling, model.probedToolCalling))
    .map((model) => model.value)
}

export async function findModel(value: string): Promise<LlmModel | null> {
  return (await listModels()).find((model) => model.value === value) ?? null
}

export async function isModelEnabledFor(value: string, task: LlmTask): Promise<boolean> {
  const model = await findModel(value)
  return model !== null && isEligible(model, task)
}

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

export async function apiKeyFor(value: string): Promise<string> {
  const name = (await findModel(value))?.apiKeyEnv ?? "OPENROUTER_API_KEY"
  const key = API_KEY_ENV_PATTERN.test(name) ? process.env[name] : undefined
  if (!key) {
    throw new LLMError(`${name} is not set, so ${value} cannot be called.`, "LLM_NOT_CONFIGURED")
  }
  return key
}
