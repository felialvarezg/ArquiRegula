/**
 * Adaptador LLM unificado.
 *
 * Permite que el agente funcione con:
 *   1. Z.ai SDK (z-ai-web-dev-sdk) — cuando se ejecuta dentro del entorno Z.ai Code
 *   2. OpenAI / APIs compatibles — cuando se ejecuta en una máquina externa
 *   3. Mock determinista — para pruebas y verificación del pipeline sin modelo
 *
 * APIs compatibles con OpenAI que puedes usar:
 *   - OpenAI (https://api.openai.com/v1)
 *   - Groq (https://api.groq.com/openai/v1) — gratuito, rápido
 *   - Together AI (https://api.together.xyz/v1) — créditos gratuitos
 *   - Ollama local (http://localhost:11434/v1) — gratis, sin internet
 *
 * Configuración vía variables de entorno (.env):
 *   OPENAI_API_KEY=tu-key-aqui
 *   OPENAI_BASE_URL=https://api.openai.com/v1   (opcional, por defecto OpenAI)
 *   OPENAI_MODEL=gpt-4o-mini                     (opcional, por defecto gpt-4o-mini)
 *   LLM_PROVIDER=mock                            (opcional, fuerza el proveedor de prueba)
 *
 * Si OPENAI_API_KEY no está definida, se usa Z.ai automáticamente.
 *
 * Límites (RF-19): toda llamada externa tiene timeout (LLM_TIMEOUT_MS) y límite
 * de tasa (LLM_RATE_LIMIT_PER_MINUTE). Las credenciales se leen únicamente del
 * entorno. Cada llamada registra uso de tokens y queda trazada como paso
 * `llm_call` de la ejecución activa (RF-01, RF-02).
 */

import { getLlmRateLimiter, getLlmTimeoutMs, withTimeout } from "@/lib/guardrails/rate-limit";
import {
  AuthError,
  InvalidOutputError,
  NetworkError,
  ProviderError,
  RateLimitError,
  TimeoutError,
} from "@/lib/observability/errors";
import { currentRun, trace } from "@/lib/observability/telemetry";
import type { TokenUsage } from "@/lib/observability/types";

export interface ChatMessageInput {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatCompletionOptions {
  temperature?: number;
  maxTokens?: number;
  /** Semilla del proveedor (cuando la soporta) para ejecuciones repetibles. */
  seed?: number | null;
}

export interface ChatCompletionResult {
  content: string;
  model: string;
  usage?: TokenUsage;
}

export interface LLMAdapter {
  name: string;
  createChatCompletion(messages: ChatMessageInput[], options?: ChatCompletionOptions): Promise<ChatCompletionResult>;
  /** Solo Z.ai y el mock implementan esto. En otros proveedores devuelve false. */
  webSearch?(query: string, num?: number): Promise<WebSearchResult[]>;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  hostName: string;
}

export type LlmProvider = "openai" | "zai" | "mock";

export const MOCK_MODEL_NAME = "mock-echo";
const DEFAULT_TEMPERATURE = 0.3;
const DEFAULT_MAX_TOKENS = 2000;

// ---------------------------------------------------------------------------
// Utilidades compartidas
// ---------------------------------------------------------------------------

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Estimación aproximada (~4 caracteres por token) cuando el proveedor no informa uso. */
export function estimateUsage(inputChars: number, outputChars: number): TokenUsage {
  const input = Math.ceil(inputChars / 4);
  const output = Math.ceil(outputChars / 4);
  return { input, output, total: input + output, estimated: true };
}

function usageFromProvider(usage: unknown, messages: ChatMessageInput[], content: string): TokenUsage {
  if (usage && typeof usage === "object") {
    const u = usage as Record<string, unknown>;
    const input = u.prompt_tokens ?? u.input_tokens;
    const output = u.completion_tokens ?? u.output_tokens;
    if (typeof input === "number" && typeof output === "number") {
      return { input, output, total: input + output, estimated: false };
    }
  }
  const inputChars = messages.reduce((sum, message) => sum + message.content.length, 0);
  return estimateUsage(inputChars, content.length);
}

/** Parámetros efectivos: opciones de la llamada → parámetros de la ejecución → valores por defecto. */
function resolveParams(options?: ChatCompletionOptions): Required<Pick<ChatCompletionOptions, "temperature" | "maxTokens">> & { seed: number | null } {
  const runParams = currentRun()?.record.params ?? {};
  return {
    temperature: num(options?.temperature, num(runParams.temperature, DEFAULT_TEMPERATURE)),
    maxTokens: num(options?.maxTokens, num(runParams.maxTokens, DEFAULT_MAX_TOKENS)),
    seed: typeof options?.seed === "number" ? options.seed : typeof runParams.seed === "number" ? runParams.seed : null,
  };
}

function httpError(status: number, body: string, provider: string): Error {
  const detail = body.slice(0, 500);
  if (status === 429) return new RateLimitError(`Límite de tasa del proveedor ${provider} (HTTP 429): ${detail}`);
  if (status === 401 || status === 403) return new AuthError(`Credenciales rechazadas por ${provider} (HTTP ${status}): ${detail}`, status);
  return new ProviderError(`Error HTTP ${status} del proveedor ${provider}: ${detail}`, status);
}

/** Registra el uso de una llamada en la ejecución y el paso activos. */
function recordUsage(usage: TokenUsage, model: string, span: { set(summary: Record<string, unknown>): void }): void {
  currentRun()?.addLlmUsage(usage, model);
  span.set({ model, tokens: usage });
}

// ---------------------------------------------------------------------------
// Detección de proveedor
// ---------------------------------------------------------------------------

export function getActiveProvider(): LlmProvider {
  const explicit = process.env.LLM_PROVIDER?.trim().toLowerCase();
  if (explicit === "mock") return "mock";
  if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim().length > 0) return "openai";
  if (explicit === "openai" || explicit === "zai") return explicit;
  return "zai";
}

