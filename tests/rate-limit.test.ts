/**
 * RF-19 — Timeouts y límites de tasa en llamadas externas.
 */
import { RateLimiter, fetchJsonWithTimeout, getLlmRateLimiter, getLlmTimeoutMs, resetRateLimiters } from "../src/lib/guardrails/rate-limit";
import { RateLimitError, TimeoutError, classifyError } from "../src/lib/observability/errors";

const originalFetch = global.fetch;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ["LLM_TIMEOUT_MS", "LLM_RATE_LIMIT_PER_MINUTE"]) savedEnv[key] = process.env[key];
  resetRateLimiters();
});

afterEach(() => {
  global.fetch = originalFetch;
  for (const key of Object.keys(savedEnv)) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  resetRateLimiters();
});

describe("fetchJsonWithTimeout", () => {
  it("activa el timeout cuando el servidor no responde", async () => {
    global.fetch = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;

    await expect(fetchJsonWithTimeout("https://example.invalid", {}, 40)).rejects.toBeInstanceOf(TimeoutError);
  });

  it("activa el timeout cuando los encabezados llegan pero el cuerpo se cuelga", async () => {
    global.fetch = ((_url: unknown, init?: RequestInit) =>
      Promise.resolve({
        json: () =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      })) as unknown as typeof fetch;

    await expect(fetchJsonWithTimeout("https://example.invalid", {}, 40)).rejects.toThrow(/2000|40|tiempo/i);
  });

  it("devuelve el JSON cuando responde a tiempo y clasifica un timeout como tal", async () => {
    global.fetch = (() => Promise.resolve({ json: () => Promise.resolve({ ok: true }) })) as unknown as typeof fetch;
    await expect(fetchJsonWithTimeout("https://example.invalid", {}, 2000)).resolves.toEqual({ ok: true });

    global.fetch = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    const error = await fetchJsonWithTimeout("https://example.invalid", {}, 20).catch((err: unknown) => err);
    expect(classifyError(error).type).toBe("timeout");
  });

  it("propaga errores que no son timeout", async () => {
    global.fetch = (() => Promise.reject(new Error("fetch failed"))) as typeof fetch;
    await expect(fetchJsonWithTimeout("https://example.invalid", {}, 2000)).rejects.toThrow("fetch failed");
  });
});

describe("RateLimiter", () => {
  it("rechaza cuando se supera el cupo de la ventana y libera al expirar", async () => {
    const limiter = new RateLimiter(2, 300, 50);
    await limiter.acquire();
    await limiter.acquire();
    expect(limiter.snapshot()).toEqual({ used: 2, max: 2 });
    await expect(limiter.acquire()).rejects.toBeInstanceOf(RateLimitError);
    await new Promise((resolve) => setTimeout(resolve, 320));
    await expect(limiter.acquire()).resolves.toBeUndefined();
  });

  it("espera a que haya cupo si la espera cabe en maxWaitMs", async () => {
    const limiter = new RateLimiter(1, 120, 1000);
    await limiter.acquire();
    const started = Date.now();
    await limiter.acquire();
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
  });

  it("usa la configuración del entorno para el limitador del LLM", () => {
    process.env.LLM_RATE_LIMIT_PER_MINUTE = "5";
    process.env.LLM_TIMEOUT_MS = "1234";
    expect(getLlmRateLimiter()).toMatchObject({ max: 5, windowMs: 60_000 });
    expect(getLlmTimeoutMs()).toBe(1234);
  });
});
