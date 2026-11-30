/** =========================================================================
 *  Enmascarado de datos personales — ArquiRegula Chile (RF-17)
 *
 *  Detecta y enmascara datos personales en cualquier texto antes de escribir
 *  en un log: RUT chileno (con o sin puntos), correo electrónico y teléfono
 *  chileno (móvil y fijo). `maskDeep` aplica lo mismo a todos los strings de
 *  un objeto y es la última barrera antes de serializar un registro.
 * =========================================================================
 */

export type PiiType = "rut" | "email" | "phone";

export const PII_TYPES: readonly PiiType[] = ["rut", "email", "phone"];

export const PII_PLACEHOLDERS: Record<PiiType, string> = {
  rut: "[RUT]",
  email: "[EMAIL]",
  phone: "[TELEFONO]",
};

export interface MaskResult {
  text: string;
  counts: Record<PiiType, number>;
}

// RUT con puntos: 11.111.111-1 / 1.111.111-K
const RUT_DOTTED = /\b\d{1,3}\.\d{3}\.\d{3}-[0-9kK]\b/g;
// RUT sin puntos: 11111111-1 (7 u 8 dígitos + dígito verificador).
const RUT_PLAIN = /(?<![\d.-])\d{7,8}-[0-9kK]\b/g;
// Correo electrónico.
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi;
// Móvil: 9 1234 5678, 912345678, +56 9 1234 5678, 56912345678.
// El lookbehind excluye segmentos hexadecimales de UUID (p. ej. "...-9526-...").
const PHONE_MOBILE = /(?<![0-9a-fA-F.\-])(?:\+?56[\s.\-]?)?9(?:[\s.\-]?\d{4}){2}\b/g;
// Fijo: 02 2345 6789, (2) 2345 6789, 32 234 5678, +56 32 234 5678.
// Requiere separadores o prefijo de país para no capturar números de norma.
const PHONE_LANDLINE = /(?<![0-9a-fA-F.\-])(?:\+?56[\s.\-]?)?\(?0?[2-9]\d?\)?(?:[\s.\-]\d{3,4}){2}\b/g;

/**
 * Claves cuyo valor es un identificador generado por el sistema, no un dato
 * personal. No se enmascaran para no romper la trazabilidad (`run_id`,
 * `span_id`, `session_id`); el resto de los strings sí pasa por `maskText`.
 */
const IDENTIFIER_KEYS = new Set([
  "id",
  "runId",
  "spanId",
  "parentSpanId",
  "sessionId",
  "caseId",
  "docId",
  "messageId",
  "traceId",
]);

function replaceAll(text: string, pattern: RegExp, placeholder: string): [string, number] {
  let count = 0;
  const out = text.replace(pattern, () => {
    count += 1;
    return placeholder;
  });
  return [out, count];
}

/**
 * Enmascara RUT, correos y teléfonos presentes en `text`.
 * Los RUT se reemplazan primero para que su cuerpo no se confunda con un teléfono.
 */
export function maskText(text: string): MaskResult {
  const counts: Record<PiiType, number> = { rut: 0, email: 0, phone: 0 };
  let out = text;

  let step = replaceAll(out, RUT_DOTTED, PII_PLACEHOLDERS.rut);
  out = step[0];
  counts.rut += step[1];
  step = replaceAll(out, RUT_PLAIN, PII_PLACEHOLDERS.rut);
  out = step[0];
  counts.rut += step[1];

  step = replaceAll(out, EMAIL, PII_PLACEHOLDERS.email);
  out = step[0];
  counts.email += step[1];

  step = replaceAll(out, PHONE_MOBILE, PII_PLACEHOLDERS.phone);
  out = step[0];
  counts.phone += step[1];
  step = replaceAll(out, PHONE_LANDLINE, PII_PLACEHOLDERS.phone);
  out = step[0];
  counts.phone += step[1];

  return { text: out, counts };
}

/** Devuelve los tipos de datos personales detectados en `text` (puede estar vacío). */
export function detectPii(text: string): { hasPii: boolean; types: PiiType[] } {
  const { counts } = maskText(text);
  const types = PII_TYPES.filter((type) => counts[type] > 0);
  return { hasPii: types.length > 0, types };
}

/** Recorre un valor y enmascara todos los strings. No muta el original. */
export function maskDeep<T>(value: T, depth = 0, seen: WeakSet<object> | null = null): T {
  if (typeof value === "string") return maskText(value).text as unknown as T;
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (depth >= 12) return "[Profundidad excedida]" as unknown as T;

  const visited = seen ?? new WeakSet<object>();
  if (visited.has(value as object)) return "[Circular]" as unknown as T;
  visited.add(value as object);

  if (Array.isArray(value)) {
    return value.map((item) => maskDeep(item, depth + 1, visited)) as unknown as T;
  }

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (IDENTIFIER_KEYS.has(key)) {
      out[key] = item;
      continue;
    }
    out[key] = maskDeep(item, depth + 1, visited);
  }
  return out as T;
}

/** Trunca un texto para minimizar lo que se guarda. Indica si hubo truncado. */
export function truncateForLog(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}
