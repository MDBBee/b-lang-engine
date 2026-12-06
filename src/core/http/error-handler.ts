import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { StorageError } from '../storage/s3.js';

/**
 * The one place a thrown error becomes an HTTP response.
 *
 * Express 5 forwards a rejected async handler here by itself, so routes do not catch:
 * they throw an error carrying `status` and `code` and this maps it. The only routes that
 * still catch are the streaming ones, which own a response this handler cannot finish for
 * them.
 */
export function errorHandler() {
  return (err: Error, req: Request, res: Response, _next: NextFunction) => {
    // Mid-stream failure on an SSE route: the status and headers are long gone, so
    // there is no error document to send. End the response rather than returning and
    // leaving the socket open for the client to wait on.
    if (res.headersSent) {
      res.end();
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: err.issues?.[0]?.message || 'Validation failed',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    /**
     * S3's own statuses must not be served as this app's.
     *
     * The bucket has no `s3:ListBucket`, so a *missing* object answers 403 — and
     * because StorageError carries S3's `statusCode`, that reached the client as a
     * 403 whose body was Amazon's raw authorization message. It read as "you may not
     * do this" when the truth was "that file is not there", and it named the bucket
     * and key while doing so.
     */
    if (err instanceof StorageError) {
      console.error(`[${req.method} ${req.originalUrl}] ${err.code}:`, err);
      const missing = err.statusCode === 403 || err.statusCode === 404;
      res.status(missing ? 404 : 502).json({
        error: missing
          ? 'That file is no longer available.'
          : 'File storage is unavailable. Please try again.',
        code: missing ? 'FILE_NOT_FOUND' : 'STORAGE_UNAVAILABLE',
      });
      return;
    }

    // `status` is typed loosely on purpose: Better Auth throws errors carrying
    // `status: "INTERNAL_SERVER_ERROR"` — a string — and the previous cast to
    // `number` let it reach res.status(), which threw
    // `TypeError: Invalid status code` *inside* this handler. The terminal handler
    // crashing means the client gets a dropped socket instead of { error, code }.
    const anyErr = err as Error & { status?: unknown; statusCode?: unknown; code?: string };
    const code = anyErr.code ?? 'INTERNAL_ERROR';

    /**
     * A `status` is honoured only on an error this app raised, which `code` identifies.
     *
     * Every app error class takes a `code` alongside its `status`; a provider error does
     * not. The OpenAI SDK's `APIError` carries `status: 401` as a number and the
     * provider's raw JSON as its message, and `factory.ts` rethrows it unchanged for a
     * 4xx — so without this check a bad OpenRouter key would answer a question the
     * student asked with `401 No auth credentials found`, which reads as "you are signed
     * out". The routes used to turn every unrecognised error into a 500 themselves; this
     * is where that now lives. The status is left on the error, because
     * `isRateLimitError` reads it.
     */
    const ours = typeof anyErr.code === 'string';
    const status = ours
      ? httpStatus(anyErr.status) ?? httpStatus(anyErr.statusCode) ?? 500
      : 500;

    // A 5xx message is written for us, not for the caller: provider errors, driver
    // errors and storage errors all carry infrastructure detail — bucket names, keys,
    // connection strings — and sending it on told a user nothing they could act on
    // while describing the inside of the server. Logged in full, answered in one line.
    // 4xx messages are deliberate and still travel: they say what to do differently.
    if (status >= 500) {
      console.error(`[${req.method} ${req.originalUrl}] ${code}:`, err);
      // The code is kept: it names the class of failure without describing the
      // internals, and the view already branches on it.
      res.status(status).json({ error: FIVE_HUNDRED_MESSAGE, code });
      return;
    }

    res.status(status).json({
      error: err.message || 'Request failed',
      code,
    });
  };
}

/**
 * What a 5xx says to the user.
 *
 * Routes used to each write their own friendly line ("Could not load history.") around a
 * hand-rolled 500. Those catch blocks are gone, so this is the single replacement — and it
 * is phrased as advice rather than as "Internal Server Error", which named the kind of
 * failure and told the reader nothing to do about it.
 */
const FIVE_HUNDRED_MESSAGE = 'Something went wrong on our side. Please try again.';

/** A value usable as an HTTP status, or undefined so the caller can fall back to 500. */
function httpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599
    ? value
    : undefined;
}
