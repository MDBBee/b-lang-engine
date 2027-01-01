import express from "express"
import cors from "cors"
import { toNodeHandler } from "better-auth/node"
import { auth, enabledSocialProviders } from "./core/auth/auth.js"
import { DEVICE_PAGE_HTML } from "./core/auth/device-page.js"
import { allowedOrigins, env } from "./core/config.js"
import { requestLogger } from "./core/logging.js"
import { errorHandler } from "./core/http/error-handler.js"
import { blockCrossSiteWrites, securityHeaders } from "./core/http/security.js"
import lectureRoutes from "./modules/lectures/routes.js"
import tutorialRoutes from "./modules/tutorials/routes.js"
import testRoutes from "./modules/tests/routes.js"
import ttsRoutes from "./modules/tts/routes.js"
import settingsRoutes from "./modules/settings/routes.js"
import vocabularyRoutes from "./modules/vocabulary/routes.js"
import chatbotRoutes from "./modules/chatbot/routes.js"
import progressRoutes from "./modules/progress/routes.js"
import taxiExamRoutes from "./modules/taxi-exam/routes/index.js"
import llmModelRoutes from "./modules/llm-models/routes.js"
import sharedContentRoutes from "./modules/shared-content/routes.js"
import historyRoutes from "./modules/history/routes.js"
import userRoutes from "./modules/users/routes.js"
import jobRoutes from "./modules/jobs/routes.js"
import limitRoutes from "./modules/limits/routes.js"
import transcribeRoutes from "./modules/transcribe/routes.js"
import translateRoutes from "./modules/translate/routes.js"
import shareRoutes from "./modules/shares/routes.js"
import ykiRoutes from "./modules/yki/routes.js"
import authMethodRoutes from "./modules/auth-methods/routes.js"

export function createApp() {
  const app = express()
  const authHandler = toNodeHandler(auth)

  if (env.TRUST_PROXY) app.set("trust proxy", 1)

  app.disable("x-powered-by")

  app.use(requestLogger)
  app.use(securityHeaders())

  app.use(
    cors({
      origin: allowedOrigins,
      methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
      credentials: true,
      maxAge: 7200,
    }),
  )

  app.all("/api/auth/*splat", (req, res) => {
    return authHandler(req, res)
  })

  app.use(blockCrossSiteWrites())

  app.use(express.json({ limit: "2mb" }))

  const health = (_req: express.Request, res: express.Response) => {
    res.setHeader("cache-control", "no-store")
    res.json({ status: "ok" })
  }
  app.get("/health", health)
  app.get("/api/health", health)

  app.get("/device", (_req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8")
    res.setHeader("cache-control", "no-store")
    res.send(DEVICE_PAGE_HTML)
  })

  app.get("/api/test-auth", (_req, res) => {
    res.status(410).json({ error: "Removed", code: "GONE" })
  })

  app.get("/api/auth-providers", (_req, res) => {
    res.setHeader("cache-control", "no-store")
    res.json({ social: enabledSocialProviders })
  })

  app.use("/api/auth-methods", authMethodRoutes)

  app.use("/api/lectures", lectureRoutes)
  app.use("/api/lectures/:id/tutorial", tutorialRoutes)
  app.use("/api/tests", testRoutes)
  app.use("/api/tts", ttsRoutes)
  app.use("/api/transcribe", transcribeRoutes)
  app.use("/api/translate", translateRoutes)
  app.use("/api/settings", settingsRoutes)
  app.use("/api/vocabulary", vocabularyRoutes)
  app.use("/api/chatbot/conversations", chatbotRoutes)
  app.use("/api/progress", progressRoutes)
  app.use("/api/taxi-exam", taxiExamRoutes)
  app.use("/api/llm-models", llmModelRoutes)
  app.use("/api/history", historyRoutes)
  app.use("/api/users", userRoutes)
  app.use("/api/shared-content", sharedContentRoutes)
  app.use("/api/jobs", jobRoutes)
  app.use("/api/role-limits", limitRoutes)
  app.use("/api/shares", shareRoutes)
  app.use("/api/yki", ykiRoutes)

  app.use(errorHandler())

  return app
}
