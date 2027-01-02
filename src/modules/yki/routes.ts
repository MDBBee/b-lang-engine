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
import { ensureTaskAudio, recordMissingAudio, tasksMissingAudio } from "./audio.service.js"
import {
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
  startOrContinueExam,
  submitAttempt,
} from "./attempts.service.js"
import { YkiError } from "./errors.js"
import { gradeAttempt } from "./grading.service.js"
import { generateExam, missingTasks, plannedTasks } from "./generation.service.js"
import { retakeExam, retakePart } from "./retake.service.js"
import { getNews, refreshNews } from "./news.service.js"
import {
  audioParamsSchema,
  bankQuerySchema,
  bankSummaryQuerySchema,
  generateYkiSchema,
  recordAudioSchema,
  saveAnswersSchema,
  startExamSchema,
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
    })),
    parts: PART_LABELS,
    taskTypes: TASK_TYPE_LABELS,
    blueprint: blueprintForOptions(),
  })
})

router.post("/generate", admin, async (req: AuthRequest, res: Response) => {
  const { completeSet, ...input } = generateYkiSchema.parse(req.body)
  const userId = req.user!.id

  const rejection = await taxiExamModelRejection(input.model)
  if (rejection) throw new YkiError(rejection, "UNSUPPORTED_MODEL", 400)

  const exams = completeSet ? 1 : input.exams
  const planned = completeSet
    ? missingTasks(input.level, (await bankSummary(input.level)).parts)
    : plannedTasks(input.level)
  if (planned.length === 0) {
    throw new YkiError("This set already has all its tasks.", "YKI_SET_COMPLETE", 409)
  }

  const total = planned.length * exams
  const work = completeSet ? "completing the set" : `${exams} ${exams === 1 ? "exam" : "exams"}`

  const job = await enqueueJob(
    {
      userId,
      type: "yki-generate",
      label: `YKI, ${LEVEL_LABELS[input.level]}: ${work}, ${total} tasks`,
      total,
    },
    async ({ onProgress, signal }) =>
      generateExam(userId, { ...input, exams, planned }, { onProgress, signal }),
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

router.post("/bank/audio", admin, async (req: AuthRequest, res: Response) => {
  const { level } = recordAudioSchema.parse(req.body)
  const userId = req.user!.id
  const tasks = await tasksMissingAudio(level)
  if (tasks.length === 0) {
    throw new YkiError("Every task already has its recording.", "YKI_AUDIO_COMPLETE", 409)
  }

  const job = await enqueueJob(
    {
      userId,
      type: "yki-audio",
      label: `YKI recordings, ${LEVEL_LABELS[level]}: ${tasks.length} tasks`,
      total: tasks.length,
    },
    async ({ onProgress, signal }) => recordMissingAudio(userId, tasks, { onProgress, signal }),
  )
  res.status(202).json({ jobId: job.id })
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

router.get("/news", pro, async (_req: AuthRequest, res: Response) => {
  res.json({ news: await getNews() })
})

router.post(
  "/news/refresh",
  requireAuth,
  requireAdmin,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    res.json({ news: await refreshNews(req.user!.id) })
  },
)

router.get("/overview", pro, async (req: AuthRequest, res: Response) => {
  res.json(await overview(req.user!.id))
})

router.post("/exams", pro, async (req: AuthRequest, res: Response) => {
  const { level, allowRepeats } = startExamSchema.parse(req.body)
  const attempt = await startOrContinueExam(req.user!.id, level, allowRepeats)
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

router.post("/attempts/:id/retake", pro, async (req: AuthRequest, res: Response) => {
  const attempt = await retakePart(req.params.id as string, req.user!.id)
  res.status(201).json({ attempt: await serializeAttempt(attempt) })
})

router.post("/attempts/:id/retake-exam", pro, async (req: AuthRequest, res: Response) => {
  const attempt = await retakeExam(req.params.id as string, req.user!.id)
  res.status(201).json({ attempt: await serializeAttempt(attempt) })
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
