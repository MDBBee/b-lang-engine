import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { appSettings, user } from "../../core/database/schema.js"
import { getModelList, isModelEnabledFor } from "../../core/llm/catalogue.js"
import type { LlmTask } from "../../core/llm/models.js"
import type { UpdateSettingsInput } from "./validation.js"

export class SettingsError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400
  ) {
    super(message)
    this.name = "SettingsError"
  }
}

export const CHAT_TASK: LlmTask = "chatbot"
export const GENERATE_TASK: LlmTask = "taxi-exam"

export const ADMIN_TIER_ID = "__admin_tier__"
export const PUBLIC_TIER_ID = "__public_tier__"

async function catalogueDefault(task: LlmTask): Promise<string> {
  const [first] = await getModelList(task)
  return first ?? ""
}

async function usable(provider: string, model: string, task: LlmTask): Promise<boolean> {
  if (!model) return false
  return provider === "ollama" || (await isModelEnabledFor(model, task))
}

async function userRole(userId: string): Promise<string> {
  const [row] = await db.select({ role: user.role }).from(user).where(eq(user.id, userId)).limit(1)
  return row?.role ?? "user"
}

function tierIdForRole(role: string): string {
  return role === "admin" ? ADMIN_TIER_ID : PUBLIC_TIER_ID
}

export async function getUserSettings(userId: string) {
  const tierId = tierIdForRole(await userRole(userId))
  const [settings] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.userId, tierId))
    .limit(1)

  if (!settings) {
    return {
      userId,
      defaultProvider: "openrouter",
      defaultModel: await catalogueDefault(CHAT_TASK),
      generateProvider: "openrouter",
      generateModel: await catalogueDefault(GENERATE_TASK),
    }
  }

  const savedGenerateModel = settings.generateModel ?? ""

  return {
    ...settings,
    defaultModel: (await usable(settings.defaultProvider, settings.defaultModel, CHAT_TASK))
      ? settings.defaultModel
      : await catalogueDefault(CHAT_TASK),
    generateModel: (await usable(settings.generateProvider, savedGenerateModel, GENERATE_TASK))
      ? savedGenerateModel
      : await catalogueDefault(GENERATE_TASK),
  }
}

export async function getModelPlacement() {
  const [adminRow] = await db.select().from(appSettings).where(eq(appSettings.userId, ADMIN_TIER_ID)).limit(1)
  const [publicRow] = await db.select().from(appSettings).where(eq(appSettings.userId, PUBLIC_TIER_ID)).limit(1)

  async function toProfile(row: typeof adminRow) {
    if (!row) {
      return {
        defaultProvider: "openrouter",
        defaultModel: await catalogueDefault(CHAT_TASK),
        generateProvider: "openrouter",
        generateModel: await catalogueDefault(GENERATE_TASK),
      }
    }
    const savedGenerateModel = row.generateModel ?? ""
    return {
      defaultProvider: row.defaultProvider,
      defaultModel: (await usable(row.defaultProvider, row.defaultModel, CHAT_TASK))
        ? row.defaultModel
        : await catalogueDefault(CHAT_TASK),
      generateProvider: row.generateProvider,
      generateModel: (await usable(row.generateProvider, savedGenerateModel, GENERATE_TASK))
        ? savedGenerateModel
        : await catalogueDefault(GENERATE_TASK),
    }
  }

  return { admin: await toProfile(adminRow), public: await toProfile(publicRow) }
}

export async function updateModelPlacement(input: {
  admin: UpdateSettingsInput
  public: UpdateSettingsInput
}) {
  async function write(tierId: string, data: UpdateSettingsInput) {
    if (data.defaultProvider === "openrouter" && !(await isModelEnabledFor(data.defaultModel, CHAT_TASK))) {
      throw new SettingsError("Choose a supported chat model", "UNSUPPORTED_MODEL")
    }
    if (data.generateProvider === "openrouter" && data.generateModel && !(await isModelEnabledFor(data.generateModel, GENERATE_TASK))) {
      throw new SettingsError("Choose a supported generation model", "UNSUPPORTED_GENERATE_MODEL")
    }
    const generatePair = {
      ...(data.generateProvider ? { generateProvider: data.generateProvider } : {}),
      ...(data.generateModel ? { generateModel: data.generateModel } : {}),
    }
    await db
      .insert(appSettings)
      .values({
        userId: tierId,
        defaultProvider: data.defaultProvider,
        defaultModel: data.defaultModel,
        ...generatePair,
      })
      .onConflictDoUpdate({
        target: appSettings.userId,
        set: {
          defaultProvider: data.defaultProvider,
          defaultModel: data.defaultModel,
          ...generatePair,
          updatedAt: new Date(),
        },
      })
  }
  await write(ADMIN_TIER_ID, input.admin)
  await write(PUBLIC_TIER_ID, input.public)
  return getModelPlacement()
}

export async function updateUserSettings(userId: string, input: UpdateSettingsInput) {
  const tierId = tierIdForRole(await userRole(userId))
  if (input.defaultProvider === "openrouter" && !(await isModelEnabledFor(input.defaultModel, CHAT_TASK))) {
    throw new SettingsError("Choose a supported chat model", "UNSUPPORTED_MODEL")
  }
  if (input.generateProvider === "openrouter" && input.generateModel && !(await isModelEnabledFor(input.generateModel, GENERATE_TASK))) {
    throw new SettingsError("Choose a supported generation model", "UNSUPPORTED_GENERATE_MODEL")
  }
  const generatePair = {
    ...(input.generateProvider ? { generateProvider: input.generateProvider } : {}),
    ...(input.generateModel ? { generateModel: input.generateModel } : {}),
  }
  const [row] = await db
    .insert(appSettings)
    .values({
      userId: tierId,
      defaultProvider: input.defaultProvider,
      defaultModel: input.defaultModel,
      ...generatePair,
    })
    .onConflictDoUpdate({
      target: appSettings.userId,
      set: {
        defaultProvider: input.defaultProvider,
        defaultModel: input.defaultModel,
        ...generatePair,
        updatedAt: new Date(),
      },
    })
    .returning()
  return row
}

export async function generationModels(userId: string, task: LlmTask): Promise<string[]> {
  const chain = await getModelList(task)
  const { generateModel } = await getUserSettings(userId)
  if (!generateModel || !chain.includes(generateModel)) return chain
  return [generateModel, ...chain.filter((model) => model !== generateModel)]
}