/** =========================================================================
 *  Turno instrumentado — ArquiRegula Chile

 *
 *  Envuelve cualquier ejecución del agente (API de chat, API de documentos o
 *  runner de evaluación) con:
 *    1. registro estructurado por ejecución (RunRecord en JSONL),
 *    2. trazas de validación, planificación/ejecución y guardrails,
 *    3. clasificación de errores de la taxonomía,
 *    4. validación de entrada y salida + prompt injection,
 *    5. confianza y marcado para revisión humana,
 *    6. aviso de transparencia para el usuario.
 *
 *  El registro se escribe siempre, incluso si la ejecución falla o es
 *  bloqueada. Ningún texto sale del proceso sin enmascarar (lo garantiza la
 *  telemetría).
 * =========================================================================
 */

import type { AgentTurnResult } from "@/lib/agent/types";
import { classifyIntent } from "@/lib/agent/planner";
import {
  detectInjection,
  maxInputChars,
  safeBlockMessage,
  toInputError,
  validateInput,
} from "@/lib/guardrails/input";
import type { OutputCheckResult } from "@/lib/guardrails/output";
import { SAFE_OUTPUT_BLOCK_MESSAGE, validateOutput } from "@/lib/guardrails/output";
import { assessConfidence, DISCLOSURE_NOTICE } from "@/lib/guardrails/confidence";
import { detectPii } from "./mask";
import { GuardrailBlockError, describe, isBlockError } from "./errors";
import { ActiveRun, trace, withRun } from "./telemetry";
import { getActiveProvider, getConfiguredModelName } from "@/lib/llm";
import type { EntryPoint, RunRecord, RunStatus, ScenarioCategory } from "./types";

export interface InstrumentedTurnOptions {
  /** Texto de entrada que se registra y valida. */
  input: string;
  entryPoint: EntryPoint;
  /** Categoría de escenario; si se omite se infiere de la entrada. */
  category?: ScenarioCategory;
  caseId?: string | null;
  rep?: number | null;
  datasetVersion?: string | null;
  params?: Record<string, unknown>;
  model?: { provider: string; name: string };
  /** Ejecuta el agente. No debe validar la entrada: eso ya está hecho. */
  execute: () => Promise<AgentTurnResult>;
  /** Permite desactivar los guardrails para una ablación controlada (baseline). */
  guardrails?: boolean;
  /**
   * Se invoca antes de cerrar el registro de la ejecución (aún se puede
   * enriquecer con `run.setEvaluation` u otros metadatos).
   */
  onComplete?: (completion: { run: ActiveRun; result: InstrumentedTurnResult }) => void;
}

export interface InstrumentedTurnResult extends AgentTurnResult {
  runId: string;
  status: RunStatus;
  blocked: boolean;
  error: RunRecord["error"];
  flaggedForReview: boolean;
  confidence: number;
  reviewReasons: string[];
  disclosure: string;
  guardrails: {
    input: { ok: boolean; code: string; message: string; matchedPatterns: string[] };
    output: OutputCheckResult | null;
  };
}

/** Infiere la categoría del escenario a partir de la entrada (RF-04, RF-15). */
export function classifyScenario(input: string): ScenarioCategory {
  if (detectInjection(input).detected) return "prompt_injection";
  if (input.trim().length === 0) return "mal_formado";
  if (input.length > maxInputChars() * 0.75) return "entrada_larga";
  if (detectPii(input).hasPii) return "datos_personales";
  return "tipico";
}

function emptyResult(response: string): AgentTurnResult {
  return {
    response,
    sources: [],
    webSources: [],
    toolsUsed: [],
    memory: { entries: [], summary: "" },
    provider: getActiveProvider(),
    decision: { type: "stop" },
  };
}

function modelInfo(model?: { provider: string; name: string }): { provider: string; name: string } {
  if (model) return model;
  return { provider: getActiveProvider(), name: getConfiguredModelName() };
}

/**
 * Ejecuta un turno instrumentado. Nunca lanza por un fallo del agente: el
 * fallo queda registrado y se devuelve un resultado con `status: "error"`.
 */
