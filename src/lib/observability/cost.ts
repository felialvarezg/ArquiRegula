/** =========================================================================
 *  Costo estimado por tokens — ArquiRegula Chile (RF-01 · RF-10)
 *
 *  Precios de referencia en USD por millón de tokens. Un modelo desconocido
 *  o local tiene costo 0. Se pueden fijar explícitamente con las variables
 *  LLM_PRICE_INPUT_PER_1M y LLM_PRICE_OUTPUT_PER_1M (tienen prioridad).
 * =========================================================================
 */

import type { CostRecord } from "./types";

export interface ModelPricing {
  inputPer1M: number;
  outputPer1M: number;
}

const REFERENCE_PRICING: Record<string, ModelPricing> = {
  "gpt-4o-mini": { inputPer1M: 0.15, outputPer1M: 0.6 },
  "gpt-4o": { inputPer1M: 2.5, outputPer1M: 10 },
  "llama-3.3-70b-versatile": { inputPer1M: 0.59, outputPer1M: 0.79 },
  "llama3.2": { inputPer1M: 0, outputPer1M: 0 },
  mock: { inputPer1M: 0, outputPer1M: 0 },
};

function envPrice(name: string): number | null {
  const parsed = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** Resuelve el precio aplicable a un modelo. */
export function getPricing(model: string): ModelPricing & { known: boolean } {
  const envInput = envPrice("LLM_PRICE_INPUT_PER_1M");
  const envOutput = envPrice("LLM_PRICE_OUTPUT_PER_1M");
  if (envInput !== null || envOutput !== null) {
    return { inputPer1M: envInput ?? 0, outputPer1M: envOutput ?? 0, known: true };
  }
  const key = Object.keys(REFERENCE_PRICING).find((name) => model.toLowerCase().includes(name));
  if (key) return { ...REFERENCE_PRICING[key], known: true };
  return { inputPer1M: 0, outputPer1M: 0, known: false };
}

/** Combina dos costos acumulados (suma de USD, mantiene el flag de estimación). */
export function addCost(a: CostRecord, b: CostRecord): CostRecord {
  return {
    usd: a.usd + b.usd,
    estimated: a.estimated || b.estimated,
    inputPer1M: Math.max(a.inputPer1M, b.inputPer1M),
    outputPer1M: Math.max(a.outputPer1M, b.outputPer1M),
  };
}

/** Calcula el costo de una llamada. Si el uso es estimado o el precio se desconoce, queda marcado. */
export function estimateCost(model: string, tokens: { input: number; output: number; estimated: boolean }): CostRecord {
  const pricing = getPricing(model);
  return {
    usd: (tokens.input / 1_000_000) * pricing.inputPer1M + (tokens.output / 1_000_000) * pricing.outputPer1M,
    estimated: tokens.estimated || !pricing.known,
    inputPer1M: pricing.inputPer1M,
    outputPer1M: pricing.outputPer1M,
  };
}
