import express, { Router, type Request, type Response } from 'express';

import { verifyShopifyWebhook } from './verifyWebhook.js';
import { processOrderCreated } from '../services/vipCustomer.js';
import type { ShopifyOrderPayload } from '../domain/types.js';
import { logger, describeError } from '../lib/logger.js';
import type { IdempotencyStore } from '../processing/idempotency.js';
import type { JobQueue } from '../processing/queue.js';

/**
 * POST /api/webhooks/orders-create
 *
 * El handler hace lo mínimo indispensable de forma síncrona —validar firma,
 * parsear, deduplicar, encolar— y responde 200 enseguida. Si la lógica de
 * negocio corriera aquí dentro, una espera por throttling de la Admin API
 * agotaría el timeout de ~5s de Shopify, que marcaría la entrega como fallida y
 * la reintentaría *aunque el tag se hubiera aplicado bien*.
 */
export function createOrdersCreateRouter(deps: {
  queue: JobQueue;
  idempotency: IdempotencyStore;
}): Router {
  const router = Router();

  router.post(
    '/orders-create',
    // `express.raw` deja el body como Buffer intacto. Es el único parser montado
    // en esta ruta: `express.json()` a nivel de app destruiría el raw body y con
    // él la posibilidad de validar el HMAC.
    express.raw({ type: '*/*', limit: '2mb' }),
    verifyShopifyWebhook,
    (req: Request, res: Response) => {
      const webhookId = req.get('X-Shopify-Webhook-Id') ?? null;
      const topic = req.get('X-Shopify-Topic') ?? null;

      let payload: ShopifyOrderPayload;
      try {
        payload = JSON.parse((req.body as Buffer).toString('utf8')) as ShopifyOrderPayload;
      } catch (error) {
        // La firma era válida, así que el JSON roto no es un ataque sino un
        // problema real. Se responde 400 (no 401) y no se reintenta.
        logger.error('Webhook firmado pero con JSON inválido', { webhookId, ...describeError(error) });
        res.status(400).json({ error: 'Invalid JSON body' });
        return;
      }

      // Clave de idempotencia: el id de la entrega si viene, y si no el de la
      // orden, que también protege contra dos entregas distintas del mismo pedido.
      const orderId = payload.id != null ? String(payload.id) : null;
      const idempotencyKey = webhookId ?? (orderId ? `order:${orderId}` : null);

      if (!idempotencyKey) {
        logger.error('Webhook sin webhook-id ni order-id, imposible deduplicar', { topic });
        res.status(400).json({ error: 'Missing webhook id and order id' });
        return;
      }

      const context = { webhookId, topic, orderId, idempotencyKey };

      if (!deps.idempotency.claim(idempotencyKey)) {
        // Duplicado: se responde 200 igualmente. Un 4xx haría que Shopify
        // siguiera reintentando un evento que ya está resuelto.
        res.status(200).json({ status: 'duplicate-ignored' });
        return;
      }

      deps.queue.enqueue({
        id: idempotencyKey,
        run: async () => {
          const outcome = await processOrderCreated(payload, context);
          deps.idempotency.settle(idempotencyKey, 'done');
          logger.info('Webhook procesado', { ...context, outcome: outcome.status });
        },
        onGiveUp: (error) => {
          // Se libera la clave para que, si Shopify reintenta la entrega, el
          // servicio vuelva a intentarlo en vez de descartarla como duplicada.
          deps.idempotency.release(idempotencyKey);
          logger.error('No se pudo procesar el webhook tras agotar reintentos', {
            ...context,
            ...describeError(error),
          });
        },
      });

      logger.info('Webhook aceptado y encolado', { ...context, queue: deps.queue.stats });
      res.status(200).json({ status: 'accepted' });
    },
  );

  return router;
}
