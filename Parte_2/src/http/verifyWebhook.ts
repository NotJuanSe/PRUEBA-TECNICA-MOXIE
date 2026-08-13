import type { NextFunction, Request, Response } from 'express';

import { config } from '../config/env.js';
import { isValidShopifyHmac } from '../security/hmac.js';
import { logger } from '../lib/logger.js';

/**
 * Middleware que corta cualquier request que no venga firmado por Shopify.
 *
 * Va montado *después* de `express.raw()` y *antes* de cualquier parseo, para
 * que `req.body` siga siendo el Buffer exacto que Shopify firmó (ver el comentario
 * largo en `security/hmac.ts`).
 *
 * Todos los caminos de rechazo devuelven el mismo 401 sin cuerpo descriptivo:
 * decirle a quien sondea el endpoint *por qué* falló (header ausente vs. firma
 * incorrecta vs. body vacío) es regalarle información para afinar el ataque.
 * El detalle sí queda en los logs del servidor.
 */
export function verifyShopifyWebhook(req: Request, res: Response, next: NextFunction): void {
  const hmacHeader = req.get('X-Shopify-Hmac-Sha256');
  const rawBody = req.body as unknown;

  const requestContext = {
    webhookId: req.get('X-Shopify-Webhook-Id') ?? null,
    topic: req.get('X-Shopify-Topic') ?? null,
    shop: req.get('X-Shopify-Shop-Domain') ?? null,
  };

  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    logger.warn('Webhook rechazado: body vacío o ya parseado (raw body perdido)', requestContext);
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  if (!isValidShopifyHmac(rawBody, hmacHeader, config.shopify.webhookSecret)) {
    logger.warn('Webhook rechazado: HMAC inválido', {
      ...requestContext,
      // El nombre evita la palabra "hmac": el logger redacta esas claves, y aquí
      // solo se está loggeando un booleano, no la firma.
      signatureHeaderPresent: Boolean(hmacHeader),
      bodyBytes: rawBody.length,
    });
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  // Chequeo secundario: la firma es válida, pero si el dominio no es el de la
  // tienda configurada, algo está mal apuntado y no queremos actuar sobre él.
  const shopDomain = req.get('X-Shopify-Shop-Domain');
  if (shopDomain && shopDomain !== config.shopify.shopDomain) {
    logger.warn('Webhook rechazado: firmado pero de otra tienda', {
      ...requestContext,
      expectedShop: config.shopify.shopDomain,
    });
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  next();
}
