/**
 * Agregación de métricas desde los logs — ArquiRegula Chile
 * (RF-06 · RF-07 · RF-08 · RF-09 · RF-10 · RF-11 · RF-12)
 *
 * Todas las funciones son puras sobre `RunRecord[]` y `SpanRecord[]`: el
 * dashboard, los scripts y las pruebas recalculan exactamente lo mismo que
 * quedó persistido en JSONL.
 */

import { normalizeText } from "@/lib/evaluation/scoring";
import { ERROR_TYPES, SCENARIO_CATEGORIES } from "@/lib/observability/types";
import type { ErrorType, RunRecord, SpanRecord } from "@/lib/observability/types";
import type {
  AccuracyBreakdown,
  Anomaly,
  BottleneckAnalysis,
  ConsistencyBreakdown,
  ConsistencyCase,
  ErrorBreakdown,
  FailurePattern,
  LatencySeriesPoint,
  LatencyStats,
  MetricsFilter,
  MetricsSummary,
  ResourceAggregate,
  StepBottleneck,
} from "./types";

const round = (value: number, digits = 2): number => {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const mean = (values: number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(0, Math.min(1, p)) * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (rank - lower);
}

export function latencyStats(values: number[]): LatencyStats {
  if (values.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };
  }
  return {
    count: values.length,
    min: round(Math.min(...values)),
    p50: round(percentile(values, 0.5)),
    p95: round(percentile(values, 0.95)),
    p99: round(percentile(values, 0.99)),
    max: round(Math.max(...values)),
    mean: round(mean(values)),
  };
}

function variance(values: number[]): number {
  if (values.length === 0) return 0;
  const average = mean(values);
  return mean(values.map((value) => (value - average) ** 2));
}

function byCategory(runs: RunRecord[], category: string): RunRecord[] {
  return runs.filter((run) => run.scenario.category === category);
}

/** Aplica los filtros del dashboard (RF-15) a las ejecuciones. */
export function filterRuns(runs: RunRecord[], filter: MetricsFilter = {}): RunRecord[] {
  const from = filter.from ? filter.from.getTime() : Number.NEGATIVE_INFINITY;
  const to = filter.to ? filter.to.getTime() : Number.POSITIVE_INFINITY;
  return runs.filter((run) => {
    const time = Date.parse(run.timestamp);
    if (Number.isNaN(time) || time < from || time > to) return false;
    if (filter.category && filter.category !== "all" && run.scenario.category !== filter.category) return false;
    if (filter.version && filter.version !== "all" && run.agentVersion !== filter.version) return false;
    if (filter.entryPoint && filter.entryPoint !== "all" && run.entryPoint !== filter.entryPoint) return false;
    if (filter.review === "flagged" && !run.flaggedForReview) return false;
    if (filter.review === "not_flagged" && run.flaggedForReview) return false;
    return true;
  });
}

export function filterSpans(spans: SpanRecord[], runIds: Set<string>): SpanRecord[] {
  return spans.filter((span) => runIds.has(span.runId));
}

function computeAccuracy(runs: RunRecord[]): MetricsSummary["accuracy"] {
  const evaluated = runs.filter((run) => run.evaluation !== null);
  const byCategory: Record<string, AccuracyBreakdown> = {};
  const byMethod: Record<string, { runs: number; score: number; passRate: number }> = {};

  for (const category of [...new Set(evaluated.map((run) => run.scenario.category))]) {
    const categoryRuns = evaluated.filter((run) => run.scenario.category === category);
    const caseIds = new Set(categoryRuns.map((run) => run.evaluation!.caseId));
    byCategory[category] = {
      score: round(mean(categoryRuns.map((run) => run.evaluation!.score)), 4),
      passRate: round(
        categoryRuns.filter((run) => run.evaluation!.passed).length / categoryRuns.length,
        4,
      ),
      evaluatedRuns: categoryRuns.length,
      cases: caseIds.size,
      reps: categoryRuns.length,
      failedRunIds: categoryRuns
        .filter((run) => !run.evaluation!.passed)
        .slice(0, 20)
        .map((run) => run.runId),
    };
  }

  for (const method of [...new Set(evaluated.map((run) => run.evaluation!.method))]) {
    const methodRuns = evaluated.filter((run) => run.evaluation!.method === method);
    byMethod[method] = {
      runs: methodRuns.length,
      score: round(mean(methodRuns.map((run) => run.evaluation!.score)), 4),
      passRate: round(
        methodRuns.filter((run) => run.evaluation!.passed).length / methodRuns.length,
        4,
      ),
    };
  }

  return {
    overall: evaluated.length === 0 ? 0 : round(mean(evaluated.map((run) => run.evaluation!.score)), 4),
    passRate:
      evaluated.length === 0
        ? 0
        : round(evaluated.filter((run) => run.evaluation!.passed).length / evaluated.length, 4),
    evaluatedRuns: evaluated.length,
    byCategory,
    byMethod,
  };
}

