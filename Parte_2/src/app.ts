import express, { type Application, type NextFunction, type Request, type Response } from 'express';

import { createOrdersCreateRouter } from './http/ordersCreateRoute.js';
import { logger, describeError } from './lib/logger.js';
import type { IdempotencyStore } from './processing/idempotency.js';
import type { JobQueue } from './processing/queue.js';

/**
 * Construye la app de Express.
 *
 * Nota deliberada: **no** hay un `app.use(express.json())` global. El parser
 * JSON se monta por ruta, y la ruta del webhook usa `express.raw()` en su lugar.
 * Un `express.json()` global sería la forma más fácil de romper en silencio la
 * validación del HMAC más adelante, cuando alguien agregue un endpoint nuevo.
 */
export function createApp(deps: { queue: JobQueue; idempotency: IdempotencyStore }): Application {
  const app = express();

  // Shopify llega vía túnel (ngrok/Cloudflare): confiar en el proxy hace que
  // `req.ip` sea la IP real y no la del túnel.
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      queue: deps.queue.stats,
      idempotencyEntries: deps.idempotency.size,
    });
  });

  app.use('/api/webhooks', createOrdersCreateRouter(deps));

  app.use((req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found', path: req.path });
  });

  // Handler de errores final: nada debería llegar aquí, pero si algo llega, se
  // loggea completo y al cliente solo le vuelve un mensaje genérico.
  app.use((error: Error, req: Request, res: Response, _next: NextFunction) => {
    logger.error('Error no controlado en el pipeline HTTP', {
      path: req.path,
      ...describeError(error),
    });
    if (res.headersSent) return;
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
