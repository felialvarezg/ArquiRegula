/**
 * API: generación de documentos de regularización.
 *  POST /api/generate-document
 *
 * Body: {
 *   sessionId?: string,
 *   type: "memoria_explicativa" | "checklist_dom" | "formulario_unico" | "dictamen_previo",
 *   caseData: { ... }
 * }
 *
 * Cada generación queda registrada como una ejecución (`entryPoint:
 * document_api`) con sus pasos, tokens, costo, confianza y validación de
 * salida (RF-01, RF-02, RF-03, RF-18, RF-20).
 */
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { GenerateDocumentBodySchema } from "@/lib/validation/schemas";
import { generateRegularizationDocument } from "@/lib/agent/architecture-agent";
import { DOCUMENT_TYPES } from "@/lib/rag/prompts";
import { getActiveProvider } from "@/lib/llm";
import { runInstrumentedTurn } from "@/lib/observability/instrumented";
import type { AgentTurnResult } from "@/lib/agent/types";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const parsed = GenerateDocumentBodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos inválidos en el cuerpo de la petición", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const { type: docType, caseData } = parsed.data;
    const caseDataText = objectToCaseText(caseData ?? {});
    const title = DOCUMENT_TYPES[docType].label;

    const result = await runInstrumentedTurn({
      input: caseDataText,
      entryPoint: "document_api",
      category: "tipico",
      params: { documentType: docType, temperature: Number(process.env.LLM_TEMPERATURE ?? 0.3) },
      execute: async (): Promise<AgentTurnResult> => {
        const { content, sources } = await generateRegularizationDocument({
          docType,
          docLabel: title,
          caseData: caseDataText,
        });
        return {
          response: content,
          sources,
          webSources: [],
          toolsUsed: ["generate_document"],
          memory: { entries: [], summary: "" },
          provider: getActiveProvider(),
          decision: { type: "stop" },
        };
      },
    });

    if (!result.guardrails.input.ok) {
      return NextResponse.json(
        {
          error: result.guardrails.input.message,
          response: result.response,
          runId: result.runId,
          blocked: true,
          disclosure: result.disclosure,
        },
        { status: 400 },
      );
    }

    if (result.status === "error") {
      return NextResponse.json(
        {
          error: "No se pudo generar el documento",
          detail: result.error?.message ?? "Error desconocido",
          runId: result.runId,
          disclosure: result.disclosure,
        },
        { status: 500 },
      );
    }

    // Persiste el documento si hay sesión
    const sessionId = typeof body?.sessionId === "string" ? body.sessionId : undefined;
    if (sessionId) {
      const created = await db.generatedDocument.create({
        data: {
          sessionId,
          type: docType,
          title,
          content: result.response,
          metadata: JSON.stringify(caseData ?? {}),
        },
      });
      return NextResponse.json({
        document: created,
        sources: result.sources,
        type: docType,
        label: title,
        runId: result.runId,
        flaggedForReview: result.flaggedForReview,
        confidence: result.confidence,
        disclosure: result.disclosure,
      });
    }

    return NextResponse.json({
      document: { title, content: result.response, type: docType },
      sources: result.sources,
      type: docType,
      label: title,
      runId: result.runId,
      flaggedForReview: result.flaggedForReview,
      confidence: result.confidence,
      disclosure: result.disclosure,
    });
  } catch (err) {
    console.error("[api/generate-document POST]", err);
    const message = err instanceof Error ? err.message : "Error desconocido";
    return NextResponse.json(
      { error: "No se pudo generar el documento", detail: message },
      { status: 500 },
    );
  }
}

/** Convierte el objeto caseData en un texto estructurado legible por el LLM. */
function objectToCaseText(data: Record<string, unknown>): string {
  const labels: Record<string, string> = {
    propietario: "Nombre del propietario",
    comuna: "Comuna",
    rolAvaluo: "Rol de avalúo",
    direccion: "Dirección del predio",
    tipoObra: "Tipo de obra a regularizar",
    superficie: "Superficie construida (m²)",
    fechaConstruccion: "Fecha aproximada de construcción",
    destino: "Destino o uso actual",
    descripcion: "Descripción de la obra y antecedentes",
    pisos: "Número de pisos",
    materiales: "Materiales predominantes",
    planRegulador: "Zonificación del plan regulador (si se conoce)",
    observaciones: "Observaciones adicionales",
  };

  const lines: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null || value === "") continue;
    const label = labels[key] ?? key;
    lines.push(`- ${label}: ${value}`);
  }
  if (lines.length === 0) {
    return "(No se proporcionaron antecedentes específicos. El usuario debe completarlos.)";
  }
  return lines.join("\n");
}
