/**
 * Detalle de una ejecución y su traza — ArquiRegula Chile (RF-02 · RF-15).
 *
 * GET /api/observability/runs/:runId
 */
import { NextResponse } from "next/server";
import { getRun, getSpans } from "@/lib/observability/logstore";
import { toDashboardRun } from "@/lib/metrics/dashboard";
import { DISCLOSURE_NOTICE } from "@/lib/guardrails/confidence";
import type { RunDetailResponse } from "@/lib/metrics/dashboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: Promise<{ runId: string }> },
) {
  const { runId } = await context.params;
  const run = getRun(runId);
  if (!run) {
    return NextResponse.json({ error: `No existe la ejecución ${runId}.` }, { status: 404 });
  }
  const spans = getSpans(runId);

  const response: RunDetailResponse = {
    run: {
      ...toDashboardRun(run),
      input: run.input,
      output: run.output,
      params: run.params,
      error: run.error,
      resources: run.resources,
      tokens: run.tokens,
      evaluation: run.evaluation,
      meta: run.meta,
    },
    spans: spans.map((span) => ({
      spanId: span.spanId,
      parentSpanId: span.parentSpanId,
      name: span.name,
      kind: span.kind,
      startedAt: span.startedAt,
      durationMs: span.durationMs,
      status: span.status,
      error: span.error,
      inputSummary: span.inputSummary,
      outputSummary: span.outputSummary,
    })),
    disclosure: DISCLOSURE_NOTICE,
  };

  return NextResponse.json(response);
}