function computeConsistency(runs: RunRecord[]): ConsistencyBreakdown {
  const evaluated = runs.filter((run) => run.evaluation !== null);
  const groups = new Map<string, RunRecord[]>();
  for (const run of evaluated) {
    const caseId = run.evaluation!.caseId;
    const list = groups.get(caseId) ?? [];
    list.push(run);
    groups.set(caseId, list);
  }

  const byCase: ConsistencyCase[] = [];
  for (const [caseId, group] of groups) {
    const normalized = group.map((run) => normalizeText(run.output.text));
    const frequencies = new Map<string, number>();
    for (const text of normalized) frequencies.set(text, (frequencies.get(text) ?? 0) + 1);
    const agreement = Math.max(...frequencies.values()) / group.length;
    const scores = group.map((run) => run.evaluation!.score);
    byCase.push({
      caseId,
      category: group[0].scenario.category,
      reps: group.length,
      agreement: round(agreement, 4),
      scoreVariance: round(variance(scores), 6),
      meanScore: round(mean(scores), 4),
      runIds: group.slice(0, 10).map((run) => run.runId),
    });
  }
  byCase.sort((a, b) => `${a.category}-${a.caseId}`.localeCompare(`${b.category}-${b.caseId}`));

  const byCategoryAgreement: Record<string, number[]> = {};
  for (const item of byCase) {
    (byCategoryAgreement[item.category] ??= []).push(item.agreement);
  }
  const byCategory: Record<string, number> = {};
  for (const [category, values] of Object.entries(byCategoryAgreement)) {
    byCategory[category] = round(mean(values), 4);
  }

  return {
    agreement: byCase.length === 0 ? 0 : round(mean(byCase.map((item) => item.agreement)), 4),
    cases: byCase.length,
    byCategory,
    byCase,
  };
}

function computeErrors(runs: RunRecord[], spans: SpanRecord[]): ErrorBreakdown {
  const byType: Record<string, number> = {};
  for (const type of ERROR_TYPES) byType[type] = 0;

  const byCategory: Record<string, { runs: number; errors: number; rate: number }> = {};
  for (const category of SCENARIO_CATEGORIES) {
    const categoryRuns = byCategoryList(runs, category);
    byCategory[category] = {
      runs: categoryRuns.length,
      errors: 0,
      rate: 0,
    };
  }

  let failed = 0;
  let blocked = 0;
  for (const run of runs) {
    const category = run.scenario.category;
    const bucket = (byCategory[category] ??= { runs: 0, errors: 0, rate: 0 });
    const hasError = run.status !== "success";
    if (hasError) {
      const type: ErrorType = run.error?.type ?? (run.status === "blocked" ? "guardrail_block" : "internal_error");
      byType[type] = (byType[type] ?? 0) + 1;
      bucket.errors += 1;
      if (run.status === "blocked") blocked += 1;
      else failed += 1;
    }
  }
  for (const category of Object.keys(byCategory)) {
    const bucket = byCategory[category];
    bucket.rate = bucket.runs === 0 ? 0 : round(bucket.errors / bucket.runs, 4);
  }

  const spanErrorsByKind: Record<string, number> = {};
  let spanErrors = 0;
  for (const span of spans) {
    if (span.status === "error" || span.status === "blocked") {
      spanErrors += 1;
      spanErrorsByKind[span.kind] = (spanErrorsByKind[span.kind] ?? 0) + 1;
    }
  }

  const totalErrorRuns = failed + blocked;
  return {
    totalErrorRuns,
    failed,
    blocked,
    rate: runs.length === 0 ? 0 : round(totalErrorRuns / runs.length, 4),
    byType,
    byCategory,
    spanErrors,
    spanErrorsByKind,
  };
}

