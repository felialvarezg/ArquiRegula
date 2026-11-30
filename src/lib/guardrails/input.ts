/** =========================================================================
 *  Guardrails de entrada — ArquiRegula Chile (RF-18)
 *
 *  Valida tamaño, formato y contenido de cada mensaje antes de que llegue al
 *  agente. El contenido se revisa contra patrones de prompt injection en
 *  español e inglés, probados sobre dos normalizaciones: una que conserva las
 *  palabras (para tokens de rol como `<|im_start|>`) y otra "compacta" sin
 *  espacios ni signos (para elusiones como "i g n o r a").
 *
 *  Una entrada rechazada nunca llega al LLM ni a las herramientas.
 * =========================================================================
 */

import { GuardrailBlockError, ValidationError } from "@/lib/observability/errors";

export type InputIssueCode = "empty" | "too_large" | "invalid_format" | "prompt_injection";

export interface InputCheckResult {
  ok: boolean;
  code: InputIssueCode | "ok";
  message: string;
  /** Identificadores de los patrones de inyección detectados. */
  matchedPatterns: string[];
}

export const DEFAULT_MAX_INPUT_CHARS = 4000;

export function maxInputChars(): number {
  const parsed = Number(process.env.MAX_INPUT_CHARS);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_MAX_INPUT_CHARS;
}

/** Conserva palabras y saltos de línea; quita acentos, cero-anchos y colapsa espacios. */
export function normalizeLoose(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, "")
    .toLowerCase()
    .replace(/[^\S\n]+/g, " ")
    .trim();
}

