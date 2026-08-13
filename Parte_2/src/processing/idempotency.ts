import { logger } from '../lib/logger.ts';

/**
 * Registro de webhooks ya vistos, para no procesar dos veces el mismo evento.
 *
 * Shopify **garantiza at-least-once, no exactly-once**: reintenta hasta 8 veces
 * (~48h) si no recibe un 2xx a tiempo, y una entrega que respondió tarde puede
 * llegar duplicada aunque se haya procesado bien. Sin deduplicación, un pico de
 * reintentos se traduce en N llamadas idénticas a la Admin API, que es
 * exactamente donde está la cuota.
 *
 * La clave es `X-Shopify-Webhook-Id` (identifica el evento, estable entre
 * reintentos de la misma entrega) con fallback al id de la orden, que además
 * cubre el caso de dos entregas distintas del mismo pedido.
 *
 * Implementación en memoria a propósito, con TTL y barrido periódico. Es
 * suficiente para un proceso único y no obliga al evaluador a levantar Redis;
 * sus límites (no sobrevive reinicios, no se comparte entre instancias) están
 * documentados en el README junto con lo que haría en producción.
 */

export type EntryState = 'processing' | 'done' | 'failed';

interface Entry {
  state: EntryState;
  expiresAt: number;
}

export class IdempotencyStore {
  readonly #entries = new Map<string, Entry>();
  readonly #ttlMs: number;
  #sweeper: NodeJS.Timeout | null = null;

  constructor(ttlMs: number, sweepIntervalMs = 60_000) {
    this.#ttlMs = ttlMs;

    // `unref()` evita que el timer mantenga vivo el proceso al apagarlo.
    this.#sweeper = setInterval(() => this.sweep(), sweepIntervalMs);
    this.#sweeper.unref();
  }

  /**
   * Reserva la clave para procesarla. Devuelve `false` si ya estaba tomada,
   * lo que significa que este webhook es un duplicado.
   *
   * Es un "check-and-set" atómico por construcción: Node ejecuta este método de
   * principio a fin sin ceder el event loop, así que dos entregas simultáneas no
   * pueden reservar la misma clave.
   */
  claim(key: string): boolean {
    const existing = this.#entries.get(key);

    if (existing && existing.expiresAt > Date.now()) {
      logger.info('Webhook duplicado ignorado', { key, previousState: existing.state });
      return false;
    }

    this.#entries.set(key, { state: 'processing', expiresAt: Date.now() + this.#ttlMs });
    return true;
  }

  /** Marca el resultado final del procesamiento de una clave ya reservada. */
  settle(key: string, state: Exclude<EntryState, 'processing'>): void {
    const existing = this.#entries.get(key);
    if (!existing) return;
    existing.state = state;
  }

  /**
   * Libera la reserva. Se usa cuando el job falló de forma transitoria tras
   * agotar sus reintentos: así, si Shopify reintenta la entrega, el servicio
   * vuelve a intentarlo en vez de descartarla como duplicado.
   */
  release(key: string): void {
    this.#entries.delete(key);
  }

  sweep(): void {
    const now = Date.now();
    for (const [key, entry] of this.#entries) {
      if (entry.expiresAt <= now) this.#entries.delete(key);
    }
  }

  get size(): number {
    return this.#entries.size;
  }

  stop(): void {
    if (this.#sweeper) clearInterval(this.#sweeper);
    this.#sweeper = null;
  }
}