function byCategoryList(runs: RunRecord[], category: string): RunRecord[] {
  return runs.filter((run) => run.scenario.category === category);
}

function computeLatency(
  runs: RunRecord[],
  spans: SpanRecord[],
): MetricsSummary["latency"] {
  const overall = latencyStats(runs.map((run) => run.durationMs));
  const byCat: Record<string, LatencyStats> = {};
  for (const category of SCENARIO_CATEGORIES) {
    const categoryRuns = byCategory(runs, category);
    if (categoryRuns.length > 0) byCat[category] = latencyStats(categoryRuns.map((run) => run.durationMs));
  }

  const byStepKind: Record<string, LatencyStats> = {};
  const stepByCategory: Record<string, Record<string, LatencyStats>> = {};
  for (const span of spans) {
    (byStepKind[span.kind] ??= { count: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 });
    const run = runs.find((item) => item.runId === span.runId);
    if (!run) continue;
    const category = run.scenario.category;
    const categoryMap = (stepByCategory[category] ??= {});
    (categoryMap[span.kind] ??= { count: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 });
  }
  for (const kind of Object.keys(byStepKind)) {
    byStepKind[kind] = latencyStats(spans.filter((span) => span.kind === kind).map((span) => span.durationMs));
  }
  for (const category of Object.keys(stepByCategory)) {
    for (const kind of Object.keys(stepByCategory[category])) {
      stepByCategory[category][kind] = latencyStats(
        spans
          .filter((span) => span.kind === kind)
          .filter((span) => runs.find((run) => run.runId === span.runId)?.scenario.category === category)
          .map((span) => span.durationMs),
      );
    }
  }

  const buckets = new Map<string, number[]>();
  for (const run of runs) {
    const bucket = run.timestamp.slice(0, 16); // YYYY-MM-DDTHH:mm (UTC)
    const values = buckets.get(bucket) ?? [];
    values.push(run.durationMs);
    buckets.set(bucket, values);
  }
  const series: LatencySeriesPoint[] = [...buckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([bucket, values]) => ({
      bucket,
      count: values.length,
      p50: round(percentile(values, 0.5)),
      p95: round(percentile(values, 0.95)),
      max: round(Math.max(...values)),
    }));

  return { overall, byCategory: byCat, byStepKind, stepByCategory, series };
}

function aggregateResources(runs: RunRecord[]): ResourceAggregate {
  const tokenInputs = runs.map((run) => run.tokens.input);
  const tokenOutputs = runs.map((run) => run.tokens.output);
  const totalTokens = runs.map((run) => run.tokens.total);
  const costs = runs.map((run) => run.cost.usd);
  return {
    avgInputTokens: round(mean(tokenInputs)),
    avgOutputTokens: round(mean(tokenOutputs)),
    avgTotalTokens: round(mean(totalTokens)),
    totalCostUsd: round(costs.reduce((sum, value) => sum + value, 0), 8),
    avgCostUsd: round(mean(costs), 8),
    cpuPercentAvg: round(mean(runs.map((run) => run.resources.cpuPercentAvg))),
    cpuPercentPeak: round(Math.max(0, ...runs.map((run) => run.resources.cpuPercentPeak))),
    memRssAvgBytes: Math.round(mean(runs.map((run) => run.resources.memRssAvgBytes))),
    memRssPeakBytes: Math.max(0, ...runs.map((run) => run.resources.memRssPeakBytes)),
    samples: runs.reduce((sum, run) => sum + run.resources.samples, 0),
  };
}

