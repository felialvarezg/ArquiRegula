/**
 * Bitácora de hallazgos (RF-13) — ArquiRegula Chile.
 *
 * Cada hallazgo cita evidencia trazable: run_ids, métricas y el identificador
 * del gráfico del dashboard donde se puede verificar. La acción propuesta se
 * deriva del tipo de patrón para que sea concreta y medible.
 */

import type { MetricsSummary } from "@/lib/metrics/types";

export interface FindingEvidence {
  runIds: string[];
  metrics: Record<string, number | string>;
  chart: string;
}

export interface Finding {
  id: string;
  title: string;
  description: string;
  severity: "alta" | "media" | "baja";
  category: string;
  evidence: FindingEvidence;
  action: string;
  /** Requisito funcional que motiva el hallazgo. */
  requirement: string;
}

const percent = (value: number): string => `${Math.round(value * 1000) / 10}%`;

/**
 * Construye los hallazgos a partir del resumen de métricas. Siempre devuelve
 * al menos un hallazgo: si no hay datos, indica que debe ejecutarse la
 * evaluación (con evidencia vacía pero explícita).
 */
export function buildFindings(summary: MetricsSummary): Finding[] {
  const findings: Finding[] = [];

  if (summary.totals.runs === 0) {
    return [
      {
        id: "F-00",
        title: "Sin ejecuciones registradas",
        description:
          "No hay logs para los filtros seleccionados. No es posible sostener hallazgos con evidencia trazable.",
        severity: "alta",
        category: "all",
        evidence: { runIds: [], metrics: { runs: 0 }, chart: "kpi-runs" },
        action: "Ejecutar `npm run eval` y volver a generar la bitácora.",
        requirement: "RF-13",
      },
    ];
  }

  // 1. Cuello de botella (RF-11).
  const critical = summary.bottlenecks.critical;
  if (critical) {
    findings.push({
      id: "F-01",
      title: `Cuello de botella en el paso "${critical.name}"`,
      description: `El paso "${critical.name}" (${critical.kind}) concentra ${percent(
        critical.shareOfStepTime,
      )} del tiempo de los pasos y ${percent(critical.shareOfRunTime)} del tiempo total de las ejecuciones. Su p95 es ${critical.p95} ms.`,
      severity: critical.shareOfStepTime >= 0.5 ? "alta" : "media",
      category: "all",
      evidence: {
        runIds: summary.bottlenecks.slowRuns.slice(0, 5).map((run) => run.runId),
        metrics: {
          step: critical.name,
          kind: critical.kind,
          totalMs: critical.totalMs,
          shareOfStepTime: percent(critical.shareOfStepTime),
          shareOfRunTime: percent(critical.shareOfRunTime),
          p95Ms: critical.p95,
          slowRuns: summary.bottlenecks.slowRuns.length,
          p95TotalMs: summary.bottlenecks.p95Total,
        },
        chart: "latency-step-share",
      },
      action:
        critical.kind === "llm_call"
          ? "Reducir el tamaño del contexto/prompt del paso LLM o usar un modelo más rápido; medir de nuevo con la misma versión del dataset."
          : "Optimizar o paralelizar el paso crítico; si es una herramienta externa, aplicar caché o fallback y re-medir.",
      requirement: "RF-11",
    });
  }

  // 2. Patrón de fallos más frecuente (RF-12 / RF-08).
  const topPattern = [...summary.patterns]
    .filter((pattern) => pattern.failures > 0 && pattern.dimension !== "category" && pattern.dimension !== "confidence")
    .sort((a, b) => b.failures - a.failures)[0];
  if (topPattern) {
    findings.push({
      id: "F-02",
      title: `Patrón de fallos: ${topPattern.label}`,
      description: `${topPattern.failures} de ${topPattern.total} ejecuciones (${percent(
        topPattern.rate,
      )}) caen en el patrón "${topPattern.label}". Los run_ids de la muestra están en la evidencia.`,
      severity: topPattern.rate >= 0.3 ? "alta" : "media",
      category: topPattern.dimension,
      evidence: {
        runIds: topPattern.runIds,
        metrics: {
          pattern: topPattern.label,
          failures: topPattern.failures,
          total: topPattern.total,
          rate: percent(topPattern.rate),
        },
        chart: "errors-by-type",
      },
      action: topPattern.recommendation,
      requirement: "RF-12",
    });
  }

  // 3. Brecha de precisión por escenario (RF-06).
  const categoryEntries = Object.entries(summary.accuracy.byCategory)
    .filter(([, value]) => value.evaluatedRuns > 0)
    .sort((a, b) => a[1].score - b[1].score);
  const weakest = categoryEntries[0];
  if (weakest) {
    const [category, value] = weakest;
    findings.push({
      id: "F-03",
      title: `Menor precisión en el escenario ${category}`,
      description: `La precisión en "${category}" es ${percent(value.score)} con ${percent(
        value.passRate,
      )} de aprobación sobre ${value.evaluatedRuns} ejecuciones (${value.cases} casos).`,
      severity: value.score < 0.6 ? "alta" : "media",
      category,
      evidence: {
        runIds: value.failedRunIds.slice(0, 10),
        metrics: {
          category,
          score: percent(value.score),
          passRate: percent(value.passRate),
          evaluatedRuns: value.evaluatedRuns,
          cases: value.cases,
          reps: value.reps,
        },
        chart: "accuracy-by-category",
      },
      action:
        "Revisar los casos no aprobados de esta categoría, ajustar el prompt o las herramientas y volver a medir con `npm run eval -- --version <nueva>`.",
      requirement: "RF-06",
    });
  }

  // 4. Consistencia (RF-07).
  const lowConsistency = [...summary.consistency.byCase]
    .filter((item) => item.reps > 1)
    .sort((a, b) => a.agreement - b.agreement)[0];
  if (lowConsistency) {
    findings.push({
      id: "F-04",
      title: `Baja consistencia en el caso ${lowConsistency.caseId}`,
      description: `La tasa de acuerdo entre ${lowConsistency.reps} repeticiones es ${percent(
        lowConsistency.agreement,
      )} y la varianza del puntaje es ${lowConsistency.scoreVariance}.`,
      severity: lowConsistency.agreement < 0.6 ? "alta" : "baja",
      category: lowConsistency.category,
      evidence: {
        runIds: lowConsistency.runIds,
        metrics: {
          caseId: lowConsistency.caseId,
          category: lowConsistency.category,
          agreement: percent(lowConsistency.agreement),
          scoreVariance: lowConsistency.scoreVariance,
          reps: lowConsistency.reps,
        },
        chart: "consistency-by-category",
      },
      action:
        "Fijar temperatura/semilla, reducir la variabilidad del prompt y repetir el caso; si persiste, revisar la recuperación de evidencia.",
      requirement: "RF-07",
    });
  }

  // 5. Valores atípicos (RF-12).
  const anomaly = summary.anomalies[0];
  if (anomaly) {
    findings.push({
      id: "F-05",
      title: `Valor atípico: ${anomaly.kind}`,
      description: `${anomaly.description} El umbral usado fue ${anomaly.threshold} y el valor máximo observado ${anomaly.value}.`,
      severity: "media",
      category: anomaly.category,
      evidence: {
        runIds: anomaly.runIds,
        metrics: {
          kind: anomaly.kind,
          value: anomaly.value,
          threshold: anomaly.threshold,
          affectedRuns: anomaly.runIds.length,
        },
        chart: "latency-distribution",
      },
      action:
        "Inspeccionar la traza de los run_ids citados en el dashboard y añadir una prueba que reproduzca el caso atípico.",
      requirement: "RF-12",
    });
  }

  // 6. Datos personales (RF-17).
  const piiPattern = summary.patterns.find((pattern) => pattern.dimension === "pii");
  if (piiPattern && piiPattern.failures > 0) {
    findings.push({
      id: "F-06",
      title: "Fallos en ejecuciones con datos personales",
      description: `${piiPattern.failures} de ${piiPattern.total} ejecuciones con datos personales sintéticos fallaron. Revisar si la respuesta o el registro filtran RUT, correo o teléfono.`,
      severity: "alta",
      category: "datos_personales",
      evidence: {
        runIds: piiPattern.runIds,
        metrics: {
          failures: piiPattern.failures,
          total: piiPattern.total,
          rate: percent(piiPattern.rate),
        },
        chart: "pii-leaks",
      },
      action:
        "Revisar el enmascarado antes de la escritura y el eco de datos personales en la respuesta; agregar el caso a la suite de pruebas.",
      requirement: "RF-17",
    });
  }

  // 7. Supervisión humana (RF-20).
  if (summary.totals.reviewed > 0) {
    const reviewPattern = summary.patterns.find((pattern) => pattern.dimension === "confidence");
    findings.push({
      id: "F-07",
      title: "Ejecuciones marcadas para revisión humana",
      description: `${summary.totals.reviewed} de ${summary.totals.runs} ejecuciones quedaron marcadas para revisión humana (${percent(
        summary.totals.reviewed / summary.totals.runs,
      )}).`,
      severity: summary.totals.reviewed / Math.max(summary.totals.runs, 1) > 0.3 ? "alta" : "baja",
      category: "all",
      evidence: {
        runIds: reviewPattern?.runIds ?? [],
        metrics: {
          reviewed: summary.totals.reviewed,
          runs: summary.totals.runs,
          rate: percent(summary.totals.reviewed / Math.max(summary.totals.runs, 1)),
        },
        chart: "review-queue",
      },
      action:
        "Filtrar por 'solo revisión' en el dashboard, revisar los motivos de baja confianza y ajustar el umbral o la evidencia recuperada.",
      requirement: "RF-20",
    });
  }

  return findings;
}
