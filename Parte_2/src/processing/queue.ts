import { logger, describeError } from '../lib/logger.js';
import { sleep } from '../lib/sleep.js';

/**
 * Cola de trabajos en proceso, con concurrencia limitada y reintentos.
 *
 * Existe para poder responder 200 en milisegundos: Shopify corta la entrega a
 * los ~5 segundos y la marca como fallida, y llamar a la Admin API (con sus
 * reintentos y esperas por throttling) puede tardar bastante más. El handler
 * HTTP solo valida, deduplica y encola; el trabajo real ocurre después.
 *
 * La concurrencia limitada no es decoración: sin ella, un pico de 200 órdenes
 * dispara 200 requests simultáneos a la Admin API, agota el bucket de costo y
 * convierte un pico de tráfico en una tormenta de 429.
 */

export interface Job {
  /** Identificador legible para trazar el job en los logs. */
  id: string;
  run: () => Promise<void>;
  /** Se llama cuando el job falla definitivamente tras agotar los intentos. */
  onGiveUp?: (error: unknown) => void;
}

export interface QueueOptions {
  concurrency?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
}

export class JobQueue {
  readonly #pending: Job[] = [];
  readonly #concurrency: number;
  readonly #maxAttempts: number;
  readonly #baseBackoffMs: number;
  #active = 0;
  #draining = false;

  constructor({ concurrency = 4, maxAttempts = 5, baseBackoffMs = 1_000 }: QueueOptions = {}) {
    this.#concurrency = concurrency;
    this.#maxAttempts = maxAttempts;
    this.#baseBackoffMs = baseBackoffMs;
  }

  enqueue(job: Job): void {
    if (this.#draining) {
      logger.warn('Job rechazado: la cola se está vaciando por shutdown', { jobId: job.id });
      return;
    }
    this.#pending.push(job);
    queueMicrotask(() => this.#pump());
  }

  get stats(): { pending: number; active: number } {
    return { pending: this.#pending.length, active: this.#active };
  }

  #pump(): void {
    while (this.#active < this.#concurrency && this.#pending.length > 0) {
      const job = this.#pending.shift();
      if (!job) break;

      this.#active += 1;
      void this.#execute(job).finally(() => {
        this.#active -= 1;
        this.#pump();
      });
    }
  }

  async #execute(job: Job): Promise<void> {
    for (let attempt = 1; attempt <= this.#maxAttempts; attempt += 1) {
      try {
        await job.run();
        return;
      } catch (error) {
        // Un error marcado como no reintentable (credenciales, payload inválido)
        // no mejora reintentando: se abandona de inmediato.
        const permanent = isPermanent(error);

        if (permanent || attempt === this.#maxAttempts) {
          logger.error('Job abandonado', {
            jobId: job.id,
            attempt,
            permanent,
            ...describeError(error),
          });
          job.onGiveUp?.(error);
          return;
        }

        const wait = Math.round(Math.random() * this.#baseBackoffMs * 2 ** (attempt - 1));
        logger.warn('Job falló, reintentando', { jobId: job.id, attempt, waitMs: wait, ...describeError(error) });
        await sleep(wait);
      }
    }
  }

  /** Espera a que se vacíe la cola (usado en el apagado ordenado y en tests). */
  async drain(timeoutMs = 15_000): Promise<boolean> {
    this.#draining = true;
    const deadline = Date.now() + timeoutMs;

    while ((this.#pending.length > 0 || this.#active > 0) && Date.now() < deadline) {
      await sleep(50);
    }

    const drained = this.#pending.length === 0 && this.#active === 0;
    this.#draining = false;
    return drained;
  }
}

function isPermanent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'retryable' in error &&
    (error as { retryable: unknown }).retryable === false
  );
}
