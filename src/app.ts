import express from 'express';
import cors from 'cors';
import { toNodeHandler } from 'better-auth/node';
import { auth } from './core/auth/auth.js';
import { env } from './core/config.js';
import { requestLogger } from './core/logging.js';
import { requireAuth, AuthRequest } from './core/auth/middleware.js';
import lectureRoutes from './modules/lectures/routes.js';
import tutorialRoutes from './modules/tutorials/routes.js';
import testRoutes from './modules/tests/routes.js';
import settingsRoutes from './modules/settings/routes.js';
import vocabularyRoutes from './modules/vocabulary/routes.js';
import chatbotRoutes from './modules/chatbot/routes.js';
import progressRoutes from './modules/progress/routes.js';
import taxiExamRoutes from './modules/taxi-exam/routes/index.js';
import llmModelRoutes from './modules/llm-models/routes.js';

export function createApp() {
  const app = express();
  const authHandler = toNodeHandler(auth);

  app.use(requestLogger);

  app.use(
    cors({
      origin: [env.FRONTEND_URL, 'http://localhost:3002'],
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
      credentials: true,
    }),
  );

  app.all('/api/auth/*splat', (req, res) => {
    const clientAddress = req.ip ?? req.socket.remoteAddress;
    if (clientAddress) req.headers['x-forwarded-for'] = clientAddress;
    return authHandler(req, res);
  });

  app.use('/api/taxi-exam/local/finalize', express.json({ limit: '10mb' }));
  app.use('/api/taxi-exam/bank/questions/save', express.json({ limit: '10mb' }));
  app.use(express.json({ limit: '2mb' }));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/test-auth', requireAuth, (req: AuthRequest, res) => {
    res.json({ user: req.user });
  });

  app.use('/api/lectures', lectureRoutes);
  app.use('/api/lectures/:id/tutorial', tutorialRoutes);
  app.use('/api/tests', testRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/vocabulary', vocabularyRoutes);
  app.use('/api/chatbot/conversations', chatbotRoutes);
  app.use('/api/progress', progressRoutes);
  app.use('/api/taxi-exam', taxiExamRoutes);
  app.use('/api/llm-models', llmModelRoutes);

  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      const status =
        'status' in err ? (err as Error & { status: number }).status : 500;
      res.status(status).json({
        error: err.message || 'Internal Server Error',
        code: 'INTERNAL_ERROR',
      });
    },
  );

  return app;
}
