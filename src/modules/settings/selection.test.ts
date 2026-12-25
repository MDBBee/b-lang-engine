import { beforeEach, describe, expect, it, vi } from "vitest"
import { llmModels } from "../../core/database/schema.js"

const state = vi.hoisted(() => ({
  role: "user",
  models: [] as Record<string, unknown>[],
  rows: {} as Record<string, Record<string, unknown>>,
}))

vi.mock("../../core/database/index.js", () => ({
  db: {
    select: () => ({
      from: (table: unknown) =>
        table === llmModels
          ? { orderBy: async () => state.models }
          : { where: () => ({ limit: async () => [{ role: state.role }] }) },
    }),
    insert: () => ({
      values: (values: { userId: string }) => ({
        onConflictDoUpdate: async ({ set }: { set: Record<string, unknown> }) => {
          const kept = Object.entries(set).filter(([, value]) => value !== undefined)
          state.rows[values.userId] = { ...state.rows[values.userId], ...Object.fromEntries(kept) }
        },
      }),
    }),
  },
}))
vi.mock("../../core/settings-cache.js", () => ({
  cachedSettingsRow: async (id: string) => state.rows[id],
  forgetSettingsRows: () => {},
}))

const { forgetModelCatalogue } = await import("../../core/llm/catalogue.js")
const { getSttChoice, getUserSettings, savedChatModel, updateUserSettings } =
  await import("./service.js")

const model = (value: string, application: string, open: string[] = []) => ({
  value,
  application,
  declaredStructuredOutputs: true,
  disabledFor: [],
  proLocked: !open.includes("pro"),
  userLocked: !open.includes("user"),
})

const APP = {
  defaultProvider: "openrouter",
  defaultModel: "paid",
  generateProvider: "openrouter",
  generateModel: "paid",
  translateProvider: "openrouter",
  translateModel: "paid",
  ttsProvider: "openrouter",
  ttsModel: "voice",
  ttsVoice: "aino",
  ttsVoiceAlt: null,
  sttProvider: "device",
  sttModel: "browser",
}

beforeEach(() => {
  state.role = "user"
  state.models = [
    model("free", "text-vision", ["user", "pro"]),
    model("paid", "text-vision"),
    model("voice", "audio-tts"),
    model("ears", "audio-stt", ["pro"]),
  ]
  state.rows = { __admin_tier__: { ...APP } }
  forgetModelCatalogue()
})

describe("one model selection", () => {
  it("gives everyone the admin's selection, locked or not", async () => {
    expect(await getUserSettings("me")).toEqual({ userId: "me", ...APP })
  })

  it("does not send others to a runtime on the admin's machine", async () => {
    Object.assign(state.rows.__admin_tier__!, { defaultProvider: "ollama", defaultModel: "local" })
    expect(await getUserSettings("me")).toMatchObject({
      defaultProvider: "openrouter",
      defaultModel: "free",
    })
  })

  it("refuses a locked model and names the reason", async () => {
    state.rows.__admin_tier__!.defaultModel = "free"
    await expect(
      updateUserSettings("me", { ...APP, defaultProvider: "openrouter" } as never),
    ).rejects.toMatchObject({ code: "MODEL_LOCKED", status: 403 })
  })

  it("saves one choice beside locked models, which keep following the admin", async () => {
    await updateUserSettings("me", { ...APP, defaultModel: "free" } as never)
    state.rows.__admin_tier__!.generateModel = "free"
    expect(await getUserSettings("me")).toMatchObject({
      defaultModel: "free",
      generateModel: "free",
      ttsModel: "voice",
    })
    expect(state.rows.__admin_tier__!.defaultModel).toBe("paid")
  })

  it("falls back to the app's model when a choice is locked later", async () => {
    await updateUserSettings("me", { ...APP, defaultModel: "free" } as never)
    state.models[0]!.userLocked = true
    expect((await getUserSettings("me")).defaultModel).toBe("paid")
    expect(await savedChatModel("me", "user")).toBe("free")
  })

  it("applies the speech-to-text lock per account type", async () => {
    const input = { ...APP, sttProvider: "openrouter", sttModel: "ears" } as never
    await expect(updateUserSettings("me", input)).rejects.toMatchObject({ code: "MODEL_LOCKED" })
    state.role = "pro"
    await updateUserSettings("me", input)
    expect(await getSttChoice("me")).toEqual({ sttProvider: "openrouter", sttModel: "ears" })
  })

  it("keeps what a partial save by an admin did not mention", async () => {
    state.role = "admin"
    await updateUserSettings("boss", { defaultProvider: "openrouter", defaultModel: "free" })
    expect(state.rows.__admin_tier__).toMatchObject({ ...APP, defaultModel: "free" })
  })
})
