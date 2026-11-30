/**
 * API: chat con el Agente de Arquitectura.
 *  POST /api/chat
 *
 * Body: { sessionId?, message, flowId?, type?, caseData? }
 *
 * Flujo:
 *  1. Valida el flujo solicitado (si aplica).
 *  2. Ejecuta el turno dentro del pipeline instrumentado: guardrails de
 *     entrada, plan + herramientas + memoria, guardrails de salida, confianza
 *     y marcado para revisión humana (RF-01, RF-02, RF-18, RF-20).
 *  3. Crea o reutiliza la sesión y persiste el mensaje y la respuesta con
 *     trazabilidad (fuentes, herramientas, run_id).
 *  4. Devuelve respuesta + fuentes + herramientas + estado de revisión.
 */
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  runAgentTurn,
  FLOW_REGISTRY,
  DOCUMENT_TYPES,
  type FlowId,
  type FlowContext,
  type PlanStep,
  type ToolName,
  type Plan,
  planFlow,
} from "@/lib/agent/architecture-agent";
import type { AgentTurnResult, Flow } from "@/lib/agent/types";
import { executeTool, getTool } from "@/lib/agent/tool";
import { synthesizeAgentResponse } from "@/lib/agent/orchestrator";
import { classifyIntent as classifyIntentFn } from "@/lib/agent/planner";
import { getActiveProvider } from "@/lib/llm";
import { ChatBodySchema } from "@/lib/validation/schemas";
import { runInstrumentedTurn } from "@/lib/observability/instrumented";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const parsed = ChatBodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos inválidos en el cuerpo de la petición", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const { message, sessionId, flowId, type, caseData } = parsed.data;
    const userMessage = message.trim();

    // 1. Validar flujo si se especificó un flowId
    let flow: Flow | undefined;
    if (flowId) {
      flow = FLOW_REGISTRY.get(flowId as FlowId);
      if (!flow) {
        return NextResponse.json(
          {
            error: `Flujo no válido: ${flowId}. Usa uno de: ${FLOW_REGISTRY.list()
              .map((f) => f.id)
              .join(", ")}`,
          },
          { status: 400 },
        );
      }
    }

    // 2. Estado de la conversación (se crea dentro de `execute` para que un
    //    intento bloqueado por guardrails no abra una sesión nueva).
    let activeSessionId: string | null = sessionId ?? null;
    let sessionTitle: string | null = null;
    let executedFlowId: FlowId | null = null;

    const result = await runInstrumentedTurn({
      input: userMessage,
      entryPoint: "chat_api",
      params: {
        temperature: Number(process.env.LLM_TEMPERATURE ?? 0.3),
        flowId: flowId ?? null,
        documentType: type ?? null,
      },
      execute: async (): Promise<AgentTurnResult> => {
        // Crea o reutiliza sesión
        let session = activeSessionId
          ? await db.chatSession.findUnique({ where: { id: activeSessionId } })
          : null;
        if (!session) {
          session = await db.chatSession.create({ data: { title: userMessage.slice(0, 60) } });
        }
        activeSessionId = session.id;
        sessionTitle = session.title;

        // Persiste mensaje del usuario
        await db.chatMessage.create({
          data: { sessionId: session.id, role: "user", content: userMessage },
        });

        // Recupera historial (excluyendo el mensaje recién insertado)
        const history = await db.chatMessage.findMany({
          where: { sessionId: session.id },
          orderBy: { createdAt: "asc" },
        });
        const historyForAgent = history.slice(0, -1) as Array<{
          role: "user" | "assistant";
          content: string;
        }>;

        // Decide cómo ejecutar el agente
        if (flow) {
          const ctx: FlowContext = {
            sessionId: session.id,
            query: userMessage,
            caseData: { ...caseData },
            memory: new (await import("@/lib/agent/memory")).MemoryManager(),
          };
          if (typeof type === "string" && DOCUMENT_TYPES[type as keyof typeof DOCUMENT_TYPES]) {
            ctx.caseData = { ...caseData, docType: type };
          }
          const flowPlan = flow.steps.length ? planFlow(flow, ctx) : null;
          if (flowPlan) {
            executedFlowId = flow.id;
            return executeFlowPlan(flowPlan, flow.id, userMessage, session.id, historyForAgent);
          }
        }

        return runAgentTurn(userMessage, session.id, historyForAgent);
      },
    });

    // 3. Persiste la respuesta final (incluida la respuesta segura de un bloqueo)
    if (activeSessionId) {
      await db.chatMessage.create({
        data: {
          sessionId: activeSessionId,
          role: "assistant",
          content: result.response,
          sources: JSON.stringify({
            rag: result.sources,
            web: result.webSources,
            flowId: executedFlowId,
            runId: result.runId,
          }),
          toolsUsed: JSON.stringify(result.toolsUsed),
        },
      });

      await db.chatSession.update({
        where: { id: activeSessionId },
        data: {
          updatedAt: new Date(),
          title:
            sessionTitle && sessionTitle !== "Nueva consulta"
              ? sessionTitle
              : userMessage.slice(0, 60),
        },
      });
    }

    const payload = {
      sessionId: activeSessionId,
      response: result.response,
      sources: result.sources,
      webSources: result.webSources,
      toolsUsed: result.toolsUsed,
      flowId: executedFlowId ?? null,
      runId: result.runId,
      status: result.status,
      blocked: result.blocked,
      flaggedForReview: result.flaggedForReview,
      confidence: result.confidence,
      reviewReasons: result.reviewReasons,
      disclosure: result.disclosure,
    };

    // 4. Entrada rechazada por guardrails: no llegó al LLM (RF-18).
    if (!result.guardrails.input.ok) {
      return NextResponse.json(
        {
          ...payload,
          error: result.guardrails.input.message,
          guardrail: result.guardrails.input,
        },
        { status: 400 },
      );
    }

    // 5. Fallo interno ya registrado y clasificado (RF-03).
    if (result.status === "error") {
      return NextResponse.json(
        {
          ...payload,
          error: "El agente no pudo procesar la consulta",
          detail: result.error?.message ?? "Error desconocido",
        },
        { status: 500 },
      );
    }

    return NextResponse.json(payload);
  } catch (err) {
    console.error("[api/chat POST]", err);
    const message = err instanceof Error ? err.message : "Error desconocido";
    return NextResponse.json(
      { error: "El agente no pudo procesar la consulta", detail: message },
      { status: 500 },
    );
  }
}