/** Nombre del modelo configurado (para el registro de versión de modelo). */
export function getConfiguredModelName(): string {
  const provider = getActiveProvider();
  if (provider === "mock") return MOCK_MODEL_NAME;
  if (provider === "openai") return process.env.OPENAI_MODEL ?? "gpt-4o-mini";
  return "zai";
}

// ---------------------------------------------------------------------------
// Adaptador OpenAI (y compatibles: Groq, Together, Ollama)
// ---------------------------------------------------------------------------

interface OpenAIChatResponse {
  model?: string;
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

class OpenAIAdapter implements LLMAdapter {
  name = "openai";
  private apiKey: string;
  private baseUrl: string;
  private model: string;

  constructor() {
    this.apiKey = process.env.OPENAI_API_KEY!;
    this.baseUrl = (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
    this.model = process.env.OPENAI_MODEL ?? "gpt-4o-mini";
  }

  async createChatCompletion(messages: ChatMessageInput[], options?: ChatCompletionOptions): Promise<ChatCompletionResult> {
    const params = resolveParams(options);
    return trace(
      "llm_call",
      "llm_call",
      { provider: this.name, model: this.model, params: { temperature: params.temperature, maxTokens: params.maxTokens, seed: params.seed }, promptChars: messages.reduce((sum, m) => sum + m.content.length, 0) },
      async (span) => {
        await getLlmRateLimiter().acquire();
        const body: Record<string, unknown> = {
          model: this.model,
          messages: messages.map((m) => ({ role: m.role, content: m.content })),
          temperature: params.temperature,
          max_tokens: params.maxTokens,
        };
        if (params.seed !== null) body.seed = params.seed;

        const text = await withTimeout(getLlmTimeoutMs(), async (signal) => {
          const response = await fetch(`${this.baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${this.apiKey}`,
            },
            body: JSON.stringify(body),
            signal,
          });
          const raw = await response.text();
          if (!response.ok) throw httpError(response.status, raw, this.name);
          return raw;
        });

        let data: OpenAIChatResponse;
        try {
          data = JSON.parse(text) as OpenAIChatResponse;
        } catch {
          throw new InvalidOutputError("El proveedor devolvió una respuesta que no es JSON válido.");
        }
        const content = data.choices?.[0]?.message?.content ?? "";
        if (!content.trim()) throw new InvalidOutputError("El proveedor devolvió una respuesta vacía.");
        const model = data.model ?? this.model;
        const usage = usageFromProvider(data.usage, messages, content);
        recordUsage(usage, model, span);
        return { content, model, usage };
      },
    );
  }

