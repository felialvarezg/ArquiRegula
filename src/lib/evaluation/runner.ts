/**
 * Runner de evaluación repetible — ArquiRegula Chile (RF-05 · RF-06 · RF-22).
 *
 * Ejecuta todos los casos del dataset k veces (k ≥ 5 por defecto), dentro del
 * pipeline instrumentado, puntúa cada respuesta y deja:
 *   - un `RunRecord` y sus `SpanRecord` por repetición,
 *   - la evaluación embebida en el registro (`evaluation`),
 *   - un resumen JSON + reporte Markdown por versión.
 */

import fs from "node:fs";
import path from "node:path";
import { loadDataset, validateDataset, selectCases, datasetPath } from "@/lib/evaluation/dataset";
import { expandCaseInput } from "@/lib/evaluation/types";
import type { EvaluationCase, EvaluationDataset } from "@/lib/evaluation/types";
import { hasPii, scoreCase } from "@/lib/evaluation/scoring";
import { getAgentVersion } from "@/lib/observability/version";
import { initObservability } from "@/lib/observability/telemetry";
import { readRuns, readSpans, setLogDir, getLogDir } from "@/lib/observability/logstore";
import type { EvaluationRecord, RunRecord, SpanRecord } from "@/lib/observability/types";
import { computeMetrics } from "@/lib/metrics/aggregate";
import type { MetricsSummary } from "@/lib/metrics/types";
import { buildFindings } from "@/lib/analysis/findings";
import { renderAnalysisMarkdown } from "@/lib/analysis/report";
import type { Finding } from "@/lib/analysis/findings";

export interface EvaluationOptions {
  datasetPath?: string;
  reps?: number;
  agentVersion?: string;
  provider?: "mock" | "openai" | "zai";
  temperature?: number;
  seed?: number;
  logDir?: string;
  reportsDir?: string;
  categories?: string[];
  caseIds?: string[];
  guardrails?: boolean;
  mockLatencyMs?: number;
  dryRun?: boolean;
  label?: string;
  onProgress?: (event: EvaluationProgress) => void;
}

export interface EvaluationProgress {
  phase: "start" | "case" | "finish";
  completed: number;
  total: number;
  caseId?: string;
  rep?: number;
  status?: string;
  score?: number;
}

export interface EvaluationCaseSummary {
  caseId: string;
  category: string;
  title: string;
  method: string;
  reps: number;
  meanScore: number;
  passRate: number;
  agreement: number;
  scoreVariance: number;
  blocked: number;
  errors: number;
}

export interface EvaluationRunRow {
  runId: string;
  caseId: string;
  rep: number;
  category: string;
  status: string;
  score: number;
  passed: boolean;
  durationMs: number;
  errorType: string | null;
}

export interface EvaluationSummary {
  dataset: { id: string; name: string; version: string; path: string };
  agentVersion: string;
  provider: string;
  guardrails: boolean;
  reps: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  logDir: string;
  tests: {
    cases: number;
    runs: number;
    scored: number;
    passed: number;
    failed: number;
    blocked: number;
    errors: number;
    piiLeaks: number;
  };
  metrics: MetricsSummary;
  findings: Finding[];
  cases: EvaluationCaseSummary[];
  runs: EvaluationRunRow[];
  reports: { json: string; markdown: string };
}

export function setEnvDefaults(): void {
  process.env.DATABASE_URL ??= "file:./db/custom.db";
}

function stamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

function currentVersion(options: EvaluationOptions): string {
  if (options.agentVersion) return options.agentVersion;
  return process.env.AGENT_VERSION?.trim() || getAgentVersion();
}

