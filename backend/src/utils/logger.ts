import { env } from '../config/env.js';

export type LogLevel = 'info' | 'warn' | 'error';

export function logJson(
  level: LogLevel,
  msg: string,
  meta: Record<string, unknown> = {}
): void {
  if (env.NODE_ENV === 'test' && level === 'info') {
    return;
  }
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    msg,
    service: 'manasvi-foods-backend',
    ...meta,
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
