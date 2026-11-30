/** =========================================================================
 *  Telemetría — registro por ejecución y trazas por paso — ArquiRegula Chile
 *  (RF-01 · RF-02 · RF-03 · RF-17 · RF-21)
 *
 *  `withRun` abre el registro de una ejecución y lo deja disponible para todo
 *  el código que corre dentro, mediante AsyncLocalStorage. Cualquier módulo
 *  interno (orquestador, herramientas, LLM, retriever) llama `trace(...)` o
 *  `startSpan(...)` sin necesidad de recibir el run: fuera de una ejecución
 *  son operaciones sin efecto.
 *
 *  Garantías:
 *    - El registro se escribe siempre (finally), incluso si la ejecución falla.
 *    - Escribir el registro nunca lanza hacia el llamador.
 *    - Todo texto pasa por enmascarado (RUT, correo, teléfono) y truncado.
 * =========================================================================
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { addCost, estimateCost } from "./cost";
import { classifyError, describe, isBlockError } from "./errors";
import { appendRecord, pruneLogs } from "./logstore";
import { detectPii, maskDeep, maskText, truncateForLog } from "./mask";
import { EMPTY_RESOURCE_USAGE, ResourceSampler } from "./resources";
import type {
  CostRecord,
  EntryPoint,
  ResourceUsage,
  RunRecord,
  RunStatus,
  ScenarioCategory,
  SpanKind,
  SpanRecord,
  TokenUsage,
} from "./types";
import { RUN_SCHEMA_VERSION, SPAN_SCHEMA_VERSION } from "./types";
import { getAgentVersion, getPromptVersion } from "./version";

const nowMs = (): number => Number(process.hrtime.bigint()) / 1e6;

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function envInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

/** Máximo de caracteres de la entrada que se guarda (minimización, RF-21). */
export function inputLogMaxChars(): number {
  return envInt("LOG_INPUT_MAX_CHARS", 500);
}

/** Máximo de caracteres de la salida que se guarda (minimización, RF-21). */
export function outputLogMaxChars(): number {
  return envInt("LOG_OUTPUT_MAX_CHARS", 1200);
}

// ---------------------------------------------------------------------------
// Paso (span)
// ---------------------------------------------------------------------------

type SpanSink = (record: SpanRecord) => void;

export class Span {
  readonly record: SpanRecord;
  private readonly startedMs = nowMs();
  private ended = false;

  constructor(
    sink: SpanSink | null,
    runId: string,
    parentSpanId: string | null,
    name: string,
    kind: SpanKind,
    inputSummary: Record<string, unknown>,
  ) {
    this.record = {
      schemaVersion: SPAN_SCHEMA_VERSION,
      spanId: randomUUID(),
      runId,
      parentSpanId,
      name,
      kind,
      startedAt: new Date().toISOString(),
      durationMs: 0,
      status: "ok",
      error: null,
      inputSummary,
      outputSummary: {},
    };
    this.sink = sink;
  }

  private readonly sink: SpanSink | null;

  /** Añade datos de salida (conteos, ids, tamaños; nunca cuerpos completos). */
  set(summary: Record<string, unknown>): void {
    Object.assign(this.record.outputSummary, summary);
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.record.durationMs = round(nowMs() - this.startedMs);
    if (this.sink) this.sink(this.record);
  }

  /** Cierra el paso con un error clasificado. */
  fail(err: unknown): void {
    if (this.ended) return;
    this.record.error = classifyError(err);
    this.record.status = isBlockError(err) ? "blocked" : "error";
    this.end();
  }
}

/** Paso sin efecto, usado cuando no hay ejecución activa. */
const NULL_SPAN = new Span(null, "", null, "noop", "postprocessing", {});

// ---------------------------------------------------------------------------
// Ejecución (run)
// ---------------------------------------------------------------------------

export interface RunInit {
  entryPoint: EntryPoint;
  scenario: {
    category: ScenarioCategory;
    caseId?: string | null;
    rep?: number | null;
    datasetVersion?: string | null;
  };
  params?: Record<string, unknown>;
  model?: { provider: string; name: string };
  inputText?: string;
}

export class ActiveRun {
  readonly record: RunRecord;
  private readonly sampler = new ResourceSampler();
  private readonly startedMs = nowMs();
  private readonly tools = new Set<string>();
  private readonly models = new Set<string>();
  private statusSet = false;
  private tokensInput = 0;
  private tokensOutput = 0;
  private tokensEstimated = false;
  private cost: CostRecord = { usd: 0, estimated: false, inputPer1M: 0, outputPer1M: 0 };
  private rootErrorSpans = 0;
  private rootBlockedSpans = 0;
  private errorSpans = 0;

