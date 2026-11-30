/** Tipos de las métricas agregadas (RF-06 a RF-12). */

import type {
  EntryPoint,
  ErrorType,
  RunStatus,
  ScenarioCategory,
  SpanKind,
} from "@/lib/observability/types";

export interface MetricsFilter {
  from?: Date;
  to?: Date;
  category?: ScenarioCategory | "all";
  version?: string | "all";
  review?: "all" | "flagged" | "not_flagged";
  entryPoint?: EntryPoint | "all";
}

export interface LatencyStats {
  count: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
}

export interface CategoryBreakdown {
  runs: number;
  success: number;
  error: number;
  blocked: number;
  reviewed: number;
}

export interface AccuracyBreakdown {
  score: number;
  passRate: number;
  evaluatedRuns: number;
  cases: number;
  reps: number;
  /** Run ids de evaluaciones no aprobadas (evidencia para RF-13). */
  failedRunIds: string[];
}

export interface ConsistencyCase {
  caseId: string;
  category: ScenarioCategory;
  reps: number;
  /** Tasa de acuerdo (respuesta modal / repeticiones). */
  agreement: number;
  /** Varianza de los puntajes de evaluación entre repeticiones. */
  scoreVariance: number;
  meanScore: number;
  /** Run ids que sustentan la medición (evidencia RF-13). */
  runIds: string[];
}

export interface ConsistencyBreakdown {
  agreement: number;
  cases: number;
  byCategory: Record<string, number>;
  byCase: ConsistencyCase[];
}

export interface ErrorBreakdown {
  totalErrorRuns: number;
  failed: number;
  blocked: number;
  rate: number;
  byType: Record<string, number>;
  byCategory: Record<string, { runs: number; errors: number; rate: number }>;
  spanErrors: number;
  spanErrorsByKind: Record<string, number>;
}

export interface ResourceAggregate {
  avgInputTokens: number;
  avgOutputTokens: number;
  avgTotalTokens: number;
  totalCostUsd: number;
  avgCostUsd: number;
  cpuPercentAvg: number;
  cpuPercentPeak: number;
  memRssAvgBytes: number;
  memRssPeakBytes: number;
  samples: number;
}

export interface StepBottleneck {
  kind: SpanKind;
  name: string;
  count: number;
  totalMs: number;
  shareOfStepTime: number;
  shareOfRunTime: number;
  p95: number;
  max: number;
}

export interface SlowRun {
  runId: string;
  durationMs: number;
  category: ScenarioCategory;
  caseId: string | null;
  status: RunStatus;
  agentVersion: string;
}

export interface BottleneckAnalysis {
  steps: StepBottleneck[];
  critical: StepBottleneck | null;
  slowRuns: SlowRun[];
  p95Total: number;
  slowRunThresholdMs: number;
}

export interface LatencySeriesPoint {
  bucket: string;
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export interface Anomaly {
  id: string;
  kind: "latency" | "tokens" | "cost" | "error_rate";
  description: string;
  value: number;
  threshold: number;
  runIds: string[];
  category: ScenarioCategory | "all";
}

export interface FailurePattern {
  id: string;
  dimension: "error_type" | "category" | "input_length" | "pii" | "injection" | "confidence";
  label: string;
  total: number;
  failures: number;
  rate: number;
  runIds: string[];
  recommendation: string;
}

export interface MetricsSummary {
  generatedAt: string;
  filters: {
    from: string | null;
    to: string | null;
    category: string;
    version: string;
    review: string;
    entryPoint: string;
  };
  totals: {
    runs: number;
    success: number;
    error: number;
    blocked: number;
    reviewed: number;
    versions: string[];
    categories: string[];
  };
  accuracy: {
    overall: number;
    passRate: number;
    evaluatedRuns: number;
    byCategory: Record<string, AccuracyBreakdown>;
    byMethod: Record<string, { runs: number; score: number; passRate: number }>;
  };
  consistency: ConsistencyBreakdown;
  errors: ErrorBreakdown;
  latency: {
    overall: LatencyStats;
    byCategory: Record<string, LatencyStats>;
    byStepKind: Record<string, LatencyStats>;
    stepByCategory: Record<string, Record<string, LatencyStats>>;
    series: LatencySeriesPoint[];
  };
  resources: {
    overall: ResourceAggregate;
    byCategory: Record<string, ResourceAggregate>;
  };
  bottlenecks: BottleneckAnalysis;
  anomalies: Anomaly[];
  patterns: FailurePattern[];
}

export interface ErrorTypeCount {
  type: ErrorType;
  count: number;
}