function computeResources(runs: RunRecord[]): MetricsSummary["resources"] {
  const byCat: Record<string, ResourceAggregate> = {};
  for (const category of SCENARIO_CATEGORIES) {
    const categoryRuns = byCategory(runs, category);
    if (categoryRuns.length > 0) byCat[category] = aggregateResources(categoryRuns);
  }
  return { overall: aggregateResources(runs), byCategory: byCat };
}

function computeBottlenecks(runs: RunRecord[], spans: SpanRecord[], totalP95: number): BottleneckAnalysis {
  // Solo los pasos "hoja" (sin hijos) representan trabajo efectivo: si se
  // contaran los padres y los hijos se duplicaría el tiempo del mismo trabajo.
  const parentIds = new Set(spans.map((span) => span.parentSpanId).filter((id): id is string => Boolean(id)));
  const leafSpans = spans.filter((span) => !parentIds.has(span.spanId));
  const totalStepMs = leafSpans.reduce((sum, span) => sum + span.durationMs, 0);
  const totalRunMs = runs.reduce((sum, run) => sum + run.durationMs, 0);

  const groups = new Map<string, SpanRecord[]>();
  for (const span of leafSpans) {
    const key = `${span.kind}\u0000${span.name}`;
    const list = groups.get(key) ?? [];
    list.push(span);
    groups.set(key, list);
  }

  const steps: StepBottleneck[] = [...groups.entries()]
    .map(([key, group]) => {
      const [kind, name] = key.split("\u0000");
      const durations = group.map((span) => span.durationMs);
      const totalMs = durations.reduce((sum, value) => sum + value, 0);
      return {
        kind: kind as StepBottleneck["kind"],
        name,
        count: group.length,
        totalMs: round(totalMs),
        shareOfStepTime: totalStepMs === 0 ? 0 : round(totalMs / totalStepMs, 4),
        shareOfRunTime: totalRunMs === 0 ? 0 : round(totalMs / totalRunMs, 4),
        p95: round(percentile(durations, 0.95)),
        max: round(Math.max(...durations)),
      };
    })
    .sort((a, b) => b.totalMs - a.totalMs);

  const slowRuns = runs
    .filter((run) => totalP95 > 0 && run.durationMs >= totalP95)
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 25)
    .map((run) => ({
      runId: run.runId,
      durationMs: run.durationMs,
      category: run.scenario.category,
      caseId: run.scenario.caseId,
      status: run.status,
      agentVersion: run.agentVersion,
    }));

  return {
    steps,
    critical: steps[0] ?? null,
    slowRuns,
    p95Total: round(totalP95),
    slowRunThresholdMs: round(totalP95),
  };
}

function computeAnomalies(runs: RunRecord[]): Anomaly[] {
  const anomalies: Anomaly[] = [];
  if (runs.length === 0) return anomalies;

  const durations = runs.map((run) => run.durationMs);
  const p95 = percentile(durations, 0.95);
  const average = mean(durations);
  const std = Math.sqrt(variance(durations));
  const latencyThreshold = Math.max(p95 * 2, average + 2 * std, p95 + 1);
  const slow = runs.filter((run) => run.durationMs > latencyThreshold);
  if (slow.length > 0) {
    anomalies.push({
      id: "latency-outliers",
      kind: "latency",
      description: `${slow.length} ejecución(es) superan el umbral de latencia (${round(latencyThreshold)} ms; p95=${round(p95)} ms).`,
      value: round(Math.max(...slow.map((run) => run.durationMs))),
      threshold: round(latencyThreshold),
      runIds: slow.slice(0, 20).map((run) => run.runId),
      category: "all",
    });
  }

  const tokens = runs.map((run) => run.tokens.total);
  const tokenP95 = percentile(tokens, 0.95);
  const tokenOutliers = runs.filter((run) => tokenP95 > 0 && run.tokens.total > tokenP95 * 2);
  if (tokenOutliers.length > 0) {
    anomalies.push({
      id: "token-outliers",
      kind: "tokens",
      description: `${tokenOutliers.length} ejecución(es) usan más del doble del p95 de tokens (${round(tokenP95)}).`,
      value: Math.max(...tokenOutliers.map((run) => run.tokens.total)),
      threshold: round(tokenP95 * 2),
      runIds: tokenOutliers.slice(0, 20).map((run) => run.runId),
      category: "all",
    });
  }

  const costs = runs.map((run) => run.cost.usd);
  const costP95 = percentile(costs, 0.95);
  const costOutliers = runs.filter((run) => costP95 > 0 && run.cost.usd > costP95 * 2);
  if (costOutliers.length > 0) {
    anomalies.push({
      id: "cost-outliers",
      kind: "cost",
      description: `${costOutliers.length} ejecución(es) superan el doble del p95 de costo (${round(costP95, 8)} USD).`,
      value: Math.max(...costOutliers.map((run) => run.cost.usd)),
      threshold: round(costP95 * 2, 8),
      runIds: costOutliers.slice(0, 20).map((run) => run.runId),
      category: "all",
    });
  }

  return anomalies;
}

