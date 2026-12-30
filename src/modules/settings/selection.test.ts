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
const { getSttChoice, getUserSettings, savedChatModel, tierDefaults } = await import("./service.js")
const { updateUserSettings } = await import("./update.service.js")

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
    model("free2", "text-vision", ["user", "pro"]),
    model("paid", "text-vision"),
    model("voice", "audio-tts"),
    model("voice-free", "audio-tts", ["user", "pro"]),
    model("ears", "audio-stt", ["pro"]),
  ]
  state.rows = { __admin_tier__: { ...APP } }
  forgetModelCatalogue()
})

describe("account defaults", () => {
  it("never hands an account a model locked for it", async () => {
    expect(await getUserSettings("me")).toMatchObject({
      defaultModel: "free",
      generateModel: "free",
      translateModel: "free",
      ttsModel: "voice-free",
    })
  })

  it("still gives the admin their own locked picks", async () => {
    state.role = "admin"
    expect(await getUserSettings("boss")).toMatchObject({
      defaultModel: "paid",
      generateModel: "paid",
      ttsModel: "voice",
    })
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

  it("saves one choice without touching the admin's row", async () => {
    const mine = await getUserSettings("me")
    await updateUserSettings("me", { ...mine, defaultModel: "free2" } as never)
    expect((await getUserSettings("me")).defaultModel).toBe("free2")
    expect(state.rows.__admin_tier__!.defaultModel).toBe("paid")
  })

  it("falls back to an allowed model when a saved choice is locked later", async () => {
    const mine = await getUserSettings("me")
    await updateUserSettings("me", { ...mine, defaultModel: "free2" } as never)
    state.models[1]!.userLocked = true
    expect((await getUserSettings("me")).defaultModel).toBe("free")
    expect(await savedChatModel("me", "user")).toBe("free2")
  })

  it("applies the speech-to-text lock per account type", async () => {
    const asUser = { ...(await getUserSettings("me")), sttProvider: "openrouter", sttModel: "ears" }
    await expect(updateUserSettings("me", asUser as never)).rejects.toMatchObject({
      code: "MODEL_LOCKED",
    })
    state.role = "pro"
    const asPro = { ...(await getUserSettings("me")), sttProvider: "openrouter", sttModel: "ears" }
    await updateUserSettings("me", asPro as never)
    expect(await getSttChoice("me")).toEqual({ sttProvider: "openrouter", sttModel: "ears" })
  })

  it("keeps what a partial save by an admin did not mention", async () => {
    state.role = "admin"
    await updateUserSettings("boss", { defaultProvider: "openrouter", defaultModel: "free" })
    expect(state.rows.__admin_tier__).toMatchObject({ ...APP, defaultModel: "free" })
  })
})

describe("stamping an account type", () => {
  it("gives each account type the model it was stamped with, not the last one shown", async () => {
    state.role = "admin"
    await updateUserSettings("boss", {
      defaultProvider: "openrouter",
      defaultModel: "paid",
      tiers: {
        user: { defaultProvider: "openrouter", defaultModel: "free" },
        pro: { defaultProvider: "openrouter", defaultModel: "free2" },
      },
    } as never)

    expect(state.rows.__admin_tier__!.defaultModel).toBe("paid")
    expect(state.rows.__user_tier__).toMatchObject({ defaultModel: "free" })
    expect(state.rows.__pro_tier__).toMatchObject({ defaultModel: "free2" })

    state.role = "user"
    expect((await getUserSettings("u")).defaultModel).toBe("free")
    state.role = "pro"
    expect((await getUserSettings("p")).defaultModel).toBe("free2")
  })

  it("leaves an unstamped type where it was when the admin moves on", async () => {
    state.role = "admin"
    await updateUserSettings("boss", {
      defaultProvider: "openrouter",
      defaultModel: "paid",
      tiers: { user: { defaultProvider: "openrouter", defaultModel: "free2" } },
    } as never)
    await updateUserSettings("boss", {
      defaultProvider: "openrouter",
      defaultModel: "free",
    } as never)

    state.role = "user"
    expect((await getUserSettings("u")).defaultModel).toBe("free2")
    state.role = "pro"
    expect((await getUserSettings("p")).defaultModel).toBe("free")
  })

  it("blanks a category the model is locked for instead of refusing the save", async () => {
    state.role = "admin"
    await updateUserSettings("boss", {
      defaultProvider: "openrouter",
      defaultModel: "paid",
      tiers: { user: { defaultProvider: "openrouter", defaultModel: "paid" } },
    } as never)
    expect(state.rows.__user_tier__).toMatchObject({ defaultModel: "" })

    state.role = "user"
    expect((await getUserSettings("u")).defaultModel).toBe("free")
  })

  it("leaves a category the stamp did not mention alone", async () => {
    state.rows.__user_tier__ = { defaultModel: "free", ttsModel: "voice-free" }
    state.role = "admin"
    await updateUserSettings("boss", {
      defaultProvider: "openrouter",
      defaultModel: "free2",
      tiers: { user: { defaultProvider: "openrouter", defaultModel: "free2" } },
    } as never)
    expect(state.rows.__user_tier__).toMatchObject({
      defaultModel: "free2",
      ttsModel: "voice-free",
    })
  })

  it("refuses account defaults from a non-admin", async () => {
    const mine = await getUserSettings("me")
    await expect(
      updateUserSettings("me", { ...mine, tiers: { pro: { defaultModel: "free" } } } as never),
    ).rejects.toMatchObject({ code: "TIER_ADMIN_ONLY", status: 403 })
  })

  it("reports each account type's resolved default for the icons", async () => {
    state.rows.__user_tier__ = { defaultModel: "free2" }
    expect(await tierDefaults()).toMatchObject({
      user: { defaultModel: "free2" },
      pro: { defaultModel: "free" },
    })
  })
})

describe("when nothing is unlocked", () => {
  beforeEach(() => {
    state.models = [
      model("paid", "text-vision"),
      model("voice", "audio-tts"),
      model("ears", "audio-stt"),
    ]
    state.rows = { __admin_tier__: { ...APP } }
    forgetModelCatalogue()
  })

  it("still hands the account a model rather than an empty string", async () => {
    const mine = await getUserSettings("me")
    expect(mine.defaultModel).toBe("paid")
    expect(mine.generateModel).toBe("paid")
    expect(mine.ttsModel).toBe("voice")
  })
})

describe("fallback shape", () => {
  it("pairs a refused speech-to-text model with the device provider", async () => {
    Object.assign(state.rows.__admin_tier__!, {
      sttProvider: "openrouter",
      sttModel: "ears",
    })
    const mine = await getUserSettings("me")
    expect(mine.sttProvider).toBe("device")
    expect(mine.sttModel).toBeTruthy()
    expect(mine.sttModel).not.toBe("ears")
  })

  it("does not carry the admin's voice ids onto a different TTS model", async () => {
    const mine = await getUserSettings("me")
    expect(mine.ttsModel).toBe("voice-free")
    expect(mine.ttsVoice).toBeNull()
    expect(mine.ttsVoiceAlt).toBeNull()
  })
})