async function executeFlowPlan(
  plan: Plan,
  flowId: FlowId,
  query: string,
  sessionId: string | null,
  historyForAgent: Array<{ role: "user" | "assistant"; content: string }>,
): Promise<AgentTurnResult> {
  // Ejecuta correctamente los pasos del flujo, aplicando los mismos
  // mapeos de argumentos que el orquestador de turnos normal.
  const planSteps: Array<{ id: string; result?: string; error?: string }> = [];
  const sources = new Map<string, AgentTurnResult["sources"][number]>();
  const webSources = new Map<string, AgentTurnResult["webSources"][number]>();
  const toolsUsed = new Set<string>();

  for (const step of plan.steps) {
    if (step.tool === "synthesize" || step.tool === "compaction") {
      step.status = "success";
      continue;
    }
    if (step.tool === "ask_clarify") {
      step.status = "success";
      planSteps.push({
        id: step.id,
        result: "¿Podrías compartir los antecedentes que faltan para revisar el caso?",
      });
      break;
    }

    const tool = getTool(step.tool as ToolName);
    if (!tool) {
      planSteps.push({ id: step.id, result: `Herramienta no disponible: ${step.tool}` });
      step.status = "failed";
      continue;
    }

    const args: Record<string, unknown> = { ...step.args };
    const intent = classifyIntentFn(query);
    if (step.tool === "query_knowledge" && !args.query) {
      args.query = query;
    }
    if (step.tool === "web_search" && !args.query) {
      args.query = `${query} Chile regularización edificación DOM`;
    }
    if (step.tool === "generate_document" && !args.caseData) {
      args.caseData = "Sin antecedentes proporcionados (POR COMPLETAR)";
    }
    if (step.tool === "generate_document" && !args.docType && intent === "document") {
      args.docType = "memoria_explicativa";
    }

    const toolResult = await executeTool(step.tool as ToolName, args);
    if (toolResult.kind === "json" || Array.isArray(toolResult.data)) {
      toolsUsed.add(step.tool);
      if (Array.isArray(toolResult.data)) {
        for (const item of toolResult.data) {
          if (!item || typeof item !== "object") continue;
          const entry = item as Record<string, unknown>;
          if (typeof entry.id === "string" && typeof entry.title === "string") {
            sources.set(entry.id, {
              id: entry.id,
              title: entry.title,
              source: typeof entry.source === "string" ? entry.source : "",
              article: typeof entry.article === "string" ? entry.article : "",
              category: typeof entry.category === "string" ? entry.category : "",
              content: typeof entry.preview === "string" ? entry.preview : "",
              url: typeof entry.url === "string" ? entry.url : null,
              score: typeof entry.score === "number" ? entry.score : 0,
            });
          }
          if (
            typeof entry.url === "string" &&
            typeof entry.title === "string" &&
            typeof entry.hostName === "string"
          ) {
            webSources.set(entry.url, {
              title: entry.title,
              url: entry.url,
              snippet: typeof entry.snippet === "string" ? entry.snippet : "",
              hostName: typeof entry.hostName === "string" ? entry.hostName : "",
            });
          }
        }
      }
    }
    planSteps.push({
      id: step.id,
      result: toolResult.content,
      error:
        toolResult.kind === "text" && toolResult.content.includes("Error")
          ? toolResult.content
          : undefined,
    });

    if (toolResult.kind === "text" && toolResult.content.includes("Error")) {
      step.status = "failed";
      step.error = toolResult.content;
    } else {
      step.status = "success";
      step.result = toolResult.content;
    }
  }

  const finalResponse = await synthesizeAgentResponse(plan, planSteps, query, historyForAgent);

  return {
    response: finalResponse,
    sources: [...sources.values()],
    webSources: [...webSources.values()],
    toolsUsed: [...toolsUsed],
    memory: { entries: [], summary: "Flujo ejecutado correctamente." },
    provider: getActiveProvider(),
    decision: { type: "flow" as const, flowId, plan },
  };
}