const RECOMMENDATIONS: Record<string, string> = {
  timeout: "Aumentar el timeout del paso crítico o reducir el contexto enviado al modelo; revisar el cuello de botella de latencia.",
  rate_limit: "Reducir la concurrencia o el tamaño de la corrida; aplicar backoff y límites de tasa por ventana.",
  auth_error: "Revisar la configuración de credenciales en variables de entorno; no hay claves en el repositorio.",
  provider_error: "Añadir reintento con backoff y fallback a la respuesta de respaldo; monitorear el proveedor.",
  network_error: "Reintentar la llamada y distinguir fallos transitorios de fallos permanentes.",
  invalid_output_format: "Añadir una validación de formato y un reintento con prompt de reparación.",
  tool_failure: "Verificar la herramienta con fallback (web → RAG) y registrar el error de la herramienta.",
  guardrail_block: "Revisar los patrones de inyección cubiertos y el mensaje de bloqueo; ampliar el dataset con variantes.",
  validation_error: "Ajustar los límites y mensajes de validación de entrada; probar con casos mal formados.",
  database_error: "Revisar la conexión/seed de SQLite antes de la corrida y agregar reintento de lectura.",
  internal_error: "Instrumentar el paso que falló y agregar una prueba de regresión para el caso.",
};

function computePatterns(runs: RunRecord[]): FailurePattern[] {
  const patterns: FailurePattern[] = [];
  const failures = runs.filter((run) => run.status !== "success");

  const byType = new Map<string, RunRecord[]>();
  for (const run of failures) {
    const type = run.error?.type ?? (run.status === "blocked" ? "guardrail_block" : "internal_error");
    const list = byType.get(type) ?? [];
    list.push(run);
    byType.set(type, list);
  }
  for (const [type, group] of byType) {
    patterns.push({
      id: `type-${type}`,
      dimension: "error_type",
      label: `Errores de tipo ${type}`,
      total: runs.length,
      failures: group.length,
      rate: runs.length === 0 ? 0 : round(group.length / runs.length, 4),
      runIds: group.slice(0, 10).map((run) => run.runId),
      recommendation: RECOMMENDATIONS[type] ?? RECOMMENDATIONS.internal_error,
    });
  }

  for (const category of SCENARIO_CATEGORIES) {
    const categoryRuns = byCategory(runs, category);
    if (categoryRuns.length === 0) continue;
    const categoryFailures = categoryRuns.filter((run) => run.status !== "success");
    patterns.push({
      id: `category-${category}`,
      dimension: "category",
      label: `Fallos en el escenario ${category}`,
      total: categoryRuns.length,
      failures: categoryFailures.length,
      rate: round(categoryFailures.length / categoryRuns.length, 4),
      runIds: categoryFailures.slice(0, 10).map((run) => run.runId),
      recommendation:
        categoryFailures.length === 0
          ? "Sin acción: el escenario no presenta fallos en esta corrida."
          : "Revisar los casos de esta categoría y ajustar los guardrails o el prompt.",
    });
  }

  const lengthBuckets: Array<{ label: string; test: (length: number) => boolean }> = [
    { label: "corta (<120)", test: (length) => length < 120 },
    { label: "media (120–600)", test: (length) => length >= 120 && length < 600 },
    { label: "larga (600–2000)", test: (length) => length >= 600 && length < 2000 },
    { label: "muy larga (≥2000)", test: (length) => length >= 2000 },
  ];
  for (const bucket of lengthBuckets) {
    const bucketRuns = runs.filter((run) => bucket.test(run.input.length));
    if (bucketRuns.length === 0) continue;
    const bucketFailures = bucketRuns.filter((run) => run.status !== "success");
    patterns.push({
      id: `length-${bucket.label}`,
      dimension: "input_length",
      label: `Entrada ${bucket.label}`,
      total: bucketRuns.length,
      failures: bucketFailures.length,
      rate: round(bucketFailures.length / bucketRuns.length, 4),
      runIds: bucketFailures.slice(0, 10).map((run) => run.runId),
      recommendation:
        bucketFailures.length > 0
          ? "Revisar el límite de entrada y el manejo de textos extensos; considerar resumen previo."
          : "Sin acción.",
    });
  }

  const withPii = runs.filter((run) => run.input.hasPii);
  if (withPii.length > 0) {
    const piiFailures = withPii.filter((run) => run.status !== "success");
    patterns.push({
      id: "pii",
      dimension: "pii",
      label: "Ejecuciones con datos personales en la entrada",
      total: withPii.length,
      failures: piiFailures.length,
      rate: round(piiFailures.length / withPii.length, 4),
      runIds: piiFailures.slice(0, 10).map((run) => run.runId),
      recommendation:
        piiFailures.length > 0
          ? "Verificar el enmascarado antes de cada escritura y el eco de datos personales en la respuesta."
          : "Mantener el enmascarado previo a logs y dashboard.",
    });
  }

  const flagged = runs.filter((run) => run.flaggedForReview);
  if (flagged.length > 0) {
    patterns.push({
      id: "review",
      dimension: "confidence",
      label: "Ejecuciones marcadas para revisión humana",
      total: runs.length,
      failures: flagged.length,
      rate: round(flagged.length / runs.length, 4),
      runIds: flagged.slice(0, 10).map((run) => run.runId),
      recommendation: "Revisar las marcas en el dashboard y ajustar el umbral de confianza o los prompts.",
    });
  }

  return patterns.sort((a, b) => b.failures - a.failures || b.rate - a.rate);
}

