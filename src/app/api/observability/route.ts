/**
 * API de observabilidad — ArquiRegula Chile (RF-14 · RF-15 · RF-16 · RF-20).
 *
 * GET /api/observability?from=&to=&category=&version=&review=&entryPoint=&limit=
 *
 * Devuelve las métricas agregadas y la lista de ejecuciones filtradas. El
 * dashboard consume exactamente este contrato y las mismas funciones de
 * `src/lib/metrics/aggregate.ts` que usan los scripts, por lo que los valores
 * del dashboard y los reportes coinciden (RF-09, RF-14).
 */
import { NextRequest, NextResponse } from "next/server";
import { readRuns, readSpans } from "@/lib/observability/logstore";
import { computeMetrics, filterRuns } from "@/lib/metrics/aggregate";
import { buildFindings } from "@/lib/analysis/findings";
import { SCENARIO_CATEGORIES } from "@/lib/observability/types";
import type { MetricsFilter } from "@/lib/metrics/types";
import type { ScenarioCategory } from "@/lib/observability/types";
import type { DashboardResponse } from "@/lib/metrics/dashboard";
import { toDashboardRun } from "@/lib/metrics/dashboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseDate(value: string | null, endOfDay = false): Date | undefined {
  if (!value) return undefined;
  const date = new Date(
    value.length === 10 ? `${value}T${endOfDay ? "23:59:59.999" : "00:00:00"}` : value,
  );
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function asCategory(value: string | null): ScenarioCategory | "all" {
  return value && (SCENARIO_CATEGORIES as readonly string[]).includes(value)
    ? (value as ScenarioCategory)
    : "all";
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const from = parseDate(params.get("from"));
  const to = parseDate(params.get("to"), true);
  const filter: MetricsFilter = {
    from,
    to,
    category: asCategory(params.get("category")),
    version: params.get("version") || "all",
    review:
      params.get("review") === "flagged"
        ? "flagged"
        : params.get("review") === "not_flagged"
          ? "not_flagged"
          : "all",
    entryPoint: "all",
  };
  const limit = Math.min(Math.max(Number(params.get("limit") ?? 500) || 500, 1), 2000);
  const includeRuns = params.get("includeRuns") !== "false";

  const { runs, stats: runStats } = readRuns({ from, to });
  const { spans, stats: spanStats } = readSpans({ from, to });

  const filtered = filterRuns(runs, filter);
  const metrics = computeMetrics(runs, spans, filter);
  const findings = buildFindings(metrics);

  const sortedRuns = [...filtered].sort(
    (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
  );

  const response: DashboardResponse = {
    metrics,
    findings,
    runs: includeRuns ? sortedRuns.slice(0, limit).map(toDashboardRun) : [],
    versions: [...new Set(runs.map((run) => run.agentVersion))].sort(),
    categories: [...SCENARIO_CATEGORIES],
    totalRuns: filtered.length,
    parseStats: { runs: runStats, spans: spanStats },
  };

  return NextResponse.json(response);
}