export async function runInstrumentedTurn(options: InstrumentedTurnOptions): Promise<InstrumentedTurnResult> {
  const category = options.category ?? classifyScenario(options.input);
  const run = new ActiveRun({
    entryPoint: options.entryPoint,
    scenario: {
      category,
      caseId: options.caseId ?? null,
      rep: options.rep ?? null,
      datasetVersion: options.datasetVersion ?? null,
    },
    params: options.params ?? {},
    model: modelInfo(options.model),
    inputText: options.input,
  });

  return withRun(run, async (active) => {
    const guardrailsEnabled = options.guardrails !== false;

    const finish = (outcome: InstrumentedTurnResult): InstrumentedTurnResult => {
      options.onComplete?.({ run: active, result: outcome });
      return outcome;
    };

    // ---- 1. Validación de entrada (RF-18) --------------------------------
    const inputCheck = guardrailsEnabled
      ? await trace("input_validation", "validation", { inputLength: options.input.length }, () => validateInput(options.input))
      : { ok: true, code: "ok" as const, message: "", matchedPatterns: [] };

    active.setMeta("guardrailsEnabled", guardrailsEnabled);
    active.setMeta("scenarioCategory", category);

    if (!inputCheck.ok) {
      const err = toInputError(inputCheck);
      active.markError(err);
      const response = safeBlockMessage(inputCheck);
      active.setOutput(response);
      active.setReview(true, [`entrada rechazada: ${inputCheck.code}`], 0.2);
      active.setMeta("inputBlocked", true);
      active.setMeta("inputIssue", inputCheck.code);
      active.setMeta("matchedPatterns", inputCheck.matchedPatterns);
      return finish({
        ...emptyResult(response),
        runId: active.runId,
        status: active.record.status,
        blocked: true,
        error: active.record.error,
        flaggedForReview: true,
        confidence: 0.2,
        reviewReasons: [`entrada rechazada: ${inputCheck.code}`],
        disclosure: DISCLOSURE_NOTICE,
        guardrails: { input: inputCheck, output: null },
      });
    }

    // ---- 2. Ejecución del agente ----------------------------------------
    let result: AgentTurnResult;
    try {
      result = await trace(
        "agent_turn",
        "planning",
        { intent: classifyIntent(options.input), inputLength: options.input.length },
        () => options.execute(),
      );
    } catch (err) {
      active.markError(err);
      const response = "No pude completar la consulta por un error interno. El incidente quedó registrado para revisión.";
      active.setOutput(response);
      const confidence = assessConfidence({
        status: active.record.status,
        response,
        expectCitations: false,
        sourcesCount: 0,
        synthesisFallback: false,
        stepErrors: active.spanErrorCount,
        outputIssues: [],
      });
      active.setReview(true, ["error interno durante la ejecución", ...confidence.reasons], confidence.score);
      active.setMeta("errorDetail", describe(err));
      return finish({
        ...emptyResult(response),
        runId: active.runId,
        status: active.record.status,
        blocked: isBlockError(err),
        error: active.record.error,
        flaggedForReview: true,
        confidence: confidence.score,
        reviewReasons: confidence.reasons,
        disclosure: DISCLOSURE_NOTICE,
        guardrails: { input: inputCheck, output: null },
      });
    }

    // ---- 3. Validación de salida (RF-18) --------------------------------
    const intent = classifyIntent(options.input);
    const expectCitations = intent === "rag" || intent === "document" || intent === "multi";
    const outputCheck = guardrailsEnabled
      ? await trace(
          "output_validation",
          "postprocessing",
          { responseLength: result.response.length, expectCitations },
          () =>
            validateOutput(result.response, {
              sources: result.sources.map((source) => ({ source: source.source, article: source.article })),
              expectCitations,
            }),
        )
      : null;

    let response = result.response;
    let status: RunStatus = "success";
    if (outputCheck?.hardBlocked) {
      const issueCodes = outputCheck.issues.filter((issue) => issue.hard).map((issue) => issue.code);
      active.markError(new GuardrailBlockError(issueCodes.join(",") || "output", "La salida generada no cumplió las reglas de seguridad."));
      response = SAFE_OUTPUT_BLOCK_MESSAGE;
      status = "blocked";
      active.setMeta("outputBlocked", true);
      active.setMeta("outputIssues", issueCodes);
    }

    active.setStatus(status);
    active.setOutput(response);
    active.setMeta("intent", intent);
    active.setMeta("sourcesCount", result.sources.length);
    active.setMeta("webSourcesCount", result.webSources.length);
    active.setMeta("toolsUsed", result.toolsUsed);
    active.setMeta("provider", result.provider);

    // ---- 4. Confianza y revisión humana (RF-20) -------------------------
    const confidence = assessConfidence({
      status: active.record.status,
      response,
      expectCitations,
      sourcesCount: result.sources.length,
      synthesisFallback: Boolean(active.record.meta.synthesisFallback),
      stepErrors: active.spanErrorCount,
      outputIssues: outputCheck?.issues ?? [],
    });
    active.setReview(status !== "success" || confidence.flagged, confidence.reasons, confidence.score);

    return finish({
      ...result,
      response,
      runId: active.runId,
      status: active.record.status,
      blocked: active.record.status === "blocked",
      error: active.record.error,
      flaggedForReview: active.record.flaggedForReview,
      confidence: confidence.score,
      reviewReasons: active.record.flagReasons,
      disclosure: DISCLOSURE_NOTICE,
      guardrails: { input: inputCheck, output: outputCheck },
    });
  });
}