  constructor(init: RunInit) {
    const inputText = init.inputText ?? "";
    const pii = detectPii(inputText);
    const logged = truncateForLog(maskText(inputText).text, inputLogMaxChars());
    const startedAt = new Date().toISOString();
    this.record = {
      schemaVersion: RUN_SCHEMA_VERSION,
      runId: randomUUID(),
      timestamp: startedAt,
      startedAt,
      endedAt: "",
      durationMs: 0,
      entryPoint: init.entryPoint,
      agentVersion: getAgentVersion(),
      promptVersion: getPromptVersion(),
      model: {
        provider: init.model?.provider ?? "",
        name: init.model?.name ?? "",
        version: "",
      },
      params: { ...(init.params ?? {}) },
      scenario: {
        category: init.scenario.category,
        caseId: init.scenario.caseId ?? null,
        rep: init.scenario.rep ?? null,
        datasetVersion: init.scenario.datasetVersion ?? null,
      },
      input: {
        text: logged.text,
        length: inputText.length,
        truncated: logged.truncated,
        hasPii: pii.hasPii,
        piiTypes: pii.types,
      },
      output: { text: "", length: 0, truncated: false },
      status: "success",
      error: null,
      tokens: { input: 0, output: 0, total: 0, estimated: false },
      cost: { usd: 0, estimated: false, inputPer1M: 0, outputPer1M: 0 },
      resources: EMPTY_RESOURCE_USAGE,
      toolsUsed: [],
      flaggedForReview: false,
      flagReasons: [],
      confidence: 1,
      evaluation: null,
      meta: {},
    };
    this.sampler.start();
  }

  get runId(): string {
    return this.record.runId;
  }

  /** Registra texto de salida (enmascarado y truncado). */
  setOutput(text: string): void {
    const logged = truncateForLog(maskText(text).text, outputLogMaxChars());
    this.record.output = { text: logged.text, length: text.length, truncated: logged.truncated };
  }

  setStatus(status: RunStatus): void {
    this.record.status = status;
    this.statusSet = true;
  }

  /** Marca la ejecución como fallida o bloqueada según el tipo del error. */
  markError(err: unknown): void {
    this.record.error = classifyError(err);
    this.record.status = isBlockError(err) ? "blocked" : "error";
    this.statusSet = true;
  }

  setReview(flagged: boolean, reasons: string[], confidence: number): void {
    this.record.flaggedForReview = flagged;
    this.record.flagReasons = reasons;
    this.record.confidence = round(confidence, 3);
  }

  setEvaluation(evaluation: RunRecord["evaluation"]): void {
    this.record.evaluation = evaluation;
  }

  setMeta(key: string, value: unknown): void {
    this.record.meta[key] = value;
  }

  /** Persiste un paso terminado y actualiza los contadores de errores. */
  noteSpan(record: SpanRecord): void {
    if (record.status === "error") {
      this.errorSpans += 1;
      if (record.parentSpanId === null) this.rootErrorSpans += 1;
    } else if (record.status === "blocked" && record.parentSpanId === null) {
      this.rootBlockedSpans += 1;
    }
    appendRecord("spans", record);
  }

  /** Pasos de primer nivel que terminaron con error (sin contar los anidados). */
  get rootErrorCount(): number {
    return this.rootErrorSpans;
  }

  /** Pasos de primer nivel bloqueados por guardrails. */
  get rootBlockedCount(): number {
    return this.rootBlockedSpans;
  }

  /** Total de pasos con error, incluidos los anidados. */
  get spanErrorCount(): number {
    return this.errorSpans;
  }

  addTool(name: string): void {
    this.tools.add(name);
  }

  /** Acumula el uso y costo de una llamada al LLM. */
  addLlmUsage(usage: TokenUsage, model: string): void {
    this.tokensInput += usage.input;
    this.tokensOutput += usage.output;
    this.tokensEstimated = this.tokensEstimated || usage.estimated;
    this.cost = addCost(this.cost, estimateCost(model, usage));
    this.models.add(model);
    this.record.model.version = [...this.models].join(", ");
  }

