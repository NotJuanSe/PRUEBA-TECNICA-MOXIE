import { convertToUsd, selectAmountFromSet, MoneyParseError } from './money.ts';
import type { NormalizedOrder, ShopifyOrderPayload } from './types.ts';

export class OrderParseError extends Error {
  override name = 'OrderParseError';
}

/** Convierte un id numérico de la REST API al GID que espera GraphQL. */
function toCustomerGid(customer: ShopifyOrderPayload['customer']): string | null {
  if (!customer) return null;

  // El propio payload trae el GID listo en la mayoría de versiones de la API;
  // se prefiere ese antes que construirlo a mano.
  if (typeof customer.admin_graphql_api_id === 'string' && customer.admin_graphql_api_id.startsWith('gid://')) {
    return customer.admin_graphql_api_id;
  }

  const id = customer.id;
  if (typeof id === 'number' && Number.isFinite(id)) return `gid://shopify/Customer/${id}`;
  if (typeof id === 'string' && /^\d+$/.test(id.trim())) return `gid://shopify/Customer/${id.trim()}`;

  return null;
}

function parseTags(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  return raw.split(',').map((tag) => tag.trim()).filter(Boolean);
}

/**
 * Valida y normaliza el payload de `orders/create`.
 *
 * Toma el total de `current_total_price_set` (el total *actual*, que refleja
 * ediciones de la orden) y cae a `total_price_set` solo si el primero no viene.
 * Los campos planos `current_total_price` / `total_price` son el último recurso:
 * no traen moneda propia, así que se asume la moneda de la orden.
 */
export function parseOrderPayload(
  payload: ShopifyOrderPayload,
  fxRatesToUsd: Record<string, number>,
): NormalizedOrder {
  const rawId = payload.id;
  const orderId =
    typeof rawId === 'number' || (typeof rawId === 'string' && rawId.trim() !== '')
      ? String(rawId).trim()
      : null;

  if (!orderId) {
    throw new OrderParseError('El payload no trae un `id` de orden utilizable.');
  }

  const resolved =
    selectAmountFromSet(payload.current_total_price_set, 'current_total_price_set') ??
    selectAmountFromSet(payload.total_price_set, 'total_price_set') ??
    selectAmountFromSet(
      {
        presentment_money: {
          amount: payload.current_total_price ?? payload.total_price,
          currency_code: payload.currency,
        },
      },
      'current_total_price(flat)',
    );

  if (!resolved) {
    throw new OrderParseError(
      `La orden ${orderId} no trae un monto total válido en ningún money set conocido.`,
    );
  }

  let totalUsd: number;
  try {
    totalUsd = convertToUsd(resolved.amount, resolved.currency, fxRatesToUsd);
  } catch (error) {
    if (error instanceof MoneyParseError) {
      throw new OrderParseError(`Orden ${orderId}: ${error.message}`);
    }
    throw error;
  }

  const customerGid = toCustomerGid(payload.customer);

  return {
    orderId,
    orderName: typeof payload.name === 'string' ? payload.name : null,
    totalUsd,
    amountSource: resolved.source,
    originalAmount: resolved.amount,
    originalCurrency: resolved.currency,
    customer: customerGid
      ? {
          gid: customerGid,
          email: typeof payload.customer?.email === 'string' ? payload.customer.email : null,
          tags: parseTags(payload.customer?.tags),
        }
      : null,
  };
}

/**
 * La regla de negocio, aislada en una función pura y trivial de testear:
 * el umbral es **estricto** ("supera los $500"), así que una orden de
 * exactamente 500 USD no califica.
 */
export function qualifiesForVip(order: NormalizedOrder, thresholdUsd: number): boolean {
  return order.totalUsd > thresholdUsd;
}
