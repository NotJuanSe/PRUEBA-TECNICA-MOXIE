/**
 * Tipos del subconjunto del payload de `orders/create` que este servicio usa.
 *
 * A propósito NO modelo la orden completa: el payload de Shopify tiene ~100
 * campos y modelarlos todos sería ruido. Todo lo que viene de la red se tipa
 * como opcional porque el payload es entrada externa, no un contrato que yo
 * controle: la validación real ocurre en `parseOrderPayload`.
 */

export interface ShopifyMoney {
  amount?: string | number | null;
  currency_code?: string | null;
}

export interface ShopifyMoneySet {
  shop_money?: ShopifyMoney | null;
  presentment_money?: ShopifyMoney | null;
}

export interface ShopifyCustomer {
  id?: number | string | null;
  admin_graphql_api_id?: string | null;
  email?: string | null;
  tags?: string | null;
}

export interface ShopifyOrderPayload {
  id?: number | string | null;
  admin_graphql_api_id?: string | null;
  name?: string | null;
  currency?: string | null;
  /** Total actual de la orden (refleja ediciones/devoluciones). El que se debe usar. */
  current_total_price_set?: ShopifyMoneySet | null;
  /** Total original. Solo se usa como respaldo si el anterior no viene. */
  total_price_set?: ShopifyMoneySet | null;
  current_total_price?: string | null;
  total_price?: string | null;
  customer?: ShopifyCustomer | null;
}

/** Orden ya validada y normalizada: lo único que la lógica de negocio consume. */
export interface NormalizedOrder {
  orderId: string;
  orderName: string | null;
  totalUsd: number;
  /** De dónde salió el monto, para poder auditar la decisión desde los logs. */
  amountSource: string;
  originalAmount: number;
  originalCurrency: string;
  customer: {
    gid: string;
    email: string | null;
    tags: string[];
  } | null;
}
