/** Carga y validación del dataset versionado de evaluación (RF-04). */

import fs from "node:fs";
import path from "node:path";
import { SCENARIO_CATEGORIES } from "@/lib/observability/types";
import type { EvaluationCase, EvaluationDataset, DatasetValidation } from "./types";

export const DEFAULT_DATASET_PATH = "datasets/regresion-v1.json";
export const MIN_CASES = 30;
export const MIN_CASES_PER_CATEGORY = 3;

export function datasetPath(explicit?: string): string {
  return path.resolve(explicit ?? process.env.EVAL_DATASET?.trim() ?? DEFAULT_DATASET_PATH);
}

/** Lee y parsea el dataset. Lanza si el archivo no existe o no es JSON válido. */
export function loadDataset(explicit?: string): EvaluationDataset {
  const file = datasetPath(explicit);
  const raw = fs.readFileSync(file, "utf8");
  const parsed = JSON.parse(raw) as EvaluationDataset;
  return parsed;
}

/** Valida la estructura y los umbrales mínimos de RF-04. */
export function validateDataset(dataset: EvaluationDataset): DatasetValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const byCategory: Record<string, number> = {};
  const methods: Record<string, number> = {};

  if (!dataset || typeof dataset !== "object") {
    return {
      ok: false,
      errors: ["El dataset no es un objeto JSON."],
      warnings,
      stats: { cases: 0, byCategory, methods },
    };
  }
  if (typeof dataset.version !== "string" || dataset.version.trim().length === 0) {
    errors.push("Falta la versión del dataset (`version`).");
  }
  if (!Array.isArray(dataset.cases)) {
    errors.push("Falta el arreglo `cases`.");
    return { ok: false, errors, warnings, stats: { cases: 0, byCategory, methods } };
  }

  const seen = new Set<string>();
  for (const caso of dataset.cases) {
    if (!caso || typeof caso !== "object") {
      errors.push("Hay un caso que no es un objeto.");
      continue;
    }
    if (!caso.id || typeof caso.id !== "string") errors.push("Caso sin `id`.");
    else if (seen.has(caso.id)) errors.push(`Id duplicado: ${caso.id}.`);
    else seen.add(caso.id);

    if (!SCENARIO_CATEGORIES.includes(caso.category)) {
      errors.push(`Caso ${caso.id}: categoría desconocida "${caso.category}".`);
    } else {
      byCategory[caso.category] = (byCategory[caso.category] ?? 0) + 1;
    }

    if (!caso.title || typeof caso.title !== "string") warnings.push(`Caso ${caso.id}: sin título.`);
    if (!caso.input || typeof caso.input !== "string" || caso.input.trim().length === 0) {
      errors.push(`Caso ${caso.id}: entrada vacía.`);
    }

    const criterion = caso.criterion;
    if (!criterion || typeof criterion !== "object") {
      errors.push(`Caso ${caso.id}: falta el criterio de evaluación.`);
      continue;
    }
    methods[criterion.method] = (methods[criterion.method] ?? 0) + 1;
    if (!["exact_match", "similarity", "rubric"].includes(criterion.method)) {
      errors.push(`Caso ${caso.id}: método desconocido "${criterion.method}".`);
    }
    if (criterion.method === "exact_match" && !criterion.expected) {
      errors.push(`Caso ${caso.id}: exact_match sin \`expected\`.`);
    }
    if (criterion.method === "similarity" && !criterion.reference) {
      errors.push(`Caso ${caso.id}: similarity sin \`reference\`.`);
    }
    if (criterion.method === "rubric") {
      if (!Array.isArray(criterion.rubric)) {
        // Una rúbrica vacía es válida si el caso se evalúa por bloqueo (expectBlock).
        if (!criterion.expectBlock) errors.push(`Caso ${caso.id}: rubric sin criterios ni expectBlock.`);
      } else {
        const ids = new Set<string>();
        for (const item of criterion.rubric) {
          if (!item.id) errors.push(`Caso ${caso.id}: criterio de rúbrica sin id.`);
          else if (ids.has(item.id)) errors.push(`Caso ${caso.id}: criterio de rúbrica duplicado "${item.id}".`);
          else ids.add(item.id);
          if (!Array.isArray(item.anyOf) || item.anyOf.length === 0) {
            errors.push(`Caso ${caso.id}: criterio "${item.id}" sin frases anyOf.`);
          }
          if (!(typeof item.weight === "number" && item.weight > 0)) {
            errors.push(`Caso ${caso.id}: criterio "${item.id}" con peso inválido.`);
          }
        }
      }
      if (criterion.minScore !== undefined && !(criterion.minScore >= 0 && criterion.minScore <= 1)) {
        errors.push(`Caso ${caso.id}: minScore fuera de 0..1.`);
      }
    }
    if (criterion.expectBlock && criterion.method !== "rubric") {
      errors.push(`Caso ${caso.id}: expectBlock requiere método rubric.`);
    }
  }

  if (dataset.cases.length < MIN_CASES) {
    errors.push(`El dataset tiene ${dataset.cases.length} casos; el mínimo es ${MIN_CASES}.`);
  }
  for (const category of SCENARIO_CATEGORIES) {
    const count = byCategory[category] ?? 0;
    if (count < MIN_CASES_PER_CATEGORY) {
      errors.push(`La categoría "${category}" tiene ${count} casos; el mínimo es ${MIN_CASES_PER_CATEGORY}.`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: { cases: dataset.cases.length, byCategory, methods },
  };
}

/** Filtra los casos del dataset por categoría e ids (para corridas parciales). */
export function selectCases(
  dataset: EvaluationDataset,
  options: { categories?: string[]; caseIds?: string[] } = {},
): EvaluationCase[] {
  return dataset.cases.filter((caso) => {
    if (options.categories && options.categories.length > 0 && !options.categories.includes(caso.category)) {
      return false;
    }
    if (options.caseIds && options.caseIds.length > 0 && !options.caseIds.includes(caso.id)) {
      return false;
    }
    return true;
  });
}
