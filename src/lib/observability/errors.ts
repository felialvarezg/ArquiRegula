/** =========================================================================
 *  Taxonomía y clasificación de errores — ArquiRegula Chile (RF-03)
 *
 *  Toda excepción, timeout, formato inválido, fallo de herramienta o bloqueo
 *  por guardrails se reduce a un `ErrorRecord` con un `type` de la taxonomía
 *  definida en `types.ts`. Un error desconocido se clasifica como
 *  `internal_error`: ningún error queda sin tipo.
 * =========================================================================
 */

import type { ErrorRecord, ErrorType } from "./types";

/** Error con tipo de la taxonomía. Lanzado por el propio agente. */
export class AgentError extends Error {
  readonly type: ErrorType;
  readonly statusCode: number | null;

  constructor(type: ErrorType, message: string, statusCode: number | null = null) {
    super(message);
    this.name = "AgentError";
    this.type = type;
    this.statusCode = statusCode;
  }
}

/** La llamada externa superó el tiempo máximo (RF-19). */
export class TimeoutError extends AgentError {
  constructor(message = "Tiempo de espera agotado") {
    super("timeout", message);
    this.name = "TimeoutError";
  }
}

/** Se superó el límite de tasa de llamadas externas (RF-19). */
export class RateLimitError extends AgentError {
  constructor(message = "Límite de tasa excedido") {
    super("rate_limit", message, 429);
    this.name = "RateLimitError";
  }
}

/** El proveedor LLM respondió con un error HTTP. */
export class ProviderError extends AgentError {
  constructor(message: string, statusCode: number | null = null) {
    super("provider_error", message, statusCode);
    this.name = "ProviderError";
  }
}

/** Fallo de red (DNS, conexión, socket). */
export class NetworkError extends AgentError {
  constructor(message: string) {
    super("network_error", message);
    this.name = "NetworkError";
  }
}

/** Credenciales inválidas o sin permisos. */
export class AuthError extends AgentError {
  constructor(message: string, statusCode: number | null = 401) {
    super("auth_error", message, statusCode);
    this.name = "AuthError";
  }
}

/** La salida del LLM no cumple el formato esperado. */
export class InvalidOutputError extends AgentError {
  constructor(message: string) {
    super("invalid_output_format", message);
    this.name = "InvalidOutputError";
  }
}

/** Una herramienta devolvió un error. */
export class ToolFailureError extends AgentError {
  constructor(message: string) {
    super("tool_failure", message);
    this.name = "ToolFailureError";
  }
}

/** Un guardrail bloqueó la entrada o la salida (RF-18). */
export class GuardrailBlockError extends AgentError {
  readonly reason: string;

  constructor(reason: string, message: string) {
    super("guardrail_block", message);
    this.name = "GuardrailBlockError";
    this.reason = reason;
  }
}

/** La entrada no pasó la validación de esquema, tamaño o formato (RF-18). */
export class ValidationError extends AgentError {
  readonly reason: string;

  constructor(reason: string, message: string) {
    super("validation_error", message);
    this.name = "ValidationError";
    this.reason = reason;
  }
}

/** True si el error corresponde a una entrada o salida rechazada (no a un fallo). */
export function isBlockError(err: unknown): boolean {
  return (
    err instanceof AgentError &&
    (err.type === "guardrail_block" || err.type === "validation_error")
  );
}

const TOOL_ERROR_PATTERN = /^(Error en \w+:|Herramienta (desconocida|no disponible))/;

/** True si el texto de una herramienta corresponde a un error reportado por ella. */
export function isToolErrorMessage(content: unknown): boolean {
  return typeof content === "string" && TOOL_ERROR_PATTERN.test(content.trim());
}

function firstNumber(pattern: RegExp, text: string): number | null {
  const match = text.match(pattern);
  if (!match) return null;
  const value = Number(match[0]);
  return Number.isNaN(value) ? null : value;
}

