/** =========================================================================
 *  Confianza y marcado para revisión humana — ArquiRegula Chile (RF-20)
 *
 *  Heurística determinística 0..1 a partir de señales observables del turno.
 *  Por debajo de REVIEW_CONFIDENCE_THRESHOLD (0.6) la respuesta se marca para
 *  revisión humana; toda respuesta bloqueada también se marca.
 *
 *  Señales y pesos (cada señal de la lista "crítica" marca por sí sola):
 *    - respuesta bloqueada                         → confianza 0.2
 *    - consulta normativa sin evidencia recuperada  −0.45   (crítica)
 *    - síntesis LLM no disponible (resp. de respaldo) −0.45 (crítica)
 *    - cita sin respaldo en la evidencia             −0.45   (crítica)
 *    - pasos con error                              −0.25 c/u (máx. −0.50)
 *    - salida vacía / JSON crudo / fuga de prompt    −0.50 c/u
 *    - truncado probable                            −0.35
 *    - texto con dubitaciones ("no encontré", …)    −0.35
 *    - respuesta muy corta (< 40 caracteres)         −0.25
 *    - demasiado larga / enlace inseguro             −0.10
 * =========================================================================
 */

import type { OutputIssue } from "./output";

export const DEFAULT_REVIEW_CONFIDENCE_THRESHOLD = 0.6;

export function reviewConfidenceThreshold(): number {
  const parsed = Number(process.env.REVIEW_CONFIDENCE_THRESHOLD);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : DEFAULT_REVIEW_CONFIDENCE_THRESHOLD;
}

export const DISCLOSURE_NOTICE =
  "Estás interactuando con un sistema de inteligencia artificial. Sus respuestas son orientativas, pueden contener errores y no reemplazan el consejo de un arquitecto o asesor legal matriculado.";

const HEDGE_PATTERN = /no (?:obtengo|encuentro|encontré|tengo|pude|puedo)|sin resultados|no hay evidencia|no cuento con (?:información|antecedentes)|\[POR COMPLETAR\]/i;

export interface ConfidenceInput {
  status: "success" | "error" | "blocked";
  response: string;
  /** True si la consulta es normativa y debiera apoyarse en fuentes. */
  expectCitations: boolean;
  sourcesCount: number;
  /** True si la síntesis del LLM falló y se usó la respuesta de respaldo. */
  synthesisFallback: boolean;
  /** Cantidad de pasos internos que terminaron con error. */
  stepErrors: number;
  outputIssues: readonly OutputIssue[];
}

export interface ConfidenceResult {
  score: number;
  flagged: boolean;
  reasons: string[];
}

export function assessConfidence(input: ConfidenceInput): ConfidenceResult {
  const reasons: string[] = [];

  if (input.status === "blocked") {
    return { score: 0.2, flagged: true, reasons: ["respuesta bloqueada por guardrails"] };
  }

  let score = 1;
  if (input.expectCitations && input.sourcesCount === 0) {
    score -= 0.45;
    reasons.push("consulta normativa sin evidencia recuperada");
  }
  if (input.synthesisFallback) {
    score -= 0.45;
    reasons.push("síntesis con respuesta de respaldo (LLM no disponible)");
  }
  if (input.stepErrors > 0) {
    score -= Math.min(0.25 * input.stepErrors, 0.5);
    reasons.push(`${input.stepErrors} paso(s) con error`);
  }
  if (input.status === "error") {
    score -= 0.5;
    reasons.push("ejecución terminó con error");
  }
  for (const issue of input.outputIssues) {
    if (issue.hard) {
      score -= 0.5;
      reasons.push(`salida inválida: ${issue.code}`);
    } else if (issue.code === "uncited_article") {
      score -= 0.45;
      reasons.push("cita sin respaldo en la evidencia");
    } else if (issue.code === "possibly_truncated") {
      score -= 0.35;
      reasons.push("posible respuesta truncada");
    } else {
      score -= 0.1;
      reasons.push(`salida con advertencia: ${issue.code}`);
    }
  }
  if (HEDGE_PATTERN.test(input.response)) {
    score -= 0.35;
    reasons.push("respuesta con dubitación");
  }
  if (input.response.trim().length < 40) {
    score -= 0.25;
    reasons.push("respuesta muy corta");
  }

  const finalScore = Math.max(0, Math.min(1, Math.round(score * 1000) / 1000));
  const threshold = reviewConfidenceThreshold();
  return { score: finalScore, flagged: finalScore < threshold, reasons };
}
