import { createApp } from './app.js';
import { config } from './config/env.js';
import { logger, describeError } from './lib/logger.js';
import { IdempotencyStore } from './processing/idempotency.js';
import { JobQueue } from './processing/queue.js';

/**
 * Punto de entrada: cablea las dependencias, levanta el servidor y se apaga
 * de forma ordenada.
 */

const idempotency = new IdempotencyStore(config.processing.idempotencyTtlMs);
const queue = new JobQueue({ concurrency: 4, maxAttempts: config.processing.jobMaxAttempts });

const app = createApp({ queue, idempotency });

const server = app.listen(config.port, () => {
  logger.info('Servicio de webhooks escuchando', {
    port: config.port,
    shop: config.shopify.shopDomain,
    apiVersion: config.shopify.apiVersion,
    vipThresholdUsd: config.business.vipThresholdUsd,
    vipTag: config.business.vipTag,
    endpoint: `POST http://localhost:${config.port}/api/webhooks/orders-create`,
  });
});

/**
 * Apagado ordenado: se deja de aceptar conexiones nuevas y se le da tiempo a la
 * cola de terminar los jobs en vuelo. Sin esto, un deploy dejaría a medias
 * webhooks que ya respondieron 200 — y Shopify nunca los reintentaría, porque
 * desde su punto de vista la entrega fue exitosa.
 */
async function shutdown(signal: string): Promise<void> {
  logger.info('Apagando el servicio', { signal, queue: queue.stats });

  server.close();

  const drained = await queue.drain(15_000);
  if (!drained) {
    logger.warn('Quedaron jobs sin terminar al apagar', { queue: queue.stats });
  }

  idempotency.stop();
  process.exit(drained ? 0 : 1);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

// Un error no capturado no debe tumbar el proceso en silencio: se loggea con
// contexto para que quede rastro en el agregador de logs.
process.on('unhandledRejection', (reason) => {
  logger.error('Promesa rechazada sin manejar', describeError(reason));
});
process.on('uncaughtException', (error) => {
  logger.error('Excepción no capturada', describeError(error));
});