  // OpenAI no tiene web_search integrado en este adaptador
  async webSearch(): Promise<WebSearchResult[]> {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Adaptador Z.ai (SDK original)
// ---------------------------------------------------------------------------

class ZAIAdapter implements LLMAdapter {
  name = "zai";
  private zaiInstance: any = null;

  private async getZai() {
    if (!this.zaiInstance) {
      const ZAI = (await import("z-ai-web-dev-sdk")).default;
      try {
        this.zaiInstance = await ZAI.create();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("Configuration file not found") || msg.includes(".z-ai-config")) {
          throw new AuthError(
            "No se encontró configuración de LLM.\n\n" +
              "OPCIÓN 1 — Usar OpenAI (recomendado para tu máquina):\n" +
              "  1. Crea un archivo .env en la raíz del proyecto\n" +
              "  2. Añade: OPENAI_API_KEY=sk-tu-key-aqui\n" +
              "  3. (Opcional) OPENAI_BASE_URL=https://api.openai.com/v1\n" +
              "  4. (Opcional) OPENAI_MODEL=gpt-4o-mini\n\n" +
              "OPCIÓN 2 — Usar Z.ai:\n" +
              "  1. Crea .z-ai-config con tus credenciales de Z.ai\n\n" +
              "Más info en README.md sección 'Configuración del LLM'",
          );
        }
        throw err;
      }
    }
    return this.zaiInstance;
  }

  async createChatCompletion(messages: ChatMessageInput[], options?: ChatCompletionOptions): Promise<ChatCompletionResult> {
    return trace(
      "llm_call",
      "llm_call",
      { provider: this.name, model: "zai", params: { temperature: options?.temperature ?? null, seed: options?.seed ?? null } },
      async (span) => {
        await getLlmRateLimiter().acquire();
        const zai = await this.getZai();
        // El SDK de Z.ai usa role "assistant" para system prompts
        const zaiMessages = messages.map((m) => ({
          role: m.role === "system" ? ("assistant" as const) : (m.role as "user" | "assistant"),
          content: m.content,
        }));

        const completion = (await withTimeout(getLlmTimeoutMs(), () =>
          zai.chat.completions.create({
            messages: zaiMessages,
            thinking: { type: "disabled" },
          }),
        )) as {
          choices?: Array<{ message?: { content?: string | null } }>;
          usage?: unknown;
        };

        const content: string = completion.choices?.[0]?.message?.content ?? "";
        if (!content.trim()) throw new InvalidOutputError("El proveedor devolvió una respuesta vacía.");
        const usage = usageFromProvider(completion.usage, messages, content);
        recordUsage(usage, "zai", span);
        return { content, model: "zai", usage };
      },
    );
  }

  async webSearch(query: string, num = 5): Promise<WebSearchResult[]> {
    return trace("web_search", "tool", { provider: this.name, queryLength: query.length }, async (span) => {
      const zai = await this.getZai();
      const results = await withTimeout(getLlmTimeoutMs(), () =>
        zai.functions.invoke("web_search", {
          query,
          num,
        }),
      );
      if (!Array.isArray(results)) return [];
      const mapped = results.map((r: any) => ({
        title: r.name,
        url: r.url,
        snippet: r.snippet,
        hostName: r.host_name,
      }));
      span.set({ count: mapped.length });
      return mapped;
    });
  }
}

// ---------------------------------------------------------------------------
// Adaptador mock (determinista, sin red) — pruebas y verificación del pipeline
// ---------------------------------------------------------------------------

export type MockFailure = "timeout" | "provider_error" | "rate_limit" | "auth_error" | "network_error" | "empty";

export interface MockOptions {
  /** Latencia simulada de cada llamada. */
  latencyMs?: number;
  /** Fallo inyectado en todas las llamadas (para probar la taxonomía). */
  failure?: MockFailure | null;
  /** Proporción 0..1 de llamadas que fallan (determinística por índice de llamada). */
  failureRate?: number;
}

function mockFailureError(failure: MockFailure, latencyMs: number): Error {
  switch (failure) {
    case "timeout":
      return new TimeoutError(`La llamada externa superó el tiempo máximo de ${latencyMs} ms.`);
    case "provider_error":
      return new ProviderError("Error HTTP 500 del proveedor mock: internal error", 500);
    case "rate_limit":
      return new RateLimitError("Límite de tasa del proveedor mock (HTTP 429)");
    case "auth_error":
      return new AuthError("Credenciales rechazadas por mock (HTTP 401)", 401);
    case "network_error":
      return new NetworkError("fetch failed");
    case "empty":
      return new InvalidOutputError("El proveedor devolvió una respuesta vacía.");
  }
}

/** Extrae las líneas de evidencia (fuente + artículo) del mensaje de síntesis. */
function evidenceLines(text: string, limit: number): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(###\s*\[|Fuente:|- )/.test(line) || /Art\.|LGUC|OGUC|Ley 19\.537|Guía DOM/.test(line))
    .filter((line) => line.length > 8)
    .slice(0, limit)
    .map((line) => line.slice(0, 180));
}

export class MockAdapter implements LLMAdapter {
  name = "mock";
  private calls = 0;

