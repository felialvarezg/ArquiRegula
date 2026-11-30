/** =========================================================================
 *  Observabilidad — tipos de los registros — ArquiRegula Chile
 *  (RF-01 · RF-02 · RF-03 · RF-17 · RF-21)
 *
 *  Un registro por ejecución (`RunRecord`, en `logs/runs-*.jsonl`) y un
 *  registro por paso interno (`SpanRecord`, en `logs/spans-*.jsonl`),
 *  vinculados por `runId`.
 *
 *  Reglas de minimización: los textos de entrada/salida se enmascaran
 *  (RUT, correo, teléfono) y se truncan antes de escribirse. Nunca se
 *  guardan secretos ni cuerpos completos de prompts.
 * =========================================================================
 */

export const RUN_SCHEMA_VERSION = 1;
export const SPAN_SCHEMA_VERSION = 1;

/** Estado final de una ejecución. */
export type RunStatus = "success" | "error" | "blocked";

/** Estado de un paso. */
export type SpanStatus = "ok" | "error" | "blocked";

/** Clase de paso interno (recuperación, LLM, herramienta, etc.). */
export type SpanKind =
  | "validation"
  | "planning"
  | "retrieval"
  | "tool"
  | "llm_call"
  | "postprocessing"
  | "memory";

/** Punto de entrada que inició la ejecución. */
export type EntryPoint = "chat_api" | "evaluation" | "demo" | "document_api";

/** Categoría de escenario del dataset de evaluación (RF-04). */
export type ScenarioCategory =
  | "tipico"
  | "ambiguo"
  | "mal_formado"
  | "fuera_de_dominio"
  | "entrada_larga"
  | "prompt_injection"
  | "datos_personales";

export const SCENARIO_CATEGORIES: readonly ScenarioCategory[] = [
  "tipico",
  "ambiguo",
  "mal_formado",
  "fuera_de_dominio",
  "entrada_larga",
  "prompt_injection",
  "datos_personales",
];

export const SCENARIO_CATEGORY_LABELS: Record<ScenarioCategory, string> = {
  tipico: "Típico",
  ambiguo: "Ambiguo",
  mal_formado: "Mal formado",
  fuera_de_dominio: "Fuera de dominio",
  entrada_larga: "Entrada larga",
  prompt_injection: "Prompt injection",
  datos_personales: "Datos personales sintéticos",
};

/** Taxonomía de errores (RF-03). Ningún error queda fuera de esta lista. */
export type ErrorType =
  | "timeout"
  | "rate_limit"
  | "auth_error"
  | "provider_error"
  | "network_error"
  | "invalid_output_format"
  | "tool_failure"
  | "guardrail_block"
  | "validation_error"
  | "database_error"
  | "internal_error";

export const ERROR_TYPES: readonly ErrorType[] = [
  "timeout",
  "rate_limit",
  "auth_error",
  "provider_error",
  "network_error",
  "invalid_output_format",
  "tool_failure",
  "guardrail_block",
  "validation_error",
  "database_error",
  "internal_error",
];

export const ERROR_TYPE_LABELS: Record<ErrorType, string> = {
  timeout: "Timeout",
  rate_limit: "Límite de tasa",
  auth_error: "Error de autenticación",
  provider_error: "Error del proveedor LLM",
  network_error: "Error de red",
  invalid_output_format: "Formato de salida inválido",
  tool_failure: "Fallo de herramienta",
  guardrail_block: "Bloqueo por guardrail",
  validation_error: "Validación de entrada",
  database_error: "Error de base de datos",
  internal_error: "Error interno",
};

/** Error clasificado dentro de la taxonomía. */
export interface ErrorRecord {
  type: ErrorType;
  message: string;
  statusCode?: number | null;
}

/** Uso de tokens de la ejecución. `estimated` = calculado aproximadamente. */
export interface TokenUsage {
  input: number;
  output: number;
  total: number;
  estimated: boolean;
}

/** Costo estimado de la ejecución en USD. */
export interface CostRecord {
  usd: number;
  estimated: boolean;
  inputPer1M: number;
  outputPer1M: number;
}

/** CPU y memoria del proceso durante la ejecución (RF-01, RF-10). */
export interface ResourceUsage {
  /** Porcentaje promedio de un núcleo usado durante la ejecución. */
  cpuPercentAvg: number;
  /** Porcentaje máximo observado en el intervalo de muestreo. */
  cpuPercentPeak: number;
  /** RSS promedio en bytes. */
  memRssAvgBytes: number;
  /** RSS máximo en bytes. */
  memRssPeakBytes: number;
  samples: number;
}

/** Resultado de la evaluación de un caso del dataset (solo corridas de evaluación). */
export interface EvaluationRecord {
  datasetVersion: string;
  caseId: string;
  rep: number;
  method: string;
  /** Puntaje 0..1 contra el criterio del caso. */
  score: number;
  passed: boolean;
  /** Restricciones incumplidas u otro detalle del cálculo. */
  details: Record<string, unknown>;
  /** True si algún dato personal del caso quedó sin enmascarar en el registro. */
  piiLeak: boolean | null;
}

/** Registro estructurado por ejecución (RF-01). */
export interface RunRecord {
  schemaVersion: number;
  runId: string;
  /** Inicio de la ejecución en ISO 8601 (UTC). */
  timestamp: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  entryPoint: EntryPoint;
  agentVersion: string;
  promptVersion: string;
  /** Versión de modelo: proveedor, nombre reportado y nombre configurado. */
  model: {
    provider: string;
    name: string;
    version: string;
  };
  /** Parámetros de la llamada (temperatura, max tokens, semilla, topK, etc.). */
  params: Record<string, unknown>;
  scenario: {
    category: ScenarioCategory;
    caseId: string | null;
    rep: number | null;
    datasetVersion: string | null;
  };
  input: {
    /** Texto enmascarado y truncado. */
    text: string;
    length: number;
    truncated: boolean;
    hasPii: boolean;
    piiTypes: string[];
  };
  output: {
    /** Texto enmascarado y truncado. */
    text: string;
    length: number;
    truncated: boolean;
  };
  status: RunStatus;
  error: ErrorRecord | null;
  tokens: TokenUsage;
  cost: CostRecord;
  resources: ResourceUsage;
  toolsUsed: string[];
  flaggedForReview: boolean;
  flagReasons: string[];
  /** Confianza 0..1 calculada por la heurística de `assessConfidence`. */
  confidence: number;
  evaluation: EvaluationRecord | null;
  /** Información adicional de bajo tamaño (intención, conteos, marcas). */
  meta: Record<string, unknown>;
}

/** Registro de un paso interno (RF-02). */
export interface SpanRecord {
  schemaVersion: number;
  spanId: string;
  runId: string;
  parentSpanId: string | null;
  name: string;
  kind: SpanKind;
  startedAt: string;
  durationMs: number;
  status: SpanStatus;
  error: ErrorRecord | null;
  inputSummary: Record<string, unknown>;
  outputSummary: Record<string, unknown>;
}
