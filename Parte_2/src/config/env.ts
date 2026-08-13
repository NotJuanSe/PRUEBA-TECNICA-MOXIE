import 'dotenv/config';

/**
 * Carga y valida la configuración una sola vez, al arrancar.
 *
 * La idea es fallar en el boot con un mensaje claro si falta un secreto, en vez
 * de descubrirlo a mitad de un webhook en producción. Ningún secreto vive en el
 * código: todo entra por variables de entorno.
 */

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Falta la variable de entorno obligatoria ${name}. Copia .env.example a .env y complétala.`,
    );
  }
  return value;
}

function optionalNumber(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`La variable ${name} debe ser numérica, se recibió "${raw}".`);
  }
  return parsed;
}

function parseFxRates(raw: string | undefined): Record<string, number> {
  if (!raw?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('FX_RATES_TO_USD debe ser un JSON válido. Ej: {"EUR":1.09}');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('FX_RATES_TO_USD debe ser un objeto {MONEDA: tasa}.');
  }

  const rates: Record<string, number> = {};
  for (const [currency, rate] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      throw new Error(`FX_RATES_TO_USD["${currency}"] debe ser un número positivo.`);
    }
    rates[currency.toUpperCase()] = rate;
  }
  return rates;
}

export const config = {
  port: optionalNumber('PORT', 3000),
  logLevel: (process.env.LOG_LEVEL?.trim() ?? 'info') as 'debug' | 'info' | 'warn' | 'error',

  shopify: {
    webhookSecret: required('SHOPIFY_WEBHOOK_SECRET'),
    shopDomain: required('SHOPIFY_SHOP_DOMAIN').replace(/^https?:\/\//, '').replace(/\/$/, ''),
    adminAccessToken: required('SHOPIFY_ADMIN_ACCESS_TOKEN'),
    apiVersion: process.env.SHOPIFY_API_VERSION?.trim() || '2025-10',
  },

  business: {
    vipThresholdUsd: optionalNumber('VIP_THRESHOLD_USD', 500),
    vipTag: process.env.VIP_TAG?.trim() || 'VIP-Customer',
    fxRatesToUsd: parseFxRates(process.env.FX_RATES_TO_USD),
  },

  processing: {
    idempotencyTtlMs: optionalNumber('IDEMPOTENCY_TTL_MINUTES', 60) * 60_000,
    jobMaxAttempts: optionalNumber('JOB_MAX_ATTEMPTS', 5),
  },
} as const;

export type AppConfig = typeof config;