  /** Cierra el registro y lo escribe en `runs-*.jsonl`. */
  finish(): RunRecord {
    this.record.durationMs = round(nowMs() - this.startedMs);
    this.record.endedAt = new Date().toISOString();
    this.record.resources = this.sampler.stop();
    this.record.tokens = {
      input: this.tokensInput,
      output: this.tokensOutput,
      total: this.tokensInput + this.tokensOutput,
      estimated: this.tokensEstimated,
    };
    this.record.cost = { ...this.cost, usd: round(this.cost.usd, 8) };
    this.record.toolsUsed = [...this.tools];
    if (!this.statusSet) this.record.status = "success";
    appendRecord("runs", this.record);
    return this.record;
  }
}

// ---------------------------------------------------------------------------
// Contexto asíncrono
// ---------------------------------------------------------------------------

interface RunStore {
  run: ActiveRun;
}

const runStorage = new AsyncLocalStorage<RunStore>();
const spanStorage = new AsyncLocalStorage<Span>();

/** Ejecución activa en el contexto asíncrono actual, si la hay. */
export function currentRun(): ActiveRun | undefined {
  return runStorage.getStore()?.run;
}

/**
 * Abre el registro de una ejecución y ejecuta `fn` dentro de su contexto.
 * El registro se escribe en `finally`: un error nunca interrumpe el registro.
 */
export async function withRun<T>(run: ActiveRun, fn: (run: ActiveRun) => Promise<T>): Promise<T> {
  return runStorage.run({ run }, async () => {
    try {
      return await fn(run);
    } catch (err) {
      run.markError(err);
      throw err;
    } finally {
      try {
        run.finish();
      } catch (persistErr) {
        console.error("[telemetry] No se pudo escribir el registro de ejecución:", describe(persistErr));
      }
    }
  });
}

/** Abre un paso. Fuera de una ejecución devuelve un paso sin efecto. */
export function startSpan(
  name: string,
  kind: SpanKind,
  inputSummary: Record<string, unknown> = {},
): Span {
  const run = runStorage.getStore()?.run;
  if (!run) return NULL_SPAN;
  const parent = spanStorage.getStore() ?? null;
  return new Span((record) => run.noteSpan(record), run.runId, parent?.record.spanId ?? null, name, kind, inputSummary);
}

/**
 * Ejecuta `fn` dentro de un paso. Si `fn` lanza, el paso queda con el error
 * clasificado y la excepción se propaga.
 */
export async function trace<T>(
  name: string,
  kind: SpanKind,
  inputSummary: Record<string, unknown>,
  fn: (span: Span) => T | Promise<T>,
): Promise<T> {
  const run = runStorage.getStore()?.run;
  if (!run) return await fn(NULL_SPAN);

  const parent = spanStorage.getStore() ?? null;
  const span = new Span((record) => run.noteSpan(record), run.runId, parent?.record.spanId ?? null, name, kind, inputSummary);
  return spanStorage.run(span, async () => {
    try {
      const result = await fn(span);
      span.end();
      return result;
    } catch (err) {
      span.fail(err);
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// Inicialización (servidor y scripts)
// ---------------------------------------------------------------------------

let initialized = false;

function maskConsoleArg(arg: unknown): unknown {
  if (typeof arg === "string") return maskText(arg).text;
  if (arg instanceof Error) {
    const clone: Error = Object.create(Object.getPrototypeOf(arg));
    Object.assign(clone, arg);
    clone.message = maskText(arg.message).text;
    if (typeof clone.stack === "string") clone.stack = maskText(clone.stack).text;
    return clone;
  }
  if (arg && typeof arg === "object") {
    const prototype = Object.getPrototypeOf(arg);
    if (prototype === Object.prototype || prototype === null || Array.isArray(arg)) return maskDeep(arg);
  }
  return arg;
}

/** Enmascara datos personales en todo lo que el proceso imprima por consola (RF-17). */
export function installConsoleMasking(): void {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => original(...args.map(maskConsoleArg));
  }
}

/**
 * Inicializa la observabilidad: enmascara la consola y aplica la política de
 * retención. Idempotente. Se llama desde `instrumentation.ts` (servidor) y
 * desde los scripts.
 */
export function initObservability(): void {
  if (initialized) return;
  initialized = true;
  if (process.env.OBS_MASK_CONSOLE !== "0") installConsoleMasking();
  try {
    const result = pruneLogs();
    if (result.deletedFiles > 0 || result.deletedRecords > 0) {
      console.info(
        `[telemetry] Retención aplicada (${result.retentionDays} días): ${result.deletedRecords} registros y ${result.deletedFiles} archivos eliminados.`,
      );
    }
  } catch (err) {
    console.error("[telemetry] No se pudo aplicar la retención de logs:", describe(err));
  }
}
