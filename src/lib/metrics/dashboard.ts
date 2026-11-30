/** Contrato compartido entre la API de observabilidad y el dashboard (RF-14, RF-15). */

import type { Finding } from "@/lib/analysis/findings";
import type { ParseStats } from "@/lib/observability/logstore";
import type { RunRecord, RunStatus, ScenarioCategory } from "@/lib/observability/types";
import type { MetricsSummary } from "@/lib/metrics/types";

export interface DashboardRun {
  runId: string;
  timestamp: string;
  durationMs: number;
  status: RunStatus;
  agentVersion: string;
  promptVersion: string;
  model: string;
  category: ScenarioCategory;
  caseId: string | null;
  rep: number | null;
  confidence: number;
  flaggedForReview: boolean;
  flagReasons: string[];
  tokensTotal: number;
  costUsd: number;
  errorType: string | null;
  evaluation: { score: number; passed: boolean; method: string } | null;
  inputPreview: string;
  outputPreview: string;
  toolsUsed: string[];
  hasPii: boolean;
}

export interface DashboardResponse {
  metrics: MetricsSummary;
  findings: Finding[];
  runs: DashboardRun[];
  versions: string[];
  categories: string[];
  totalRuns: number;
  parseStats: { runs: ParseStats; spans: ParseStats };
}

/** Proyecta un `RunRecord` al contrato liviano del dashboard. */
export function toDashboardRun(run: RunRecord): DashboardRun {
  return {
    runId: run.runId,
    timestamp: run.timestamp,
    durationMs: run.durationMs,
    status: run.status,
    agentVersion: run.agentVersion,
    promptVersion: run.promptVersion,
    model: run.model.name || run.model.provider,
    category: run.scenario.category,
    caseId: run.scenario.caseId,
    rep: run.scenario.rep,
    confidence: run.confidence,
    flaggedForReview: run.flaggedForReview,
    flagReasons: run.flagReasons,
    tokensTotal: run.tokens.total,
    costUsd: run.cost.usd,
    errorType: run.error?.type ?? null,
    evaluation: run.evaluation
      ? {
          score: run.evaluation.score,
          passed: run.evaluation.passed,
          method: run.evaluation.method,
        }
      : null,
    inputPreview: run.input.text,
    outputPreview: run.output.text,
    toolsUsed: run.toolsUsed,
    hasPii: run.input.hasPii,
  };
}

export interface RunDetailResponse {
  run: DashboardRun & {
    input: { text: string; length: number; truncated: boolean; hasPii: boolean; piiTypes: string[] };
    output: { text: string; length: number; truncated: boolean };
    params: Record<string, unknown>;
    error: { type: string; message: string; statusCode?: number | null } | null;
    resources: {
      cpuPercentAvg: number;
      cpuPercentPeak: number;
      memRssAvgBytes: number;
      memRssPeakBytes: number;
      samples: number;
    };
    tokens: { input: number; output: number; total: number; estimated: boolean };
    evaluation: {
      datasetVersion: string;
      caseId: string;
      rep: number;
      method: string;
      score: number;
      passed: boolean;
      details: Record<string, unknown>;
      piiLeak: boolean | null;
    } | null;
    meta: Record<string, unknown>;
  };
  spans: Array<{
    spanId: string;
    parentSpanId: string | null;
    name: string;
    kind: string;
    startedAt: string;
    durationMs: number;
    status: string;
    error: { type: string; message: string } | null;
    inputSummary: Record<string, unknown>;
    outputSummary: Record<string, unknown>;
  }>;
  disclosure: string;
}
