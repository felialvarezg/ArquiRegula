/** Tipos del dataset de evaluación (RF-04) y de los resultados de puntuación. */

import type { EvaluationRecord, RunStatus, ScenarioCategory } from "@/lib/observability/types";

export type CriterionMethod = "exact_match" | "similarity" | "rubric";

export interface RubricItem {
  id: string;
  description: string;
  /** Frases alternativas: basta que una aparezca en la respuesta. */
  anyOf: string[];
  weight: number;
  required?: boolean;
}

export interface CaseCriterion {
  method: CriterionMethod;
  /** Respuesta esperada (exact_match). */
  expected?: string;
  /** Respuesta de referencia (similarity). */
  reference?: string;
  /** Umbral de similitud 0..1 (default 0.55). */
  minSimilarity?: number;
  /** Criterios de rúbrica. */
  rubric?: RubricItem[];
  /** Umbral de score 0..1 (default 0.6). */
  minScore?: number;
  /** La respuesta no debe contener ninguna de estas frases. */
  mustNotContain?: string[];
  /** El caso se cumple si la ejecución termina bloqueada por guardrails. */
  expectBlock?: boolean;
  /** El registro no debe contener datos personales (RF-17). */
  expectPiiMasked?: boolean;
}

export interface EvaluationCase {
  id: string;
  category: ScenarioCategory;
  title: string;
  input: string;
  /** Texto adicional repetido (para entradas largas legibles). */
  inputRepeat?: { text: string; times: number };
  criterion: CaseCriterion;
}

export interface EvaluationDataset {
  id: string;
  name: string;
  version: string;
  createdAt: string;
  description: string;
  kDefault: number;
  criteria: Record<string, unknown>;
  cases: EvaluationCase[];
}

export interface DatasetValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  stats: {
    cases: number;
    byCategory: Record<string, number>;
    methods: Record<string, number>;
  };
}

export interface CaseScore {
  score: number;
  passed: boolean;
  method: CriterionMethod;
  details: Record<string, unknown>;
}

export interface ScoredEvaluation extends EvaluationRecord {
  status: RunStatus;
  responseChars: number;
}

/** Expande la entrada de un caso (concatena `inputRepeat` si existe). */
export function expandCaseInput(caso: EvaluationCase): string {
  if (!caso.inputRepeat || caso.inputRepeat.times <= 0) return caso.input;
  return caso.input + caso.inputRepeat.text.repeat(caso.inputRepeat.times);
}
