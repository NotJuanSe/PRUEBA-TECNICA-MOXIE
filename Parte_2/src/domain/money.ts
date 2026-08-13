import type { ShopifyMoney, ShopifyMoneySet } from './types.ts';

/**
 * Normalización de dinero.
 *
 * Shopify manda los montos como **string** (`"750.00"`) y no siempre en USD: un
 * mismo pedido trae `shop_money` (moneda de la tienda) y `presentment_money`
 * (moneda en la que el comprador vio y pagó el precio). Comparar
 * `"750.00" > "500"` como strings es una comparación lexicográfica: daría falso
 * para `"1000.00"` (porque `"1" < "5"`) y verdadero para `"60.00"`. Por eso todo
 * pasa por aquí antes de tocar la regla de negocio.
 */

export interface ResolvedAmount {
  amount: number;
  currency: string;
  /** Campo del payload del que salió el monto (para logging/auditoría). */
  source: string;
}

export class MoneyParseError extends Error {
  override name = 'MoneyParseError';
}

/**
 * Castea un monto de Shopify a número.
 *
 * Acepta string o number, rechaza NaN/Infinity/negativos y strings vacíos.
 * No uso `parseFloat` porque `parseFloat("750abc")` devuelve 750 en silencio:
 * `Number()` devuelve NaN, que es lo que quiero para poder rechazarlo.
 */
export function parseMoneyAmount(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw !== 'string') return null;

  const trimmed = raw.trim();
  if (trimmed === '') return null;

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;

  return parsed;
}

function readMoney(money: ShopifyMoney | null | undefined): ResolvedAmount | null {
  if (!money) return null;

  const amount = parseMoneyAmount(money.amount);
  const currency = typeof money.currency_code === 'string' ? money.currency_code.toUpperCase() : '';

  if (amount === null || currency.length !== 3) return null;
  return { amount, currency, source: '' };
}

/**
 * Elige qué monto de un money set usar.
 *
 * Preferencia: si alguno de los dos ya viene en USD se usa ese (es un valor
 * exacto de Shopify, mejor que cualquier conversión propia). Si ninguno está en
 * USD, se usa `presentment_money`, que es lo que el cliente realmente pagó, y la
 * conversión la resuelve `convertToUsd`.
 */
export function selectAmountFromSet(
  set: ShopifyMoneySet | null | undefined,
  setName: string,
): ResolvedAmount | null {
  const presentment = readMoney(set?.presentment_money);
  const shop = readMoney(set?.shop_money);

  if (presentment?.currency === 'USD') {
    return { ...presentment, source: `${setName}.presentment_money` };
  }
  if (shop?.currency === 'USD') {
    return { ...shop, source: `${setName}.shop_money` };
  }
  if (presentment) {
    return { ...presentment, source: `${setName}.presentment_money` };
  }
  if (shop) {
    return { ...shop, source: `${setName}.shop_money` };
  }
  return null;
}

/**
 * Convierte a USD usando las tasas configuradas por entorno.
 *
 * Deliberadamente simple: una tabla de tasas en `.env`. En producción esto sería
 * un cliente de un proveedor de FX con caché y fecha de la tasa; la firma de la
 * función está pensada para poder sustituir la implementación sin tocar la
 * lógica de negocio. Si no hay tasa para la moneda, lanza en vez de asumir 1:1,
 * porque asumir paridad marcaría VIP a clientes que no lo son (o al revés).
 */
export function convertToUsd(
  amount: number,
  currency: string,
  ratesToUsd: Record<string, number>,
): number {
  const code = currency.toUpperCase();
  if (code === 'USD') return amount;

  const rate = ratesToUsd[code];
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    throw new MoneyParseError(
      `No hay tasa de conversión configurada para ${code}. Agrégala a FX_RATES_TO_USD.`,
    );
  }

  // Se redondea a centavos para que el umbral se evalúe sobre un valor estable
  // y no sobre la cola binaria del float.
  return Math.round(amount * rate * 100) / 100;
}
