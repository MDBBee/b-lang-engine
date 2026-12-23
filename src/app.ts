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
import shareRoutes from "./modules/shares/routes.js"
import authMethodRoutes from "./modules/auth-methods/routes.js"

export function createApp() {
  const app = express()
  const authHandler = toNodeHandler(auth)

  if (env.TRUST_PROXY) app.set("trust proxy", 1)

  // Nothing here reveals the server's stack, and an API gains nothing from announcing it.
  app.disable("x-powered-by")

  app.use(requestLogger)
  app.use(securityHeaders())

  app.use(
    cors({
      origin: allowedOrigins,
      methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
      credentials: true,
      /**
       * How long a browser may reuse one preflight, in seconds.
       *
       * Without it the browser's own default applies — about 5 seconds in Chrome — so a
       * phone working through the app re-sent an OPTIONS before almost every write. The
       * browser talks to the engine directly (there are no Next rewrites), so each of
       * those was a full round trip from the device, paid before the request it was
       * checking. Two hours is the ceiling Chrome honours; Firefox caps it at 24 hours, and a
       * value above a browser's own limit is clamped rather than refused.
       *
       * Safe to cache because the answer does not vary per request: `allowedOrigins` is
       * fixed at boot from the environment, and the method list is a constant. A deploy
       * that changes either gives the engine a new process, and the stale window is two
       * hours on a surface no cookie or token flows through.
       */
      maxAge: 7200,
    }),
  )

  app.all("/api/auth/*splat", (req, res) => {
    return authHandler(req, res)
  })

  // After the auth router, which runs Better Auth's own origin check, and before every
  // other route: a cookie-authenticated write must come from an origin we know.
  app.use(blockCrossSiteWrites())

  app.use(express.json({ limit: "2mb" }))

  // Served at both paths: `/health` for the platform's own check, `/api/health` so the
  // browser can reach it through `apiFetch`, which prefixes `/api/`. On Render a cold
  // instance holds the first request until it has booted, so this request resolving *is*
  // the moment the engine is up - which is what the sign-in form waits on.
  const health = (_req: express.Request, res: express.Response) => {
    res.setHeader("cache-control", "no-store")
    res.json({ status: "ok" })
  }
  app.get("/health", health)
  app.get("/api/health", health)

  // Engine-hosted device-approval page, so the MCP's device flow needs only
  // the engine — no view app running. Same-origin to /api/auth/*, so the
  // Better Auth session cookie travels on the inline fetch calls.
  app.get("/device", (_req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8")
    res.setHeader("cache-control", "no-store")
    res.send(DEVICE_PAGE_HTML)
  })

  app.get("/api/test-auth", (_req, res) => {
    res.status(410).json({ error: "Removed", code: "GONE" })
  })

  /**
   * Which social sign-in buttons the form should draw.
   *
   * Public by necessity — it is read before anybody is signed in — and it discloses
   * nothing: the buttons themselves are visible on any sign-in page, so "this app offers
   * Google" is not a secret. What it prevents is a button with no route behind it, which
   * is what the form used to render for a provider whose env pair was absent.
   */
  app.get("/api/auth-providers", (_req, res) => {
    res.setHeader("cache-control", "no-store")
    res.json({ social: enabledSocialProviders })
  })

  // Public, like /api/auth-providers above and for the same reason: the sign-in form
  // reads it before anybody is signed in.
  app.use("/api/auth-methods", authMethodRoutes)

  app.use("/api/lectures", lectureRoutes)
  app.use("/api/lectures/:id/tutorial", tutorialRoutes)
  app.use("/api/tests", testRoutes)
  app.use("/api/tts", ttsRoutes)
  app.use("/api/transcribe", transcribeRoutes)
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

  app.use(errorHandler())

  return app
}
