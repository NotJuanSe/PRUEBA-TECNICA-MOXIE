import { setTimeout as delay } from 'node:timers/promises';

/** Espera `ms` milisegundos sin bloquear el event loop. */
export function sleep(ms: number): Promise<void> {
  return delay(Math.max(0, ms));
}
