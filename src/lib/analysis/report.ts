/** Render de la bitácora y del reporte de evaluación en Markdown (RF-13, RF-22). */

import type { Finding } from "./findings";
import type { MetricsSummary } from "@/lib/metrics/types";

export interface ReportMeta {
  title: string;
  agentVersion: string;
  datasetVersion: string | null;
  datasetId: string | null;
  generatedAt: string;
  logDir: string;
  reps?: number;
  notes?: string[];
}

const pct = (value: number): string => `${(Math.round(value * 1000) / 10).toFixed(1)}%`;
const ms = (value: number): string => `${Math.round(value * 100) / 100} ms`;
const usd = (value: number): string => `$${value.toFixed(8)}`;
const bytes = (value: number): string => {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} kB`;
  return `${value} B`;
};
const code = (value: string): string => `\`${value}\``;

function table(headers: string[], rows: string[][]): string {
  const head = `| ${headers.join(" | ")} |`;
  const separator = `| ${headers.map(() => "---").join(" | ")} |`;
  return [head, separator, ...rows.map((row) => `| ${row.join(" | ")} |`)].join("\n");
}

/** Renderiza la bitácora de hallazgos con evidencia y acciones (RF-13). */
export function renderFindingsSection(findings: Finding[]): string {
  const lines = ["## Bitácora de hallazgos", ""];
  for (const finding of findings) {
    lines.push(`### ${finding.id} — ${finding.title}`);
    lines.push("");
    lines.push(finding.description);
    lines.push("");
    lines.push(`- **Severidad:** ${finding.severity}`);
    lines.push(`- **Requisito:** ${finding.requirement}`);
    lines.push(`- **Gráfico del dashboard:** ${code(finding.evidence.chart)}`);
    lines.push(
      `- **Evidencia (run_ids):** ${
        finding.evidence.runIds.length > 0
          ? finding.evidence.runIds.map((runId) => code(runId)).join(", ")
          : "sin run_ids individuales (métrica agregada)"
      }`,
    );
    lines.push(
      `- **Métricas:** ${Object.entries(finding.evidence.metrics)
        .map(([key, value]) => `${key}=${String(value)}`)
        .join(", ")}`,
    );
    lines.push(`- **Acción propuesta:** ${finding.action}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** Reporte completo: KPIs, métricas por escenario, análisis y hallazgos. */
export function renderAnalysisMarkdown(
  summary: MetricsSummary,
  findings: Finding[],
  meta: ReportMeta,
): string {
  const lines: string[] = [];
  lines.push(`# ${meta.title}`);
  lines.push("");
  lines.push(`- **Generado:** ${meta.generatedAt}`);
  lines.push(`- **Versión del agente:** ${code(meta.agentVersion)}`);
  lines.push(`- **Dataset:** ${meta.datasetId ? code(meta.datasetId) : "—"} v${meta.datasetVersion ?? "—"}`);
  if (meta.reps) lines.push(`- **Repeticiones por caso:** ${meta.reps}`);
  lines.push(`- **Directorio de logs:** ${code(meta.logDir)}`);
  lines.push(`- **Ejecuciones analizadas:** ${summary.totals.runs}`);
  lines.push("");

  lines.push("## 1. KPIs (RF-06 a RF-10)");
  lines.push("");
  lines.push(
    table(
      ["Indicador", "Valor", "Requisito"],
      [
        ["Precisión global", pct(summary.accuracy.overall), "RF-06"],
        ["Tasa de aprobación", pct(summary.accuracy.passRate), "RF-06"],
        ["Consistencia global", pct(summary.consistency.agreement), "RF-07"],
        ["Tasa de error", pct(summary.errors.rate), "RF-08"],
        ["Latencia p50", ms(summary.latency.overall.p50), "RF-09"],
        ["Latencia p95", ms(summary.latency.overall.p95), "RF-09"],
        ["Latencia p99", ms(summary.latency.overall.p99), "RF-09"],
        ["Tokens promedio / solicitud", `${summary.resources.overall.avgTotalTokens}`, "RF-10"],
        ["Costo acumulado", usd(summary.resources.overall.totalCostUsd), "RF-10"],
        ["CPU promedio / pico", `${summary.resources.overall.cpuPercentAvg}% / ${summary.resources.overall.cpuPercentPeak}%`, "RF-10"],
        ["Memoria promedio / pico", `${bytes(summary.resources.overall.memRssAvgBytes)} / ${bytes(summary.resources.overall.memRssPeakBytes)}`, "RF-10"],
        ["Ejecuciones marcadas para revisión", `${summary.totals.reviewed}`, "RF-20"],
      ],
    ),
  );
  lines.push("");

  lines.push("## 2. Métricas por escenario");
  lines.push("");
  const categories = [
    ...new Set([
      ...Object.keys(summary.accuracy.byCategory),
      ...Object.keys(summary.latency.byCategory),
      ...Object.keys(summary.resources.byCategory),
    ]),
  ].sort();
  lines.push(
    table(
      ["Escenario", "Runs", "Precisión", "Consistencia", "Tasa error", "Latencia p95", "CPU prom.", "Mem. pico"],
      categories.map((category) => {
        const accuracy = summary.accuracy.byCategory[category];
        const latency = summary.latency.byCategory[category];
        const resources = summary.resources.byCategory[category];
        return [
          category,
          String(summary.errors.byCategory[category]?.runs ?? 0),
          accuracy ? pct(accuracy.score) : "—",
          summary.consistency.byCategory[category] !== undefined
            ? pct(summary.consistency.byCategory[category])
            : "—",
          summary.errors.byCategory[category] ? pct(summary.errors.byCategory[category].rate) : "—",
          latency ? ms(latency.p95) : "—",
          resources ? `${resources.cpuPercentAvg}%` : "—",
          resources ? bytes(resources.memRssPeakBytes) : "—",
        ];
      }),
    ),
  );
  lines.push("");

  lines.push("## 3. Errores por tipo (RF-08)");
  lines.push("");
  lines.push(
    table(
      ["Tipo", "Cantidad"],
      Object.entries(summary.errors.byType).map(([type, count]) => [type, String(count)]),
    ),
  );
  lines.push("");
  lines.push(
    `Total de ejecuciones con error: ${summary.errors.totalErrorRuns} (fallidas: ${summary.errors.failed}, bloqueadas: ${summary.errors.blocked}). La suma por tipo coincide con este total.`,
  );
  lines.push("");

  lines.push("## 4. Latencia por paso (RF-09, RF-11)");
  lines.push("");
  lines.push(
    table(
      ["Paso", "Tipo", "n", "Total", "% tiempo de pasos", "% tiempo de runs", "p95", "máx"],
      summary.bottlenecks.steps
        .slice(0, 12)
        .map((step) => [
          step.name,
          step.kind,
          String(step.count),
          ms(step.totalMs),
          pct(step.shareOfStepTime),
          pct(step.shareOfRunTime),
          ms(step.p95),
          ms(step.max),
        ]),
    ),
  );
  lines.push("");
  if (summary.bottlenecks.critical) {
    lines.push(
      `**Paso crítico:** ${summary.bottlenecks.critical.name} (${summary.bottlenecks.critical.kind}) con ${pct(
        summary.bottlenecks.critical.shareOfStepTime,
      )} del tiempo de pasos. Las ${summary.bottlenecks.slowRuns.length} ejecuciones sobre el p95 (${ms(
        summary.bottlenecks.p95Total,
      )}) se listan a continuación.`,
    );
    lines.push("");
    if (summary.bottlenecks.slowRuns.length > 0) {
      lines.push(
        table(
          ["run_id", "Duración", "Escenario", "Caso", "Estado", "Versión"],
          summary.bottlenecks.slowRuns.map((run) => [
            code(run.runId),
            ms(run.durationMs),
            run.category,
            run.caseId ?? "—",
            run.status,
            run.agentVersion,
          ]),
        ),
      );
      lines.push("");
    }
  } else {
    lines.push("No hay pasos registrados para calcular cuellos de botella.");
  }
  lines.push("");

  lines.push("## 5. Patrones y anomalías (RF-12)");
  lines.push("");
  const patterns = summary.patterns.filter((pattern) => pattern.failures > 0);
  if (patterns.length > 0) {
    lines.push(
      table(
        ["Patrón", "Dimensión", "Fallos", "Total", "Tasa", "run_ids (muestra)"],
        patterns.slice(0, 12).map((pattern) => [
          pattern.label,
          pattern.dimension,
          String(pattern.failures),
          String(pattern.total),
          pct(pattern.rate),
          pattern.runIds.slice(0, 3).map((runId) => code(runId)).join(", ") || "—",
        ]),
      ),
    );
  } else {
    lines.push("No se detectaron patrones de fallo en esta corrida.");
  }
  lines.push("");
  if (summary.anomalies.length > 0) {
    lines.push(
      table(
        ["Anomalía", "Descripción", "Valor", "Umbral", "run_ids"],
        summary.anomalies.map((anomaly) => [
          anomaly.kind,
          anomaly.description,
          String(anomaly.value),
          String(anomaly.threshold),
          anomaly.runIds.slice(0, 3).map((runId) => code(runId)).join(", "),
        ]),
      ),
    );
  } else {
    lines.push("No se detectaron valores atípicos con los umbrales configurados.");
  }
  lines.push("");

  lines.push("## 6. Precisión y consistencia por caso");
  lines.push("");
  if (summary.consistency.byCase.length > 0) {
    lines.push(
      table(
        ["Caso", "Escenario", "Reps", "Acuerdo", "Varianza score", "Score medio"],
        summary.consistency.byCase.map((item) => [
          item.caseId,
          item.category,
          String(item.reps),
          pct(item.agreement),
          String(item.scoreVariance),
          pct(item.meanScore),
        ]),
      ),
    );
  } else {
    lines.push("No hay evaluaciones por caso (la corrida no usó el runner de evaluación).");
  }
  lines.push("");

  lines.push(renderFindingsSection(findings));
  lines.push("");

  lines.push("## 7. Reproducibilidad");
  lines.push("");
  lines.push("```bash");
  lines.push("# Recalcular este reporte desde los logs");
  lines.push("npm run analyze -- --version <versión> --out reports");
  lines.push("```");
  lines.push("");
  lines.push(
    "Los valores de este reporte se recalculan de los JSONL de `logs/` con `src/lib/metrics/aggregate.ts`; el dashboard usa la misma función, por lo que ambos coinciden.",
  );
  lines.push("");

  if (meta.notes && meta.notes.length > 0) {
    lines.push("## Notas");
    lines.push("");
    for (const note of meta.notes) lines.push(`- ${note}`);
    lines.push("");
  }

  return lines.join("\n");
}
