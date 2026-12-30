import { Router } from "express"
import type { Response } from "express"
import {
  requireAuth,
  requireAdmin,
  requireSessionAuth,
  type AuthRequest,
} from "../../core/auth/middleware.js"
import {
  updateSettingsSchema,
  updateRuntimeFlagsSchema,
  updateSttChoiceSchema,
  updateServiceFlagsSchema,
} from "./validation.js"
import { runtimeFlagsView, setRuntimeFlags } from "../../core/runtime-flags.js"
import {
  STT_SERVICE_OFF_REASON,
  serviceFlags,
  setServiceFlags,
  sttServiceEnabled,
} from "../../core/services.js"
import { resetRateLimits } from "../../core/http/rate-limit.js"
import { forgetSttModel, sttInstalled } from "../../core/stt/orukeet.js"
import { testingControlsAvailable } from "../../core/config.js"
import {
  getUserSettings,
  getSttChoice,
  CHAT_TASK,
  GENERATE_TASK,
  TRANSLATE_TASK,
  tierDefaults,
} from "./service.js"
import { updateUserSettings, setPersonalSttChoice } from "./update.service.js"
import { TIER_ROLES } from "./tier-defaults.js"
import {
  LLM_PROVIDERS,
  TTS_PROVIDERS,
  SERVER_TTS_MODELS,
  DEVICE_STT_MODELS,
  SERVER_STT_MODELS,
  STT_PROVIDERS,
} from "../../core/llm/models.js"
import { finnishVoices, type FishVoice as TtsVoiceOption } from "../../core/tts/fish-voices.js"
import { getModelsForTask, getModelsForApplication, offeredTo } from "../../core/llm/catalogue.js"

const router = Router()

async function voicesByModel(
  models: Awaited<ReturnType<typeof getModelsForApplication>>,
): Promise<Record<string, TtsVoiceOption[]>> {
  const entries = await Promise.all(
    models.map(async (model) => {
      const declared = (model.declaredTtsParams as { voices?: string[] } | null)?.voices ?? []
      if (declared.length) {
        return [
          model.value,
          declared.map((id) => ({ id, label: id, gender: "unknown" as const, sampleUrl: "" })),
        ] as const
      }
      const fallback = /fish/i.test(model.vendor ?? "") || model.value.startsWith("fish-audio/")
      return [model.value, fallback ? await finnishVoices() : []] as const
    }),
  )
  return Object.fromEntries(entries)
}

const toOption = (
  model: Awaited<ReturnType<typeof getModelsForTask>>[number],
  role: string | null | undefined,
) => ({
  value: model.value,
  label: model.label,
  provider: model.vendor,
  contextWindow: model.contextWindow,
  locked: !offeredTo(model, role),
  unlockedFor: TIER_ROLES.filter((tier) => offeredTo(model, tier)),
})

router.get("/chatbot-options", requireAuth, async (req: AuthRequest, res: Response) => {
  const options = (models: Awaited<ReturnType<typeof getModelsForTask>>) =>
    models.map((model) => toOption(model, req.user?.role))

  const ttsModels = await getModelsForApplication("audio-tts")

  res.json({
    providers: LLM_PROVIDERS,
    models: options(await getModelsForTask(CHAT_TASK)),
    generateModels: options(await getModelsForTask(GENERATE_TASK)),
    translateModels: options(await getModelsForTask(TRANSLATE_TASK)),
    ttsProviders: TTS_PROVIDERS,
    serverTtsModels: SERVER_TTS_MODELS.map((model) => ({ ...model, unlockedFor: TIER_ROLES })),
    ttsModels: options(ttsModels),
    ttsVoicesByModel: await voicesByModel(ttsModels),
    sttModels: options(await getModelsForApplication("audio-stt")),
    serverSttModels: (await sttServiceEnabled())
      ? SERVER_STT_MODELS.map((model) => ({ ...model, unlockedFor: TIER_ROLES }))
      : SERVER_STT_MODELS.map((model) => ({
          ...model,
          lockedReason: STT_SERVICE_OFF_REASON,
          unlockedFor: TIER_ROLES,
        })),
    deviceSttModels: DEVICE_STT_MODELS.map((model) => ({ ...model, unlockedFor: TIER_ROLES })),
    sttProviders: STT_PROVIDERS,
    tierDefaults: req.user?.role === "admin" ? await tierDefaults() : undefined,
  })
})

router.get("/stt", requireAuth, async (req: AuthRequest, res: Response) => {
  const { sttProvider, sttModel } = await getSttChoice(req.user!.id)
  res.json({
    provider: sttProvider,
    model: sttModel,
    providers: STT_PROVIDERS,
    models: [
      ...DEVICE_STT_MODELS,
      ...SERVER_STT_MODELS,
      ...(await getModelsForApplication("audio-stt")).map((model) =>
        toOption(model, req.user!.role),
      ),
    ],
    serverInstalled: sttInstalled(),
    serverEnabled: await sttServiceEnabled(),
  })
})

router.get("/services", requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  res.json({ ...(await serviceFlags()), sttInstalled: sttInstalled() })
})

router.patch("/services", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const flags = await setServiceFlags(updateServiceFlagsSchema.parse(req.body))
  if (!flags.sttServiceEnabled) forgetSttModel()
  res.json({ ...flags, sttInstalled: sttInstalled() })
})

router.patch("/stt", requireAuth, async (req: AuthRequest, res: Response) => {
  res.json(await setPersonalSttChoice(req.user!.id, updateSttChoiceSchema.parse(req.body)))
})

router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const settings = await getUserSettings(userId)
  res.json(settings)
})

router.patch("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const input = updateSettingsSchema.parse(req.body)

  const settings = await updateUserSettings(userId, input)

  res.json(settings)
})

router.get(
  "/runtime-flags",
  requireSessionAuth,
  requireAdmin,
  async (_req: AuthRequest, res: Response) => {
    res.json(await runtimeFlagsView())
  },
)

router.patch(
  "/runtime-flags",
  requireSessionAuth,
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const input = updateRuntimeFlagsSchema.parse(req.body)

    const relaxing = input.authBypassEnabled === true || input.rateLimitEnabled === false
    if (relaxing && !testingControlsAvailable) {
      res.status(409).json({
        error:
          "These protections cannot be switched off on this engine. Start it with NODE_ENV=test and TEST_USER_EMAIL set.",
        code: "TESTING_CONTROLS_UNAVAILABLE",
      })
      return
    }

    await setRuntimeFlags(input)
    if (input.rateLimitEnabled === true) resetRateLimits()

    if (input.authBypassEnabled !== undefined) {
      console.warn(
        `[security] authentication bypass turned ${input.authBypassEnabled ? "ON" : "OFF"} by admin ${req.user!.id}`,
      )
    }

    res.json(await runtimeFlagsView())
  },
)

export default router
