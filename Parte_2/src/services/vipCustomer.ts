import { config } from '../config/env.js';
import { parseOrderPayload, qualifiesForVip, OrderParseError } from '../domain/order.js';
import type { ShopifyOrderPayload } from '../domain/types.js';
import { ensureCustomerTag } from '../shopify/customerTags.js';
import { logger } from '../lib/logger.js';

/**
 * Caso de uso: "si la orden supera los $500 USD, marca al cliente como VIP".
 *
 * Vive separado del transporte HTTP y del cliente de Shopify a propósito: aquí
 * solo está la decisión de negocio, y por eso se puede leer de arriba abajo sin
 * saber nada de Express ni de GraphQL.
 */

export type VipOutcome =
  | { status: 'tagged'; totalUsd: number; customerGid: string }
  | { status: 'already-tagged'; totalUsd: number; customerGid: string }
  | { status: 'below-threshold'; totalUsd: number }
  | { status: 'no-customer'; totalUsd: number }
  | { status: 'invalid-payload'; reason: string };

export async function processOrderCreated(
  payload: ShopifyOrderPayload,
  context: Record<string, unknown> = {},
): Promise<VipOutcome> {
  let order;
  try {
    order = parseOrderPayload(payload, config.business.fxRatesToUsd);
  } catch (error) {
    if (error instanceof OrderParseError) {
      // Un payload que no se puede interpretar no se arregla reintentando.
      logger.error('Payload de orden inválido, se descarta', { ...context, reason: error.message });
      return { status: 'invalid-payload', reason: error.message };
    }
    throw error;
  }

  const logContext = {
    ...context,
    orderId: order.orderId,
    orderName: order.orderName,
    totalUsd: order.totalUsd,
    originalAmount: order.originalAmount,
    originalCurrency: order.originalCurrency,
    amountSource: order.amountSource,
  };

  if (!qualifiesForVip(order, config.business.vipThresholdUsd)) {
    logger.info('Orden por debajo del umbral VIP, no se hace nada', {
      ...logContext,
      thresholdUsd: config.business.vipThresholdUsd,
    });
    return { status: 'below-threshold', totalUsd: order.totalUsd };
  }

  // Órdenes de invitado (guest checkout) no traen cliente: no hay a quién taggear.
  if (!order.customer) {
    logger.warn('Orden supera el umbral pero no tiene cliente asociado', logContext);
    return { status: 'no-customer', totalUsd: order.totalUsd };
  }

  logger.info('Orden califica para VIP, aplicando tag', {
    ...logContext,
    customerGid: order.customer.gid,
    tag: config.business.vipTag,
  });

  const result = await ensureCustomerTag(order.customer.gid, config.business.vipTag, logContext);

  if (result.applied) {
    logger.info('Tag VIP aplicado', { ...logContext, customerGid: order.customer.gid });
    return { status: 'tagged', totalUsd: order.totalUsd, customerGid: order.customer.gid };
  }

  return { status: 'already-tagged', totalUsd: order.totalUsd, customerGid: order.customer.gid };
}
