/**
 * Logger estructurado mínimo (JSON por línea).
 *
 * No uso pino/winston a propósito: para un servicio de un endpoint, una función
 * de ~30 líneas cubre el caso y deja el output listo para un agregador de logs.
 * Lo importante es que cada línea sea parseable y trazable por webhookId.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const envLevel = (process.env.LOG_LEVEL?.trim() as Level) || 'info';
const threshold = LEVEL_WEIGHT[envLevel] ?? LEVEL_WEIGHT.info;

/** Claves que nunca deben terminar en un log, aunque alguien las pase por error. */
const REDACTED_KEYS = /token|secret|password|authorization|hmac/i;

function redact(context: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    safe[key] = REDACTED_KEYS.test(key) ? '[redacted]' : value;
  }
  return safe;
}

function emit(level: Level, message: string, context: Record<string, unknown> = {}): void {
  if (LEVEL_WEIGHT[level] < threshold) return;

  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    message,
    ...redact(context),
  });

  if (level === 'error' || level === 'warn') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export const logger = {
  debug: (message: string, context?: Record<string, unknown>) => emit('debug', message, context),
  info: (message: string, context?: Record<string, unknown>) => emit('info', message, context),
  warn: (message: string, context?: Record<string, unknown>) => emit('warn', message, context),
  error: (message: string, context?: Record<string, unknown>) => emit('error', message, context),
};

/** Serializa un error para loggearlo sin perder el stack ni romper el JSON. */
export function describeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return { errorName: error.name, errorMessage: error.message, stack: error.stack };
  }
  return { errorMessage: String(error) };
}