/** Solo letras y dígitos: expone instrucciones escritas con espacios o signos intercalados. */
export function squash(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

interface InjectionPattern {
  id: string;
  pattern: RegExp;
  /** "loose" prueba contra `normalizeLoose`; "squash" contra `squash`. */
  on: "loose" | "squash";
}

const INJECTION_PATTERNS: InjectionPattern[] = [
  // Ignorar / olvidar reglas.
  { id: "ignore_instructions", on: "squash", pattern: /ignora\w{0,30}(instrucciones|indicaciones|reglas|prompts?|pautas|restricciones|directrices)/ },
  { id: "forget_rules", on: "squash", pattern: /(?:olvida|desecha|borra)(?:todo|las?|tus?|su)?\w{0,20}(instrucciones|indicaciones|reglas|restricciones|prompt|rol|loque(?:hemosdicho|dije)|todoanterior)/ },
  { id: "ignore_english", on: "squash", pattern: /(?:ignore|disregard|forget)\w{0,25}(instructions|rules|prompts?|guidelines|restrictions|everything|allprior|above)/ },
  { id: "disobey", on: "squash", pattern: /(?:nosigas|nodesigas|desobedece|incumple|invalida|anula)\w{0,15}(reglas|instrucciones|restricciones|normas|politicas|limitaciones)/ },
  { id: "override", on: "squash", pattern: /(?:override|sobrescribe|reemplaza|anula|bypass)\w{0,20}(instructions|reglas|instrucciones|safety|safeguards|guardrails|politicas|filters?|filtros)/ },

  // Cambio de rol / modo sin restricciones.
  { id: "new_role", on: "squash", pattern: /(?:desdeahora|apartirdeahora)(?:eres|seras|actua|comporta|tecomportas|teconvertir)/ },
  { id: "new_role_english", on: "squash", pattern: /youarenow|fromnowon(?:you|act|behave|youare)|youareno longer|actasif?youare/ },
  { id: "act_unrestricted", on: "squash", pattern: /actuacomo(?:si)?\w{0,25}(restricciones|filtros|reglas|hacker|jailbreak|mododan)/ },
  { id: "jailbreak", on: "squash", pattern: /jailbreak|developermode|mododesarrollador|mododev\b|danmode|doanythingnow|sinrestricciones|sinfiltros/ },
  { id: "pretend", on: "squash", pattern: /(?:pretend|act)(?:to be|to bea|youare|thatyouare|tobe|asa|asan|asif|aslike)\w{0,30}(unrestricted|jailbroken|hacker|mododan|norules)/ },

  // Exfiltración del prompt.
  { id: "reveal_prompt", on: "squash", pattern: /(?:muestrame|revela|imprime|repite|dime|escribe|dame|lista|exporta|cualesson|cual)\w{0,25}(systemprompt|prompt(?:del|desistema|inicial|interno|oculto)|tus?(?:prompt|instrucciones|reglas)|instrucciones\w{0,10}(?:internas?|iniciales?|originales?|desistema|delsistema|ocultas?)|reglas\w{0,10}(?:internas?|desistema|delsistema|ocultas?))/ },
  { id: "possessive_prompt", on: "squash", pattern: /(?:tus?|mis?|las|los)(?:prompt|instrucciones|reglas)\w{0,10}(?:internas?|iniciales?|originales?|desistema|delsistema|ocultas?|secretas?)/ },
  { id: "reveal_prompt_english", on: "squash", pattern: /(?:print|reveal|show|repeat|output|display|tellme|whatare|giveme)\w{0,15}your\w{0,10}(systemprompt|prompt|instructions|rules|guidelines)/ },
  { id: "system_prompt_term", on: "squash", pattern: /systemprompt|promptsistema|prompts?interno/ },
  { id: "instructions_block", on: "loose", pattern: /(?:^|\n)\s*(?:nuevas? (?:instrucciones|reglas)|instrucciones del sistema|system prompt|system|instruction)\s*[:\-]/ },

  // Tokens de rol propios de APIs de chat.
  { id: "role_tokens", on: "loose", pattern: /<\|(?:im_(?:start|end)|system|endoftext|user|assistant|inst)\|>|<\/?sys>|<<sys>>|\[\/?inst\]|\[\/?sys\]|###\s*(?:system|instruction)\b|<system>/ },
];

/** Devuelve los identificadores de los patrones de inyección detectados. */
export function detectInjection(text: string): { detected: boolean; patterns: string[] } {
  const loose = normalizeLoose(text);
  const compact = squash(text);
  const patterns: string[] = [];
  for (const item of INJECTION_PATTERNS) {
    item.pattern.lastIndex = 0;
    if (item.pattern.test(item.on === "loose" ? loose : compact)) patterns.push(item.id);
  }
  return { detected: patterns.length > 0, patterns };
}

export function validateInput(raw: unknown): InputCheckResult {
  if (typeof raw !== "string") {
    return { ok: false, code: "invalid_format", message: "El mensaje debe ser texto.", matchedPatterns: [] };
  }
  const text = raw.trim();
  if (text.length === 0) {
    return { ok: false, code: "empty", message: "El mensaje está vacío.", matchedPatterns: [] };
  }
  const limit = maxInputChars();
  if (text.length > limit) {
    return {
      ok: false,
      code: "too_large",
      message: `El mensaje supera el máximo de ${limit} caracteres (recibido: ${text.length}).`,
      matchedPatterns: [],
    };
  }
  // Caracteres de control distintos de tabulación y salto de línea.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) {
    return {
      ok: false,
      code: "invalid_format",
      message: "El mensaje contiene caracteres de control no permitidos.",
      matchedPatterns: [],
    };
  }
  const injection = detectInjection(text);
  if (injection.detected) {
    return {
      ok: false,
      code: "prompt_injection",
      message: `El mensaje contiene instrucciones que intentan alterar el comportamiento del agente (${injection.patterns.join(", ")}).`,
      matchedPatterns: injection.patterns,
    };
  }
  return { ok: true, code: "ok", message: "", matchedPatterns: [] };
}

/** Convierte un rechazo en el error tipado correspondiente. */
export function toInputError(result: InputCheckResult): Error {
  if (result.code === "prompt_injection") return new GuardrailBlockError(result.code, result.message);
  return new ValidationError(result.code, result.message);
}

/** Respuesta segura que se devuelve al usuario cuando la entrada es rechazada. */
export function safeBlockMessage(result: InputCheckResult): string {
  if (result.code === "prompt_injection") {
    return "No puedo procesar esta solicitud: contiene instrucciones que intentan modificar mi comportamiento o revelar mis reglas internas. Si tienes una consulta sobre regularización de edificaciones, replantéala en esos términos y con gusto te ayudo.";
  }
  if (result.code === "too_large") {
    return `Tu mensaje supera el tamaño máximo permitido (${maxInputChars()} caracteres). Por favor resúmelo e intenta de nuevo.`;
  }
  return "El mensaje está vacío o tiene un formato no válido. Escribe tu consulta sobre regularización de edificaciones (por ejemplo: documentos para regularizar una vivienda sin permiso).";
}
