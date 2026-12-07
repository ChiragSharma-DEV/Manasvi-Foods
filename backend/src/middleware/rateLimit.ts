import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

export function createApiRateLimiter(max = env.RATE_LIMIT_MAX, windowMs = env.RATE_LIMIT_WINDOW_MS) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: 'RATE_LIMITED',
      message: 'Too many requests, please try again shortly.',
    },
  });
}

export function createAuthRateLimiter(max = env.AUTH_RATE_LIMIT_MAX, windowMs = env.RATE_LIMIT_WINDOW_MS) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: 'RATE_LIMITED',
      message: 'Too many login attempts, please wait a minute.',
    },
  });
}
