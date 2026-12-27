import { Router, type Response } from "express"
import {
  requireAdmin,
  requireAuth,
  requirePro,
  type AuthRequest,
} from "../../core/auth/middleware.js"
import { LLM_PROVIDERS } from "../../core/llm/models.js"
import { getModelsForTask, taxiExamModelRejection } from "../../core/llm/catalogue.js"
import { enqueueJob } from "../../core/jobs/queue.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { logDevelopmentEvent } from "../../core/logging.js"
import { getUserSettings } from "../settings/service.js"
import { ensureTaskAudio } from "./audio.service.js"
import {
  assertLevelEnabled,
  cefrBelongsToLevel,
  ENABLED_LEVELS,
  LEVEL_CEFR,
  LEVEL_LABELS,
  PART_LABELS,
  TASK_TYPE_LABELS,
  YKI_LEVELS,
  type YkiLevel,
} from "./blueprint.js"
import {
  bankSummary,
  blueprintForOptions,
  deleteTask,
  listBank,
  markReviewed,
  updateTask,
} from "./bank.service.js"
import {
  attemptAudioUrl,
  attemptFor,
  overview,
  saveAnswers,
  serializeAttempt,
  startAttempt,
  submitAttempt,
} from "./attempts.service.js"
import { YkiError } from "./errors.js"
import { gradeAttempt } from "./grading.service.js"
import { generateTasks, plannedTaskTotal } from "./generation.service.js"
import {
  audioParamsSchema,
  bankQuerySchema,
  bankSummaryQuerySchema,
  generateYkiSchema,
  overviewQuerySchema,
  saveAnswersSchema,
  startAttemptSchema,
  updateTaskSchema,
} from "./validation.js"

const router = Router()

const admin = [requireAuth, requireAdmin]

const pro = [requireAuth, requirePro]

router.get("/options", admin, async (req: AuthRequest, res: Response) => {
  const settings = await getUserSettings(req.user!.id)
  const models = await getModelsForTask("taxi-exam")

  res.json({
    providers: LLM_PROVIDERS,
    models: models.map((model) => ({
      value: model.value,
      label: model.label,
      provider: model.vendor,
      contextWindow: model.contextWindow,
    })),
    defaultProvider: settings.generateProvider,
    defaultModel: settings.generateModel,
    levels: YKI_LEVELS.map((level) => ({
      value: level,
      label: LEVEL_LABELS[level],
      cefr: LEVEL_CEFR[level],
      enabled: ENABLED_LEVELS.includes(level),
    })),
    parts: PART_LABELS,
    taskTypes: TASK_TYPE_LABELS,
    blueprint: blueprintForOptions(),
  })
})

router.post("/generate", admin, async (req: AuthRequest, res: Response) => {
  const input = generateYkiSchema.parse(req.body)
  const userId = req.user!.id

  assertLevelEnabled(input.level)

  if (!cefrBelongsToLevel(input.level, input.cefr)) {
    throw new YkiError(
      `${input.cefr} is not a CEFR tag of the ${input.level} level.`,
      "YKI_CEFR_INVALID",
      400,
    )
  }

  const rejection = await taxiExamModelRejection(input.model)
  if (rejection) throw new YkiError(rejection, "UNSUPPORTED_MODEL", 400)

  const total = plannedTaskTotal(input)
  const what = input.taskType === "all" ? PART_LABELS[input.part] : TASK_TYPE_LABELS[input.taskType]

  const job = await enqueueJob(
    {
      userId,
      type: "yki-generate",
      label: `YKI ${what}: ${total} task${total === 1 ? "" : "s"}`,
      total,
    },
    async ({ onProgress, signal }) => generateTasks(userId, input, { onProgress, signal }),
  )

  logDevelopmentEvent("yki.generation.queued", { userId, jobId: job.id, total })
  res.status(202).json({ jobId: job.id, total })
})

router.get("/bank", admin, async (req: AuthRequest, res: Response) => {
  res.json(await listBank(bankQuerySchema.parse(req.query)))
})

router.get("/bank/summary", admin, async (req: AuthRequest, res: Response) => {
  const { level } = bankSummaryQuerySchema.parse(req.query)
  res.json(await bankSummary(level as YkiLevel))
})

router.patch("/bank/:id", admin, async (req: AuthRequest, res: Response) => {
  const input = updateTaskSchema.parse(req.body)
  res.json({ task: await updateTask(req.params.id as string, req.user!.id, input) })
})

router.post("/bank/:id/audio", admin, async (req: AuthRequest, res: Response) => {
  const audioKeys = await ensureTaskAudio(req.params.id as string, req.user!.id)
  res.json({ audioKeys })
})

router.post("/bank/:id/reviewed", admin, async (req: AuthRequest, res: Response) => {
  res.json({ task: await markReviewed(req.params.id as string) })
})

router.delete("/bank/:id", admin, async (req: AuthRequest, res: Response) => {
  await deleteTask(req.params.id as string)
  res.status(204).end()
})

router.get("/overview", pro, async (req: AuthRequest, res: Response) => {
  const { level } = overviewQuerySchema.parse(req.query)
  res.json(await overview(req.user!.id, level as YkiLevel))
})

router.post("/attempts", pro, async (req: AuthRequest, res: Response) => {
  const input = startAttemptSchema.parse(req.body)
  const attempt = await startAttempt(req.user!.id, input.level as YkiLevel, input.part)
  res.status(201).json({ attempt: await serializeAttempt(attempt) })
})

router.get("/attempts/:id", pro, async (req: AuthRequest, res: Response) => {
  const attempt = await attemptFor(req.params.id as string, req.user!.id)
  res.json({ attempt: await serializeAttempt(attempt) })
})

router.patch("/attempts/:id", pro, async (req: AuthRequest, res: Response) => {
  const { answers } = saveAnswersSchema.parse(req.body)
  const attempt = await saveAnswers(req.params.id as string, req.user!.id, answers)
  res.json({ attempt: await serializeAttempt(attempt) })
})

router.post("/attempts/:id/submit", pro, async (req: AuthRequest, res: Response) => {
  const attempt = await submitAttempt(req.params.id as string, req.user!.id)
  res.json({ attempt: await serializeAttempt(attempt) })
})

router.get("/attempts/:id/audio/:taskId/:index", pro, async (req: AuthRequest, res: Response) => {
  const { index } = audioParamsSchema.parse(req.params)
  res.json(
    await attemptAudioUrl(
      req.params.id as string,
      req.user!.id,
      req.params.taskId as string,
      index,
    ),
  )
})

router.post(
  "/attempts/:id/grade",
  requireAuth,
  requirePro,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const attempt = await gradeAttempt(req.params.id as string, req.user!.id)
    res.json({ attempt: await serializeAttempt(attempt) })
  },
)

export default router
