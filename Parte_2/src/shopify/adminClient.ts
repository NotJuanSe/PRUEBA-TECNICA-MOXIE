import { config } from '../config/env.ts';
import { logger, describeError } from '../lib/logger.ts';
import { sleep } from '../lib/sleep.ts';

/**
 * Cliente mínimo de la Admin API (GraphQL) con manejo de throttling.
 *
 * La Admin API GraphQL no limita por número de requests sino por **costo**:
 * cada tienda tiene un bucket de puntos que se rellena a una tasa fija
 * (`restoreRate`). Si un query cuesta más de lo disponible, Shopify responde
 * HTTP 200 con `errors[].extensions.code === 'THROTTLED'` — es decir, **un 200
 * que en realidad es un fallo**. Tratarlo como éxito es el bug clásico contra
 * esta API, así que aquí se inspecciona el body, no solo el status.
 *
 * Estrategia de reintentos:
 * - THROTTLED  → se espera lo que tarde el bucket en recuperar el costo del query.
 * - 429        → se respeta `Retry-After` si viene; si no, backoff exponencial.
 * - 5xx / red  → backoff exponencial con jitter.
 * - 4xx (401/403/422) → error permanente, no se reintenta (reintentar un token
 *   inválido solo gasta cuota y ruido de logs).
 */

export class ShopifyApiError extends Error {
  override name = 'ShopifyApiError';
  readonly retryable: boolean;
  readonly status: number | undefined;

  constructor(message: string, options: { retryable: boolean; status?: number; cause?: unknown }) {
    super(message, { cause: options.cause });
    this.retryable = options.retryable;
    this.status = options.status;
  }
}

interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

interface QueryCost {
  requestedQueryCost?: number;
  actualQueryCost?: number;
  throttleStatus?: ThrottleStatus;
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string; cost?: unknown } }>;
  extensions?: { cost?: QueryCost };
}

const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 15_000;
const REQUEST_TIMEOUT_MS = 10_000;

/** Backoff exponencial con jitter completo, para no sincronizar reintentos. */
function backoffDelay(attempt: number): number {
  const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (attempt - 1));
  return Math.round(Math.random() * ceiling);
}

/** Cuánto esperar para que el bucket recupere los puntos que costó el query. */
function throttleDelay(cost: QueryCost | undefined): number {
  const status = cost?.throttleStatus;
  if (!status || !status.restoreRate) return BASE_BACKOFF_MS;

  const needed = (cost?.requestedQueryCost ?? 0) - status.currentlyAvailable;
  if (needed <= 0) return BASE_BACKOFF_MS;

  return Math.min(MAX_BACKOFF_MS, Math.ceil((needed / status.restoreRate) * 1000) + 250);
}

function endpoint(): string {
  return `https://${config.shopify.shopDomain}/admin/api/${config.shopify.apiVersion}/graphql.json`;
}

async function singleRequest<T>(
  query: string,
  variables: Record<string, unknown>,
): Promise<{ body: GraphQLResponse<T>; status: number; retryAfter: number | null }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': config.shopify.adminAccessToken,
      },
      body: JSON.stringify({ query, variables }),
      signal: controller.signal,
    });

    const retryAfterHeader = response.headers.get('retry-after');
    const retryAfter = retryAfterHeader ? Number(retryAfterHeader) * 1000 : null;

    const text = await response.text();
    let body: GraphQLResponse<T>;
    try {
      body = text ? (JSON.parse(text) as GraphQLResponse<T>) : {};
    } catch {
      throw new ShopifyApiError(
        `La Admin API devolvió una respuesta no-JSON (status ${response.status}).`,
        { retryable: response.status >= 500, status: response.status },
      );
    }

    return {
      body,
      status: response.status,
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Ejecuta un query/mutation contra la Admin API y devuelve `data`.
 * Lanza `ShopifyApiError` cuando se agotan los reintentos o el error es permanente.
 */
export async function shopifyGraphQL<T>(
  query: string,
  variables: Record<string, unknown> = {},
  context: Record<string, unknown> = {},
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const { body, status, retryAfter } = await singleRequest<T>(query, variables);

      // --- Rate limit explícito -------------------------------------------
      if (status === 429) {
        const wait = retryAfter ?? backoffDelay(attempt);
        logger.warn('Admin API respondió 429, reintentando', { ...context, attempt, waitMs: wait });
        await sleep(wait);
        continue;
      }

      // --- Errores permanentes de autenticación / request ------------------
      if (status === 401 || status === 403) {
        throw new ShopifyApiError(
          `Admin API rechazó las credenciales (status ${status}). Revisa el access token y sus scopes.`,
          { retryable: false, status },
        );
      }
      if (status >= 400 && status < 500 && status !== 429) {
        throw new ShopifyApiError(
          `Admin API respondió ${status}: ${JSON.stringify(body.errors ?? body).slice(0, 500)}`,
          { retryable: false, status },
        );
      }
      if (status >= 500) {
        const wait = retryAfter ?? backoffDelay(attempt);
        logger.warn('Admin API respondió 5xx, reintentando', { ...context, attempt, status, waitMs: wait });
        await sleep(wait);
        continue;
      }

      // --- 200 con errores GraphQL ----------------------------------------
      if (body.errors?.length) {
        const throttled = body.errors.some((e) => e.extensions?.code === 'THROTTLED');
        if (throttled) {
          const wait = throttleDelay(body.extensions?.cost);
          logger.warn('Query throttleado por costo, esperando a que se recupere el bucket', {
            ...context,
            attempt,
            waitMs: wait,
            throttleStatus: body.extensions?.cost?.throttleStatus,
          });
          await sleep(wait);
          continue;
        }

        throw new ShopifyApiError(
          `Errores GraphQL: ${body.errors.map((e) => e.message).join('; ')}`,
          { retryable: false, status },
        );
      }

      if (!body.data) {
        throw new ShopifyApiError('La Admin API respondió sin `data` ni `errors`.', {
          retryable: true,
          status,
        });
      }

      logger.debug('Query a la Admin API ejecutado', {
        ...context,
        attempt,
        actualQueryCost: body.extensions?.cost?.actualQueryCost,
        available: body.extensions?.cost?.throttleStatus?.currentlyAvailable,
      });

      return body.data;
    } catch (error) {
      // Los errores permanentes salen de inmediato; el resto (red, timeout,
      // DNS, abort) se reintentan con backoff.
      if (error instanceof ShopifyApiError && !error.retryable) throw error;

      lastError = error;
      if (attempt === MAX_ATTEMPTS) break;

      const wait = backoffDelay(attempt);
      logger.warn('Fallo transitorio llamando a la Admin API, reintentando', {
        ...context,
        attempt,
        waitMs: wait,
        ...describeError(error),
      });
      await sleep(wait);
    }
  }

  throw new ShopifyApiError(
    `Se agotaron los ${MAX_ATTEMPTS} intentos contra la Admin API.`,
    { retryable: true, cause: lastError },
  );
}