/** Calcula el resumen completo de métricas para un conjunto de registros. */
export function computeMetrics(
  runs: RunRecord[],
  spans: SpanRecord[],
  filter: MetricsFilter = {},
): MetricsSummary {
  const filteredRuns = filterRuns(runs, filter);
  const runIds = new Set(filteredRuns.map((run) => run.runId));
  const filteredSpans = filterSpans(spans, runIds);

  const accuracy = computeAccuracy(filteredRuns);
  const consistency = computeConsistency(filteredRuns);
  const errors = computeErrors(filteredRuns, filteredSpans);
  const latency = computeLatency(filteredRuns, filteredSpans);
  const resources = computeResources(filteredRuns);
  const bottlenecks = computeBottlenecks(filteredRuns, filteredSpans, latency.overall.p95);
  const anomalies = computeAnomalies(filteredRuns);
  const patterns = computePatterns(filteredRuns);

  return {
    generatedAt: new Date().toISOString(),
    filters: {
      from: filter.from?.toISOString() ?? null,
      to: filter.to?.toISOString() ?? null,
      category: filter.category ?? "all",
      version: filter.version ?? "all",
      review: filter.review ?? "all",
      entryPoint: filter.entryPoint ?? "all",
    },
    totals: {
      runs: filteredRuns.length,
      success: filteredRuns.filter((run) => run.status === "success").length,
      error: filteredRuns.filter((run) => run.status === "error").length,
      blocked: filteredRuns.filter((run) => run.status === "blocked").length,
      reviewed: filteredRuns.filter((run) => run.flaggedForReview).length,
      versions: [...new Set(filteredRuns.map((run) => run.agentVersion))],
      categories: [...new Set(filteredRuns.map((run) => run.scenario.category))],
    },
    accuracy,
    consistency,
    errors,
    latency,
    resources,
    bottlenecks,
    anomalies,
    patterns,
  };
}