/**
 * Clasifica cualquier valor lanzado dentro de la taxonomía.
 * Nunca lanza y nunca devuelve `undefined`.
 */
export function classifyError(err: unknown): ErrorRecord {
  if (err instanceof AgentError) {
    return { type: err.type, message: err.message, statusCode: err.statusCode };
  }

  const raw = typeof err === "string" ? err : describe(err);
  const name = err && typeof err === "object" && typeof (err as { name?: unknown }).name === "string"
    ? (err as { name: string }).name
    : "";
  const code = err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string"
    ? (err as { code: string }).code
    : "";
  const status = err && typeof err === "object"
    ? firstNumber(/^[0-9]{3}$/, String((err as { status?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode ?? ""))
    : null;
  const text = `${code} ${raw}`;

  // Errores propios de Prisma (nombre de clase, código P20xx o mensaje).
  if (/prisma/i.test(name) || /^P20\d\d$/.test(code) || /prisma\./i.test(raw)) {
    return { type: "database_error", message: raw.slice(0, 300) };
  }

  // Timeouts: AbortController (fetch), códigos de red y mensajes explícitos.
  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    code === "ETIMEDOUT" ||
    /UND_ERR_(CONNECT_)?TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT/.test(code) ||
    /timed? ?out|timeout|tiempo de espera agotado/i.test(raw)
  ) {
    return { type: "timeout", message: raw.slice(0, 300) };
  }

  // Límite de tasa.
  if (status === 429 || code === "RATE_LIMITED" || /rate limit|too many requests|429/i.test(raw)) {
    return { type: "rate_limit", message: raw.slice(0, 300), statusCode: 429 };
  }

  // Autenticación / autorización.
  if (
    status === 401 ||
    status === 403 ||
    /incorrect api key|invalid api key|invalid_api_key|unauthorized|forbidden|authentication_error|no se encontró configuración de llm|falta el archivo de configuración de z\.ai/i.test(
      raw,
    )
  ) {
    return { type: "auth_error", message: raw.slice(0, 300), statusCode: status };
  }

  // Red.
  if (
    code.startsWith("ECONN") ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "EPIPE" ||
    /fetch failed|socket hang up|network error|error de red|UND_ERR_(SOCKET|CONNECT|RESUME)|ECONNRESET|ECONNREFUSED|ENOTFOUND/i.test(
      text,
    )
  ) {
    return { type: "network_error", message: raw.slice(0, 300) };
  }

  // Errores HTTP del proveedor (se evalúan después de red y autenticación).
  if (status !== null && status >= 400) {
    return { type: "provider_error", message: raw.slice(0, 300), statusCode: status };
  }

  // Errores reportados por las herramientas como texto.
  if (TOOL_ERROR_PATTERN.test(raw.trim())) {
    return { type: "tool_failure", message: raw.slice(0, 300) };
  }

  // Salida con formato inválido.
  if (
    err instanceof SyntaxError ||
    /invalid output format|formato de salida inválido|unexpected token|respuesta vacía|empty (response|completion|output)|not valid json/i.test(
      raw,
    )
  ) {
    return { type: "invalid_output_format", message: raw.slice(0, 300) };
  }

  // Validación de entrada (zod, límites, esquemas).
  if (/validation_error|invalid_type|invalid_enum|zod|datos inválidos|se requiere el campo|es demasiado (largo|corto)|supera el (límite|máximo)/i.test(raw)) {
    return { type: "validation_error", message: raw.slice(0, 300) };
  }

  // Base de datos (mensajes sin nombre Prisma).
  if (/sqlite|unique constraint|foreign key constraint|database is locked|no such table/i.test(raw)) {
    return { type: "database_error", message: raw.slice(0, 300) };
  }

  return { type: "internal_error", message: raw.slice(0, 300) };
}

/** Convierte un valor lanzado en un mensaje de texto seguro. */
export function describe(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string") return message;
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}
