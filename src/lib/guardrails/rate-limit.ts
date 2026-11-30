/** =========================================================================
 *  Límites de llamadas externas — ArquiRegula Chile (RF-19)
 *
 *  Timeout en toda llamada HTTP (incluida la lectura del cuerpo) y limitador
 *  de tasa por ventana deslizante. Los valores se configuran por entorno:
 *    LLM_TIMEOUT_MS (60000)      LLM_RATE_LIMIT_PER_MINUTE (30)
 *    WEB_TIMEOUT_MS (15000)      WEB_RATE_LIMIT_PER_MINUTE (30)
 * =========================================================================
 */

import { RateLimitError, TimeoutError } from "@/lib/observability/errors";

function envInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function getLlmTimeoutMs(): number {
  return envInt("LLM_TIMEOUT_MS", 60_000);
}

export function getWebTimeoutMs(): number {
  return envInt("WEB_TIMEOUT_MS", 15_000);
}

export function getLlmRateLimitPerMinute(): number {
  return envInt("LLM_RATE_LIMIT_PER_MINUTE", 30);
}

export function getWebRateLimitPerMinute(): number {
  return envInt("WEB_RATE_LIMIT_PER_MINUTE", 30);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Limitador de tasa de ventana deslizante: a lo sumo `max` adquisiciones por `windowMs`. */
export class RateLimiter {
  private timestamps: number[] = [];

  constructor(
    readonly max: number,
    readonly windowMs: number,
    private readonly maxWaitMs = 30_000,
  ) {}

  /** Reserva un cupo; espera si la ventana está llena y lanza `RateLimitError` si la espera excede `maxWaitMs`. */
  async acquire(): Promise<void> {
    const deadline = Date.now() + this.maxWaitMs;
    for (;;) {
      const now = Date.now();
      while (this.timestamps.length > 0 && this.timestamps[0] <= now - this.windowMs) this.timestamps.shift();
      if (this.timestamps.length < this.max) {
        this.timestamps.push(now);
        return;
      }
      const waitMs = this.timestamps[0] + this.windowMs - now;
      if (Date.now() + waitMs > deadline) {
        throw new RateLimitError(`Límite de tasa excedido: máximo ${this.max} llamadas cada ${this.windowMs} ms.`);
      }
      await sleep(Math.min(waitMs, 200));
    }
  }

  snapshot(): { used: number; max: number } {
    const now = Date.now();
    while (this.timestamps.length > 0 && this.timestamps[0] <= now - this.windowMs) this.timestamps.shift();
    return { used: this.timestamps.length, max: this.max };
  }

  reset(): void {
    this.timestamps = [];
  }
}

let llmLimiter: RateLimiter | null = null;
let webLimiter: RateLimiter | null = null;

/** Limitador compartido de las llamadas al LLM. */
export function getLlmRateLimiter(): RateLimiter {
  if (!llmLimiter) llmLimiter = new RateLimiter(getLlmRateLimitPerMinute(), 60_000);
  return llmLimiter;
}

/** Limitador compartido de las búsquedas web. */
export function getWebRateLimiter(): RateLimiter {
  if (!webLimiter) webLimiter = new RateLimiter(getWebRateLimitPerMinute(), 60_000);
  return webLimiter;
}

/** Reinicia los limitadores compartidos (tests). */
export function resetRateLimiters(): void {
  llmLimiter = null;
  webLimiter = null;
}

/**
 * Ejecuta `fn` con una señal que se aborta al vencer `timeoutMs`. Si el plazo
 * vence lanza `TimeoutError`. El plazo cubre todo lo que `fn` espere (incluida
 * la lectura del cuerpo de una respuesta).
 */
export async function withTimeout<T>(timeoutMs: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fn(controller.signal);
  } catch (err) {
    if (controller.signal.aborted) {
      throw new TimeoutError(`La llamada externa superó el tiempo máximo de ${timeoutMs} ms.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `fetch` + `response.json()` dentro de un mismo plazo. Si el plazo vence
 * (encabezados o cuerpo) lanza `TimeoutError`.
 */
export async function fetchJsonWithTimeout(url: string | URL, init: RequestInit, timeoutMs: number): Promise<unknown> {
  return withTimeout(timeoutMs, async (signal) => {
    const response = await fetch(url, { ...init, signal });
    return await response.json();
  });
}