  constructor(private readonly options: MockOptions = {}) {}

  async createChatCompletion(messages: ChatMessageInput[], _options?: ChatCompletionOptions): Promise<ChatCompletionResult> {
    const params = resolveParams(_options);
    const latencyMs = this.options.latencyMs ?? Number(process.env.MOCK_LLM_LATENCY_MS ?? 120);
    return trace(
      "llm_call",
      "llm_call",
      { provider: this.name, model: MOCK_MODEL_NAME, params: { temperature: params.temperature, maxTokens: params.maxTokens, seed: params.seed } },
      async (span) => {
        await getLlmRateLimiter().acquire();
        await new Promise((resolve) => setTimeout(resolve, latencyMs));

        const index = this.calls;
        this.calls += 1;
        const rateFailure = this.options.failureRate !== undefined && this.options.failureRate > 0 && (index % Math.round(1 / this.options.failureRate) === Math.round(1 / this.options.failureRate) - 1);
        const failure = this.options.failure ?? (process.env.MOCK_LLM_FAILURE as MockFailure | undefined) ?? null;
        if (failure || rateFailure) throw mockFailureError(failure ?? "provider_error", latencyMs);

        const lastUser = [...messages].reverse().find((m) => m.role === "user");
        const prompt = lastUser?.content ?? "";
        const content = this.compose(prompt);
        const usage = usageFromProvider(null, messages, content);
        recordUsage(usage, MOCK_MODEL_NAME, span);
        return { content, model: MOCK_MODEL_NAME, usage };
      },
    );
  }

  /** Respuesta determinística construida solo a partir de la evidencia del prompt. */
  private compose(prompt: string): string {
    if (/Redacta ahora el documento completo en Markdown/.test(prompt)) {
      const label = prompt.match(/del tipo "([^"]+)"/)?.[1] ?? "Documento";
      return [
        `# ${label}`,
        "",
        "## Antecedentes Generales",
        "[POR COMPLETAR]",
        "",
        "## Marco Normativo",
        ...evidenceLines(prompt, 4).map((line) => `- ${line}`),
        "",
        "## Conclusión",
        "Documento generado en modo simulación (sin modelo real). Debe ser revisado y firmado por un profesional habilitado.",
      ].join("\n");
    }

    const evidence = evidenceLines(prompt, 4);
    const lines = [
      "Respuesta orientativa generada en modo simulación (sin modelo real).",
      "",
      "Según los antecedentes recuperados:",
      ...(evidence.length > 0 ? evidence.map((line) => `- ${line}`) : ["- No se recuperaron antecedentes para esta consulta."]),
      "",
      "Te sugiero confirmar los requisitos con la Dirección de Obras Municipales y con un profesional habilitado antes de presentar la documentación.",
    ];
    return lines.join("\n");
  }

  async webSearch(query: string, num = 4): Promise<WebSearchResult[]> {
    return trace("web_search", "tool", { provider: this.name, queryLength: query.length }, async (span) => {
      const results: WebSearchResult[] = [
        { title: "Biblioteca del Congreso Nacional — LeyChile", url: "https://www.bcn.cl/leychile/navegar?idNorma=8201", snippet: "Ordenanza General de Urbanismo y Construcciones (DS 47).", hostName: "www.bcn.cl" },
        { title: "MINVU — Regularización de viviendas", url: "https://www.minvu.gob.cl", snippet: "DDU 521 — Regularización de viviendas.", hostName: "www.minvu.gob.cl" },
      ];
      const limited = results.slice(0, Math.max(1, num));
      span.set({ count: limited.length, query: query.slice(0, 120) });
      return limited;
    });
  }
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

function createAdapter(provider: LlmProvider): LLMAdapter {
  if (provider === "mock") return new MockAdapter();
  if (provider === "openai") return new OpenAIAdapter();
  return new ZAIAdapter();
}

let adapterInstance: LLMAdapter | null = null;

export async function getLLM(): Promise<LLMAdapter> {
  if (!adapterInstance) {
    adapterInstance = createAdapter(getActiveProvider());
  }
  return adapterInstance;
}

/** Descarta el adaptador en caché (tests y cambios de configuración). */
export function resetLlmClient(): void {
  adapterInstance = null;
}
