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
  updateUserSettings,
  setPersonalSttChoice,
  getSttChoice,
  CHAT_TASK,
  GENERATE_TASK,
  TRANSLATE_TASK,
} from "./service.js"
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

/**
 * The voices each TTS model offers.
 *
 * Declared voices come from verification, which reads OpenRouter's speech listing — that
 * is the general case and needs no provider-specific code. Fish Audio is the exception:
 * its `voice` parameter is typed `unknown` rather than an enum because it takes a
 * reference id from Fish's own library, so for a model that declares none, the library is
 * consulted and filtered to Finnish. A model that declares nothing and is not Fish gets
 * an empty list, which the picker shows as "provider default" only.
 */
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

// Projected on purpose: the view needs these, not the probe bookkeeping. A locked model is
// sent rather than filtered out: the picker shows it dimmed, and the save refuses it.
const toOption = (
  model: Awaited<ReturnType<typeof getModelsForTask>>[number],
  role: string | null | undefined,
) => ({
  value: model.value,
  label: model.label,
  // The option lists show who made the model; `provider` is now the API service.
  provider: model.vendor,
  contextWindow: model.contextWindow,
  locked: !offeredTo(model, role),
})

router.get("/chatbot-options", requireAuth, async (req: AuthRequest, res: Response) => {
  const options = (models: Awaited<ReturnType<typeof getModelsForTask>>) =>
    models.map((model) => toOption(model, req.user?.role))

  const ttsModels = await getModelsForApplication("audio-tts")

  res.json({
    providers: LLM_PROVIDERS,
    models: options(await getModelsForTask(CHAT_TASK)),
    // The generation pair's own list: fewer models qualify, so it cannot reuse `models`.
    generateModels: options(await getModelsForTask(GENERATE_TASK)),
    // Translation's own list: the same JSON-schema requirement as generation, minus the
    // taxi baseline, so it is usually the generation list plus any model that failed that.
    translateModels: options(await getModelsForTask(TRANSLATE_TASK)),
    // Speech has its own provider list, and the server provider its own single voice.
    ttsProviders: TTS_PROVIDERS,
    serverTtsModels: SERVER_TTS_MODELS,
    // TTS models (audio-tts application) for the TTS model setting.
    ttsModels: options(ttsModels),
    // Voices per TTS model, keyed by model id: each model has its own set and an id
    // from one is invalid on another, so a single shared list would save a wrong value.
    ttsVoicesByModel: await voicesByModel(ttsModels),
    // Transcription models (audio-stt application) for the STT model setting.
    sttModels: options(await getModelsForApplication("audio-stt")),
    // The two choices that are not catalogue rows: the browser itself and the bundled
    // recognizer. Kept apart from `sttModels` for the reason `serverTtsModels` is — no
    // row, no key, no provider of their own.
    // Carries its own reason when the service is switched off, rather than `locked`, which
    // says "your account may not choose this" — a different fact with a different remedy.
    // Shown disabled, never filtered out: `useProviderModelFields` replaces a model absent
    // from its list, which would overwrite the admin's saved choice on load.
    serverSttModels: (await sttServiceEnabled())
      ? SERVER_STT_MODELS
      : SERVER_STT_MODELS.map((model) => ({ ...model, lockedReason: STT_SERVICE_OFF_REASON })),
    deviceSttModels: DEVICE_STT_MODELS,
    // Speech to text has its own provider list: the browser itself is one of the two
    // ways, and it is in neither LLM_PROVIDERS nor the catalogue.
    sttProviders: STT_PROVIDERS,
  })
})

/**
 * GET /api/settings/stt - how speech is converted, and the ways it could be.
 *
 * Open to every signed-in user, because the menu beside the microphone shows the choice to
 * everyone — and now sets it too. It used to report a `canManage` flag saying who could
 * change it; that went with the admin gate on `PATCH /stt`, since a field that is true for
 * every caller tells a client nothing. What an account may choose is still said per model,
 * by `locked` on each catalogue row, which is the gate that was there all along.
 */
