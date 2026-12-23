import { Router } from "express"
import type { Response } from "express"
import {
  requireAuth,
  requireAdmin,
  requireProOrAdmin,
  requireSessionAuth,
  type AuthRequest,
} from "../../core/auth/middleware.js"
import { isProOrAdmin } from "../../core/auth/roles.js"
import { whisperInstalled } from "../../core/stt/whisper.js"
import {
  updateSettingsSchema,
  updatePlacementSchema,
  updateRuntimeFlagsSchema,
  updateSttChoiceSchema,
} from "./validation.js"
import { runtimeFlagsView, setRuntimeFlags } from "../../core/runtime-flags.js"
import { resetRateLimits } from "../../core/http/rate-limit.js"
import { testingControlsAvailable } from "../../core/config.js"
import {
  getUserSettings,
  updateUserSettings,
  getModelPlacement,
  updateModelPlacement,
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

// Projected on purpose: the view needs these four, not the probe bookkeeping.
const toOption = (model: Awaited<ReturnType<typeof getModelsForTask>>[number]) => ({
  value: model.value,
  label: model.label,
  // The option lists show who made the model; `provider` is now the API service.
  provider: model.vendor,
  contextWindow: model.contextWindow,
})

router.get("/chatbot-options", requireAuth, async (req: AuthRequest, res: Response) => {
  // Every list is filtered by role: a locked model is still used by the app's own
  // fallback chains, so it must be removed where a person chooses, not in the catalogue.
  const role = req.user?.role
  const offered = <T extends { proLocked: boolean }>(models: T[]) =>
    models.filter((model) => offeredTo(model, role))

  const ttsModels = offered(await getModelsForApplication("audio-tts"))

  res.json({
    providers: LLM_PROVIDERS,
    models: offered(await getModelsForTask(CHAT_TASK)).map(toOption),
    // The generation pair's own list: fewer models qualify, so it cannot reuse `models`.
    generateModels: offered(await getModelsForTask(GENERATE_TASK)).map(toOption),
    // Translation's own list: the same JSON-schema requirement as generation, minus the
    // taxi baseline, so it is usually the generation list plus any model that failed that.
    translateModels: offered(await getModelsForTask(TRANSLATE_TASK)).map(toOption),
    // Speech has its own provider list, and the server provider its own single voice.
    ttsProviders: TTS_PROVIDERS,
    serverTtsModels: SERVER_TTS_MODELS,
    // TTS models (audio-tts application) for the TTS model setting.
    ttsModels: ttsModels.map(toOption),
    // Voices per TTS model, keyed by model id: each model has its own set and an id
    // from one is invalid on another, so a single shared list would save a wrong value.
    ttsVoicesByModel: await voicesByModel(ttsModels),
    // Transcription models (audio-stt application) for the STT model setting.
    sttModels: offered(await getModelsForApplication("audio-stt")).map(toOption),
    // The two choices that are not catalogue rows: the browser itself and the bundled
    // recognizer. Kept apart from `sttModels` for the reason `serverTtsModels` is — no
    // row, no key, no provider of their own.
    serverSttModels: SERVER_STT_MODELS,
    deviceSttModels: DEVICE_STT_MODELS,
    // Speech to text has its own provider list: the browser itself is one of the two
    // ways, and it is in neither LLM_PROVIDERS nor the catalogue.
    sttProviders: STT_PROVIDERS,
  })
})

/**
 * GET /api/settings/stt - how speech is converted, and the ways it could be.
 *
 * Open to every signed-in user, because the gear beside the microphone shows the choice
 * to everyone; `canManage` is what says who may change it, the `scope` shape
 * `/api/jobs/history` already uses. The client is never trusted to infer that from a role
 * it worked out for itself.
 */
router.get("/stt", requireAuth, async (req: AuthRequest, res: Response) => {
  const { sttProvider, sttModel } = await getSttChoice(req.user!.id)
  res.json({
    provider: sttProvider,
    model: sttModel,
    canManage: req.user!.role === "admin",
    /**
     * Who may let the microphone detect the language instead of being told it.
     *
     * Said by the engine for the same reason `canManage` is: the browser must never
     * decide a permission from a role it worked out for itself. It is a **separate**
     * question from `canManage` — the gear is one app-wide setting an admin owns, while
     * this is a preference a person expresses where they are speaking, so a pro has the
     * second without the first.
     */
    canAuto: isProOrAdmin(req.user!.role),
    providers: STT_PROVIDERS,
    // **One flat list, in the order a person would try them**: the browser first because
    // it is free, live and the default, then this server, then the cloud. Model Placement
    // renders the same three groups, so neither surface can offer a choice the other
    // cannot express.
    models: [
      ...DEVICE_STT_MODELS,
      ...SERVER_STT_MODELS,
      ...(await getModelsForApplication("audio-stt")).map(toOption),
    ],
    /** Said by the engine, because only it can see whether the weights are on disk. */
    serverInstalled: whisperInstalled(),
  })
})

// PATCH /api/settings/stt - admin only, and personal to that admin: see
// setPersonalSttChoice. The app-wide mechanism is set per tier on /app/settings instead.
router.patch("/stt", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  res.json(await setPersonalSttChoice(req.user!.id, updateSttChoiceSchema.parse(req.body)))
})

// GET /api/settings - Get user settings
router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const settings = await getUserSettings(userId)
  res.json(settings)
})

/**
 * PATCH /api/settings - save the caller's own model choices.
 *
 * Pro as well as admin: choosing a model is what the Pro tier is for. An admin's save
 * still writes the admin tier row; a pro's writes a row of their own. A plain user is
 * refused, because their models are the public tier an admin set.
 */
router.patch("/", requireAuth, requireProOrAdmin, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const input = updateSettingsSchema.parse(req.body)

  const settings = await updateUserSettings(userId, input)

  res.json(settings)
})

/**
 * GET /api/settings/placement - the tiers (write is admin only, below).
 *
 * Scoped by role rather than refused outright: a plain user is shown the public tier
 * they are on, while a **pro** gets `admin: null` — they have their own models now, so
 * the admin tier is not theirs to read. The view does not even ask for this as a pro,
 * and this is what makes that a rule rather than a convention.
 */
router.get("/placement", requireAuth, async (req: AuthRequest, res: Response) => {
  res.json(await getModelPlacement(req.user?.role ?? undefined))
})

// PATCH /api/settings/placement - admin only
router.patch("/placement", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const input = updatePlacementSchema.parse(req.body)
  res.json(await updateModelPlacement(input))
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
