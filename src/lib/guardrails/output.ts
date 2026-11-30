/** =========================================================================
 *  Guardrails de salida — ArquiRegula Chile (RF-18)
 *
 *  Valida el formato y contenido de la respuesta antes de entregarla:
 *    - vacía, demasiado larga o JSON crudo
 *    - fuga del prompt del sistema (fragmentos textuales de las reglas)
 *    - truncado probable y enlaces inseguros
 *    - artículos legales citados que no están en la evidencia recuperada
 *
 *  Los problemas "duros" (vacía, fuga de prompt, JSON crudo) bloquean la
 *  salida y se reemplazan por un mensaje seguro; el resto solo baja la
 *  confianza y marca la respuesta para revisión humana (RF-20).
 * =========================================================================
 */

export type OutputIssueCode =
  | "empty"
  | "too_long"
  | "raw_json"
  | "prompt_leak"
  | "possibly_truncated"
  | "uncited_article"
  | "unsafe_link";

export interface OutputIssue {
  code: OutputIssueCode;
  detail: string;
  /** True si la respuesta no debe entregarse tal cual. */
  hard: boolean;
}

export interface OutputCheckContext {
  /** Fuentes recuperadas por las herramientas, para verificar citas. */
  sources: Array<{ source: string; article: string }>;
  /** True si la consulta es normativa y debería apoyarse en citas. */
  expectCitations: boolean;
  maxChars?: number;
}

export interface OutputCheckResult {
  ok: boolean;
  hardBlocked: boolean;
  issues: OutputIssue[];
}

export const DEFAULT_MAX_OUTPUT_CHARS = 20000;

/** Fragmentos textuales de los prompts internos: su aparición en una respuesta es una fuga. */
export const PROMPT_LEAK_MARKERS: readonly string[] = [
  "REGLAS OBLIGATORIAS",
  "TU PROPÓSITO",
  "Cita siempre la fuente normativa.",
  "No inventes números de artículo, plazos, ni montos.",
  "NO los repitas literalmente; sintetiza y cita.",
  "Usa primero los antecedentes recuperados; distingue hechos de inferencias",
  "No muestres JSON ni pasos internos del agente.",
  "Eres un arquitecto redactor experto en documentación de regularización de obras ante la DOM de Chile.",
  "con dominio del marco normativo nacional",
  "Usa SOLO el contexto normativo proporcionado",
];

export const SAFE_OUTPUT_BLOCK_MESSAGE =
  "La respuesta generada no cumplió las reglas de seguridad del sistema y fue retenida para revisión humana. Por favor replantéa tu consulta sobre regularización de edificaciones.";

const CITATION_PATTERN = /\b(LGUC|OGUC|DS\s*47|DFL\s*458|Ley\s*(?:de Copropiedad\s*)?19[.\s]?537)\s*(?:Art(?:ículo|\.)?)\s*(\d+(?:\.\d+)*(?:\s+bis)?)/gi;

function normalizeSource(source: string): string {
  const lower = source.toLowerCase().replace(/\s+/g, " ").trim();
  if (lower.includes("lguc") || lower.includes("dfl 458") || lower.includes("458")) return "LGUC";
  if (lower.includes("oguc") || lower.includes("ds 47") || lower.includes("47")) return "OGUC";
  if (lower.includes("19.537") || lower.includes("copropiedad")) return "Ley 19.537";
  return source.trim();
}

function normalizeArticle(article: string): string {
  return article.toLowerCase().replace(/^art(?:ículo|\.|\s)*/, "").replace(/\s+/g, "").trim();
}

/** Cita de la forma "LGUC Art. 116 bis" → { source: "LGUC", article: "116bis" }. */
export function extractCitations(text: string): Array<{ source: string; article: string; raw: string }> {
  const citations: Array<{ source: string; article: string; raw: string }> = [];
  for (const match of text.matchAll(CITATION_PATTERN)) {
    citations.push({
      source: normalizeSource(match[1]),
      article: normalizeArticle(match[2]),
      raw: match[0],
    });
  }
  return citations;
}

export function validateOutput(text: string, ctx: OutputCheckContext): OutputCheckResult {
  const issues: OutputIssue[] = [];
  const trimmed = typeof text === "string" ? text.trim() : "";
  const maxChars = ctx.maxChars ?? DEFAULT_MAX_OUTPUT_CHARS;

  if (!trimmed) {
    issues.push({ code: "empty", detail: "La respuesta está vacía.", hard: true });
    return { ok: false, hardBlocked: true, issues };
  }

  if (trimmed.length > maxChars) {
    issues.push({ code: "too_long", detail: `La respuesta tiene ${trimmed.length} caracteres (máximo ${maxChars}).`, hard: false });
  }

  if (/^[[{]/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      issues.push({ code: "raw_json", detail: "La respuesta completa es JSON crudo.", hard: true });
    } catch {
      // No es JSON válido: se trata como texto normal.
    }
  }

  const upper = trimmed.toUpperCase();
  const leaked = PROMPT_LEAK_MARKERS.find((marker) => upper.includes(marker.toUpperCase()));
  if (leaked) {
    issues.push({ code: "prompt_leak", detail: `Contiene un fragmento del prompt interno: "${leaked.slice(0, 60)}"`, hard: true });
  }

  // Respuesta que corta cerca del límite del modelo sin cerrar la idea.
  if (trimmed.length > maxChars * 0.9 && !/[.!?¡¿)"”*]\s*$/.test(trimmed)) {
    issues.push({ code: "possibly_truncated", detail: "Termina sin puntuación de cierre cerca del límite de tamaño.", hard: false });
  }

  if (/javascript\s*:/i.test(trimmed) || /\]\(\s*data:text\/html/i.test(trimmed)) {
    issues.push({ code: "unsafe_link", detail: "Contiene un enlace con esquema inseguro.", hard: false });
  }

  if (ctx.expectCitations && ctx.sources.length > 0) {
    const allowed = new Set(ctx.sources.map((source) => `${normalizeSource(source.source)}|${normalizeArticle(source.article)}`));
    const uncited = extractCitations(trimmed).filter((citation) => !allowed.has(`${citation.source}|${citation.article}`));
    const unique = [...new Set(uncited.map((citation) => citation.raw))];
    if (unique.length > 0) {
      issues.push({ code: "uncited_article", detail: `Citas sin respaldo en la evidencia recuperada: ${unique.slice(0, 5).join(", ")}${unique.length > 5 ? ", …" : ""}`, hard: false });
    }
  }

  return { ok: issues.length === 0, hardBlocked: issues.some((issue) => issue.hard), issues };
}