async function aggregate(dataset: EvaluationDataset, version: string, since: Date): Promise<{
  metrics: MetricsSummary;
  runs: RunRecord[];
  spans: SpanRecord[];
}> {
  const { runs } = readRuns({ from: since });
  const filteredRuns = runs.filter(
    (run) =>
      run.agentVersion === version &&
      run.scenario.datasetVersion === dataset.version &&
      run.entryPoint === "evaluation",
  );
  const runIds = new Set(filteredRuns.map((run) => run.runId));
  const { spans } = readSpans();
  return {
    runs: filteredRuns,
    spans: spans.filter((span) => runIds.has(span.runId)),
    metrics: computeMetrics(
      filteredRuns,
      spans.filter((span) => runIds.has(span.runId)),
      { version },
    ),
  };
}

function summarizeCases(
  dataset: EvaluationDataset,
  runs: RunRecord[],
  cases: EvaluationCase[],
  metrics: MetricsSummary,
): EvaluationCaseSummary[] {
  const byCaseAgreement = new Map(metrics.consistency.byCase.map((item) => [item.caseId, item]));
  return cases.map((caso) => {
    const caseRuns = runs.filter((run) => run.evaluation?.caseId === caso.id);
    const evaluations = caseRuns.map((run) => run.evaluation!).filter(Boolean);
    const agreement = byCaseAgreement.get(caso.id);
    return {
      caseId: caso.id,
      category: caso.category,
      title: caso.title,
      method: caso.criterion.method,
      reps: evaluations.length,
      meanScore:
        evaluations.length === 0
          ? 0
          : Math.round((evaluations.reduce((sum, item) => sum + item.score, 0) / evaluations.length) * 10000) /
            10000,
      passRate:
        evaluations.length === 0
          ? 0
          : Math.round((evaluations.filter((item) => item.passed).length / evaluations.length) * 10000) / 10000,
      agreement: agreement?.agreement ?? 0,
      scoreVariance: agreement?.scoreVariance ?? 0,
      blocked: caseRuns.filter((run) => run.status === "blocked").length,
      errors: caseRuns.filter((run) => run.status === "error").length,
    };
  });
}

function writeReports(
  summary: EvaluationSummary,
  findings: Finding[],
  dataset: EvaluationDataset,
  reportsDir: string,
): { json: string; markdown: string } {
  fs.mkdirSync(reportsDir, { recursive: true });
  const base = `evaluation-${summary.agentVersion}-${stamp(new Date(summary.startedAt))}`;
  const jsonPath = path.join(reportsDir, `${base}.json`);
  const markdownPath = path.join(reportsDir, `${base}.md`);

  const markdown = renderAnalysisMarkdown(summary.metrics, findings, {
    title: `Evaluación ${summary.agentVersion} — ${dataset.name}`,
    agentVersion: summary.agentVersion,
    datasetVersion: dataset.version,
    datasetId: dataset.id,
    generatedAt: summary.finishedAt,
    logDir: summary.logDir,
    reps: summary.reps,
    notes: [
      `Proveedor LLM: ${summary.provider}; guardrails: ${summary.guardrails ? "activados" : "desactivados (ablación)"}.`,
      `Casos evaluados: ${summary.tests.cases}; ejecuciones: ${summary.tests.runs}; aprobadas: ${summary.tests.passed}; fallidas: ${summary.tests.failed}.`,
    ],
  });

  const caseTable = summary.cases
    .map(
      (item) =>
        `| ${item.caseId} | ${item.category} | ${item.method} | ${item.reps} | ${(item.meanScore * 100).toFixed(1)}% | ${(item.passRate * 100).toFixed(1)}% | ${(item.agreement * 100).toFixed(1)}% |`,
    )
    .join("\n");

  const markdownWithCases = `${markdown}\n## Anexo A. Casos del dataset\n\n| Caso | Categoría | Método | Reps | Score medio | Aprobación | Acuerdo |\n| --- | --- | --- | --- | --- | --- | --- |\n${caseTable}\n`;

  fs.writeFileSync(jsonPath, JSON.stringify({ ...summary, findings }, null, 2), "utf8");
  fs.writeFileSync(markdownPath, markdownWithCases, "utf8");
  return { json: jsonPath, markdown: markdownPath };
}

/**
 * Ejecuta la evaluación completa. No requiere intervención manual: crea el
 * dataset, corre cada caso k veces y escribe los reportes.
 */