router.get("/stt", requireAuth, async (req: AuthRequest, res: Response) => {
  const { sttProvider, sttModel } = await getSttChoice(req.user!.id)
  res.json({
    provider: sttProvider,
    model: sttModel,
    providers: STT_PROVIDERS,
    // **One flat list, in the order a person would try them**: the browser first because
    // it is free, live and the default, then this server, then the cloud. Model Selection
    // renders the same three groups, so neither surface can offer a choice the other
    // cannot express.
    models: [
      ...DEVICE_STT_MODELS,
      ...SERVER_STT_MODELS,
      ...(await getModelsForApplication("audio-stt")).map((model) =>
        toOption(model, req.user!.role),
      ),
    ],
    /** Said by the engine, because only it can see whether the weights are on disk. */
    serverInstalled: sttInstalled(),
    /**
     * Whether an admin has left the bundled transcriber switched on. Reported beside
     * `serverInstalled` and kept apart from it, because the two are different problems:
     * absent weights need a download, a switched-off service needs one click in Settings →
     * Services, and a row labelled "not installed" would send an admin hunting for a file
     * that is already there.
     */
    serverEnabled: await sttServiceEnabled(),
  })
})

/**
 * GET /api/settings/services - which optional services this engine offers.
 *
 * Admin-only in both directions, unlike `/stt` above: this is not a preference shown at the
 * point of use, it is whether the feature exists for everybody.
 */
router.get("/services", requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  res.json({ ...(await serviceFlags()), sttInstalled: sttInstalled() })
})

// PATCH /api/settings/services - and drop the loaded recognizer on the way out, so a
// switched-off service stops holding its ~700 MB reference rather than only refusing the
// next request.
router.patch("/services", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const flags = await setServiceFlags(updateServiceFlagsSchema.parse(req.body))
  if (!flags.sttServiceEnabled) forgetSttModel()
  res.json({ ...flags, sttInstalled: sttInstalled() })
})

/**
 * PATCH /api/settings/stt - this caller's own choice of how their speech is converted.
 *
 * **`requireAuth` alone, deliberately.** It was admin-only, which made the menu beside the
 * microphone read-only for everyone else and left Model Selection as the only way they could
 * express the same preference. That was a second gate on a decision the catalogue already
 * governs: `llm_models.proLocked` / `userLocked` say which models an account may choose, and
 * `setPersonalSttChoice` enforces them with the caller's real role. A role check on top of
 * that answered a question the locks had already answered.
 *
 * Safe without one because the write is self-scoped: the row written is `req.user.id`'s own,
 * never another account's and never the app-wide tier row, which is still admin-only through
 * `PATCH /api/settings`.
 */
router.patch("/stt", requireAuth, async (req: AuthRequest, res: Response) => {
  res.json(await setPersonalSttChoice(req.user!.id, updateSttChoiceSchema.parse(req.body)))
})

// GET /api/settings - Get user settings
router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const settings = await getUserSettings(userId)
  res.json(settings)
})

/**
 * PATCH /api/settings - save a model selection.
 *
 * Open to every role: an admin's save sets the app's selection for everybody, anyone else's
 * is theirs alone. What each may choose is the model's lock, checked in the service.
 */
router.patch("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const input = updateSettingsSchema.parse(req.body)

  const settings = await updateUserSettings(userId, input)

  res.json(settings)
})

/**
 * GET /api/settings/runtime-flags - the testing switches.
 *
 * Admin-only in both directions, unlike the rest of this file: these are not a
 * preference but a pair of protections, and whether they are on is not something an
 * ordinary user needs to read. The response says whether the auth switch is even
 * available on this deployment, so the panel can explain itself rather than offer a
 * control that would silently do nothing.
 */
router.get(
  "/runtime-flags",
  requireSessionAuth,
  requireAdmin,
  async (_req: AuthRequest, res: Response) => {
    res.json(await runtimeFlagsView())
  },
)

// PATCH /api/settings/runtime-flags - turn either switch on or off.
router.patch(
  "/runtime-flags",
  requireSessionAuth,
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const input = updateRuntimeFlagsSchema.parse(req.body)

    // Refused rather than stored: accepting it would leave the panel showing a
    // protection as off while the engine still enforces it, which is worse than saying
    // no. Both directions are checked, because `runtimeFlags()` now ignores a stored
    // `rateLimitEnabled: false` on an engine outside the gate just as it has always
    // ignored a stored bypass — so storing one would be the same silent lie.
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
    // Turning the limiter back on starts everyone from a clean allowance, rather than
    // from counters that kept filling while it was off.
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
