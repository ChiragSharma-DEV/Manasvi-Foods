import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env.js';

export interface RequestWithContext extends Request {
  requestId?: string;
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function requestIdMiddleware(req: RequestWithContext, res: Response, next: NextFunction): void {
  const headerId = req.headers['x-request-id'];
  const requestId =
    typeof headerId === 'string' && headerId.trim().length > 0 && headerId.length <= 64
      ? headerId.trim()
      : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function errorHandler(err: unknown, req: RequestWithContext, res: Response, _next: NextFunction): void {
  const requestId = req.requestId;

  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Invalid request input',
      requestId,
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return;
  }

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.code,
      message: err.message,
      requestId,
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
    return;
  }

  const errObj = err as { type?: string; status?: number; message?: string };
  if (errObj?.type === 'entity.too.large') {
    res.status(413).json({
      error: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds maximum allowed size',
      requestId,
    });
    return;
  }
  if (errObj?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    res.status(400).json({
      error: 'INVALID_JSON',
      message: 'Malformed JSON request body',
      requestId,
    });
    return;
  }

  const safeLog =
    env.NODE_ENV === 'production'
      ? { requestId, message: err instanceof Error ? err.message : 'Unknown error' }
      : err;
  console.error('[Error]', safeLog);

  res.status(500).json({
    error: 'INTERNAL_ERROR',
    message: 'An unexpected server error occurred',
    requestId,
  });
}
