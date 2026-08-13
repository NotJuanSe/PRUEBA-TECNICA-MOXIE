/**
 * Logger estructurado mínimo, con dos formatos de salida.
 *
 * No uso pino/winston a propósito: para un servicio de un endpoint, esto cubre
 * el caso y deja los logs listos para un agregador. Lo importante es que cada
 * línea sea parseable y trazable por `webhookId`.
 *
 * El formato se elige solo: **JSON por línea** cuando la salida va a un archivo,
 * un pipe o un colector de logs (`process.stdout.isTTY === false`), y una vista
 * legible con colores cuando hay una persona mirando una terminal. Así el
 * formato legible no cuesta nada en producción, donde nadie lo lee y donde el
 * JSON es lo que importa. `LOG_FORMAT=json|pretty` fuerza uno u otro.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const envLevel = (process.env.LOG_LEVEL?.trim() as Level) || 'info';
const threshold = LEVEL_WEIGHT[envLevel] ?? LEVEL_WEIGHT.info;

const formatEnv = process.env.LOG_FORMAT?.trim().toLowerCase();
const pretty =
  formatEnv === 'pretty' || (formatEnv !== 'json' && Boolean(process.stdout.isTTY));

// `NO_COLOR` es la convención estándar para desactivar color en herramientas CLI.
const useColor = pretty && !process.env.NO_COLOR;

/** Claves que nunca deben terminar en un log, aunque alguien las pase por error. */
const REDACTED_KEYS = /token|secret|password|authorization|hmac/i;

const ANSI = {
  reset: '\u001b[0m',
  dim: '\u001b[2m',
  bold: '\u001b[1m',
  gray: '\u001b[90m',
  red: '\u001b[31m',
  yellow: '\u001b[33m',
  cyan: '\u001b[36m',
} as const;

function paint(text: string, ...codes: string[]): string {
  return useColor ? `${codes.join('')}${text}${ANSI.reset}` : text;
}

const LEVEL_STYLE: Record<Level, { label: string; color: string }> = {
  debug: { label: 'DEBUG', color: ANSI.gray },
  info: { label: 'INFO ', color: ANSI.cyan },
  warn: { label: 'WARN ', color: ANSI.yellow },
  error: { label: 'ERROR', color: ANSI.red },
};

function redact(context: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    safe[key] = REDACTED_KEYS.test(key) ? '[redacted]' : value;
  }
  return safe;
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * Vista legible: hora, nivel y mensaje en una línea; el contexto debajo,
 * indentado y atenuado. El contexto de un webhook tiene ~8 claves, así que
 * meterlo en la misma línea que el mensaje lo volvería ilegible.
 */
function formatPretty(level: Level, message: string, context: Record<string, unknown>): string {
  const { label, color } = LEVEL_STYLE[level];
  const time = new Date().toTimeString().slice(0, 8);

  const head = `${paint(time, ANSI.gray)} ${paint(label, color, ANSI.bold)} ${message}`;

  const entries = Object.entries(context).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return head;

  // El stack va aparte: es multilínea y arruina la alineación del resto.
  const stack = typeof context.stack === 'string' ? context.stack : null;
  const inline = entries
    .filter(([key]) => key !== 'stack')
    .map(([key, value]) => `${paint(`${key}=`, ANSI.dim)}${formatValue(value)}`)
    .join(paint(' · ', ANSI.dim));

  const lines = [head];
  if (inline) lines.push(`         ${paint(inline, ANSI.gray)}`);
  if (stack) lines.push(paint(stack.split('\n').slice(1).join('\n'), ANSI.dim));

  return lines.join('\n');
}

function emit(level: Level, message: string, context: Record<string, unknown> = {}): void {
  if (LEVEL_WEIGHT[level] < threshold) return;

  const safeContext = redact(context);
  const line = pretty
    ? formatPretty(level, message, safeContext)
    : JSON.stringify({ ts: new Date().toISOString(), level, message, ...safeContext });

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