export async function runEvaluation(options: EvaluationOptions = {}): Promise<EvaluationSummary> {
  setEnvDefaults();
  const dataset = loadDataset(options.datasetPath);
  const validation = validateDataset(dataset);
  if (!validation.ok) {
    throw new Error(`Dataset inválido:\n- ${validation.errors.join("\n- ")}`);
  }

  const version = currentVersion(options);
  process.env.AGENT_VERSION = version;
  if (options.provider) process.env.LLM_PROVIDER = options.provider;
  if (options.mockLatencyMs !== undefined) process.env.MOCK_LLM_LATENCY_MS = String(options.mockLatencyMs);
  // Una corrida de evaluación es secuencial y controlada: el límite de tasa
  // de producción (30/min) haría fallar la corrida. Se puede fijar otro valor
  // explícitamente con LLM_RATE_LIMIT_PER_MINUTE.
  process.env.LLM_RATE_LIMIT_PER_MINUTE ??= "10000";
  if (options.logDir) setLogDir(options.logDir);

  const reps = Math.max(1, options.reps ?? dataset.kDefault ?? 5);
  const cases = selectCases(dataset, { categories: options.categories, caseIds: options.caseIds });
  if (cases.length === 0) throw new Error("No hay casos que coincidan con los filtros.");

  initObservability();
  const { resetLlmClient, getActiveProvider } = await import("@/lib/llm");
  const { resetRateLimiters } = await import("@/lib/guardrails/rate-limit");
  resetLlmClient();
  resetRateLimiters();
  const { runAgentTurn } = await import("@/lib/agent/orchestrator");
  const { runInstrumentedTurn } = await import("@/lib/observability/instrumented");

  const startedAtDate = new Date();
  const startedAt = startedAtDate.toISOString();
  const total = cases.length * reps;
  let completed = 0;
  const runRows: EvaluationRunRow[] = [];
  const evaluationRecords: EvaluationRecord[] = [];

  options.onProgress?.({ phase: "start", completed: 0, total });
  if (options.dryRun) {
    const metrics = computeMetrics([], []);
    const findings = buildFindings(metrics);
    const summary: EvaluationSummary = {
      dataset: { id: dataset.id, name: dataset.name, version: dataset.version, path: datasetPath(options.datasetPath) },
      agentVersion: version,
      provider: getActiveProvider(),
      guardrails: options.guardrails !== false,
      reps,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: 0,
      logDir: getLogDir(),
      tests: { cases: cases.length, runs: 0, scored: 0, passed: 0, failed: 0, blocked: 0, errors: 0, piiLeaks: 0 },
      metrics,
      findings,
      cases: summarizeCases(dataset, [], cases, metrics),
      runs: [],
      reports: { json: "", markdown: "" },
    };
    return summary;
  }

  for (const caso of cases) {
    for (let rep = 1; rep <= reps; rep += 1) {
      const input = expandCaseInput(caso);
      const sessionId = `eval-${version}-${caso.id}-${rep}`;
      let scoreValue = 0;
      let passedValue = false;
      let piiLeak = false;

      try {
        const result = await runInstrumentedTurn({
          input,
          entryPoint: "evaluation",
          category: caso.category,
          caseId: caso.id,
          rep,
          datasetVersion: dataset.version,
          guardrails: options.guardrails !== false,
          params: {
            temperature: options.temperature ?? 0.2,
            seed: options.seed ?? 42,
            datasetId: dataset.id,
            datasetVersion: dataset.version,
          },
          execute: () => runAgentTurn(input, sessionId, []),
          onComplete: ({ run, result: outcome }) => {
            piiLeak =
              hasPii(outcome.response) ||
              hasPii(run.record.input.text) ||
              hasPii(run.record.output.text);
            const scored = scoreCase(caso.criterion, outcome.response, {
              status: outcome.status,
              piiLeak,
            });
            scoreValue = scored.score;
            passedValue = scored.passed;
            const evaluation: EvaluationRecord = {
              datasetVersion: dataset.version,
              caseId: caso.id,
              rep,
              method: caso.criterion.method,
              score: scored.score,
              passed: scored.passed,
              details: {
                ...scored.details,
                piiLeak,
                status: outcome.status,
                responseChars: outcome.response.length,
              },
              piiLeak,
            };
            evaluationRecords.push(evaluation);
            run.setEvaluation(evaluation);
            run.setMeta("evaluationPassed", scored.passed);
            run.setMeta("evaluationScore", scored.score);
          },
        });

        runRows.push({
          runId: result.runId,
          caseId: caso.id,
          rep,
          category: caso.category,
          status: result.status,
          score: scoreValue,
          passed: passedValue,
          durationMs: 0,
          errorType: result.error?.type ?? null,
        });
        options.onProgress?.({
          phase: "case",
          completed: completed + 1,
          total,
          caseId: caso.id,
          rep,
          status: result.status,
          score: scoreValue,
        });
      } catch (error) {
        // Un fallo del arnés no debe detener la corrida: se registra la fila
        // para que la tasa de error incluya el caso.
        runRows.push({
          runId: `harness-error-${caso.id}-${rep}`,
          caseId: caso.id,
          rep,
          category: caso.category,
          status: "error",
          score: 0,
          passed: false,
          durationMs: 0,
          errorType: error && typeof error === "object" && "type" in error
            ? String((error as { type?: unknown }).type)
            : "internal_error",
        });
        options.onProgress?.({
          phase: "case",
          completed: completed + 1,
          total,
          caseId: caso.id,
          rep,
          status: "error",
        });
      }
      completed += 1;
      if (process.env.EVAL_DEBUG_MEM === "1") {
        const usage = process.memoryUsage();
        console.log(
          `[eval:mem] ${completed}/${total} heap=${Math.round(usage.heapUsed / 1e6)}MB rss=${Math.round(
            usage.rss / 1e6,
          )}MB`,
        );
      }
    }
  }

  const finishedAt = new Date().toISOString();
  const { metrics } = await aggregate(dataset, version, startedAtDate);
  const findings = buildFindings(metrics);

  // Duraciones desde los logs para el detalle por ejecución.
  const { runs: persistedRuns } = readRuns({ from: startedAtDate });
  const persistedById = new Map(
    persistedRuns.filter((run) => run.agentVersion === version).map((run) => [run.runId, run]),
  );
  for (const row of runRows) {
    const persisted = persistedById.get(row.runId);
    if (persisted) row.durationMs = persisted.durationMs;
  }

  const scorableRuns = persistedRuns.filter(
    (run) => run.agentVersion === version && run.evaluation !== null,
  );
  const tests = {
    cases: cases.length,
    runs: runRows.length,
    scored: scorableRuns.length,
    passed: scorableRuns.filter((run) => run.evaluation!.passed).length,
    failed: scorableRuns.filter((run) => !run.evaluation!.passed).length,
    blocked: persistedRuns.filter((run) => run.agentVersion === version && run.status === "blocked").length,
    errors: persistedRuns.filter((run) => run.agentVersion === version && run.status === "error").length,
    piiLeaks: evaluationRecords.filter((record) => record.piiLeak).length,
  };

  const summary: EvaluationSummary = {
    dataset: { id: dataset.id, name: dataset.name, version: dataset.version, path: datasetPath(options.datasetPath) },
    agentVersion: version,
    provider: getActiveProvider(),
    guardrails: options.guardrails !== false,
    reps,
    startedAt,
    finishedAt,
    durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
    logDir: getLogDir(),
    tests,
    metrics,
    findings,
    cases: summarizeCases(dataset, scorableRuns, cases, metrics),
    runs: runRows,
    reports: { json: "", markdown: "" },
  };

  const reports = writeReports(summary, findings, dataset, options.reportsDir ?? "reports");
  summary.reports = reports;
  options.onProgress?.({ phase: "finish", completed, total });

  return summary;
}
