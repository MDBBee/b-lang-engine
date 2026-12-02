import express from 'express';
import cors from 'cors';
import { ZodError } from 'zod';
import { toNodeHandler } from 'better-auth/node';
import { auth } from './core/auth/auth.js';
import { DEVICE_PAGE_HTML } from './core/auth/device-page.js';
import { env } from './core/config.js';
import { requestLogger } from './core/logging.js';
import lectureRoutes from './modules/lectures/routes.js';
import tutorialRoutes from './modules/tutorials/routes.js';
import testRoutes from './modules/tests/routes.js';
import ttsRoutes from './modules/tts/routes.js';
import settingsRoutes from './modules/settings/routes.js';
import vocabularyRoutes from './modules/vocabulary/routes.js';
import chatbotRoutes from './modules/chatbot/routes.js';
import progressRoutes from './modules/progress/routes.js';
import taxiExamRoutes from './modules/taxi-exam/routes/index.js';
import llmModelRoutes from './modules/llm-models/routes.js';
import sharedContentRoutes from './modules/shared-content/routes.js';
import historyRoutes from './modules/history/routes.js';
import userRoutes from './modules/users/routes.js';
import jobRoutes from './modules/jobs/routes.js';
import shareRoutes from './modules/shares/routes.js';

export function createApp() {
  const app = express();
  const authHandler = toNodeHandler(auth);

  if (env.TRUST_PROXY) app.set('trust proxy', 1);

  app.use(requestLogger);

  const extraOrigins = env.CORS_EXTRA_ORIGINS
    ? env.CORS_EXTRA_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  app.use(
    cors({
      origin: [env.FRONTEND_URL, ...extraOrigins],
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
      credentials: true,
    }),
  );

  app.all('/api/auth/*splat', (req, res) => {
    return authHandler(req, res);
  });

  app.use(express.json({ limit: '2mb' }));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  // Engine-hosted device-approval page, so the MCP's device flow needs only
  // the engine — no view app running. Same-origin to /api/auth/*, so the
  // Better Auth session cookie travels on the inline fetch calls.
  app.get('/device', (_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.send(DEVICE_PAGE_HTML);
  });

  app.get('/api/test-auth', (_req, res) => {
    res.status(410).json({ error: 'Removed', code: 'GONE' });
  });

  app.use('/api/lectures', lectureRoutes);
  app.use('/api/lectures/:id/tutorial', tutorialRoutes);
  app.use('/api/tests', testRoutes);
  app.use('/api/tts', ttsRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/vocabulary', vocabularyRoutes);
  app.use('/api/chatbot/conversations', chatbotRoutes);
  app.use('/api/progress', progressRoutes);
  app.use('/api/taxi-exam', taxiExamRoutes);
  app.use('/api/llm-models', llmModelRoutes);
  app.use('/api/history', historyRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/shared-content', sharedContentRoutes);
  app.use('/api/jobs', jobRoutes);
  app.use('/api/shares', shareRoutes);

  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (res.headersSent) return;

      if (err instanceof ZodError) {
        res.status(400).json({
          error: err.issues?.[0]?.message || 'Validation failed',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      // `status` is typed loosely on purpose: Better Auth throws errors carrying
      // `status: "INTERNAL_SERVER_ERROR"` — a string — and the previous cast to
      // `number` let it reach res.status(), which threw
      // `TypeError: Invalid status code` *inside* this handler. The terminal handler
      // crashing means the client gets a dropped socket instead of { error, code }.
      const anyErr = err as Error & { status?: unknown; statusCode?: unknown; code?: string };
      const status = httpStatus(anyErr.status) ?? httpStatus(anyErr.statusCode) ?? 500;
      const code = anyErr.code ?? 'INTERNAL_ERROR';
      if (status >= 500) {
        console.error(`[${req.method} ${req.originalUrl}] ${code}:`, err);
      }
      res.status(status).json({
        error: err.message || 'Internal Server Error',
        code,
      });
    },
  );

  return app;
}

/** A value usable as an HTTP status, or undefined so the caller can fall back to 500. */
function httpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599
    ? value
    : undefined;
}
