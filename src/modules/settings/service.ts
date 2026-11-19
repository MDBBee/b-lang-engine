import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { appSettings } from "../../core/database/schema.js"
import { isModelEnabledFor } from "../../core/llm/catalogue.js"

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

export async function getUserSettings(userId: string) {
  const [settings] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.userId, userId))
    .limit(1)

  // Return defaults if no settings exist
  return settings || {
    userId,
    defaultProvider: "openrouter",
    defaultModel: "openrouter/free",
  }
}

export async function updateUserSettings(
  userId: string,
  defaultProvider: string,
  defaultModel: string
) {
  // Ollama model names are the user's own, so only the cloud catalogue is checked.
  if (defaultProvider === "openrouter" && !(await isModelEnabledFor(defaultModel, "chatbot"))) {
    throw new SettingsError("Choose a supported chat model", "UNSUPPORTED_MODEL")
  }

  const [row] = await db
    .insert(appSettings)
    .values({ userId, defaultProvider, defaultModel })
    .onConflictDoUpdate({
      target: appSettings.userId,
      set: { defaultProvider, defaultModel, updatedAt: new Date() },
    })
    .returning()

  return row
}
