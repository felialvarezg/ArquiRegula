/**
 * RF-03 — Clasificación de errores: ningún error queda sin tipo de la taxonomía.
 */
import {
  AgentError,
  AuthError,
  InvalidOutputError,
  RateLimitError,
  TimeoutError,
  ToolFailureError,
  ValidationError,
  classifyError,
  isToolErrorMessage,
} from "../src/lib/observability/errors";
import { ERROR_TYPES } from "../src/lib/observability/types";

function withProps<T extends Error>(err: T, props: Record<string, unknown>): T {
  return Object.assign(err, props);
}

describe("classifyError — tipos propios del agente", () => {
  it.each([
    [new TimeoutError(), "timeout"],
    [new RateLimitError(), "rate_limit"],
    [new AuthError("Incorrect API key", 401), "auth_error"],
    [new InvalidOutputError("Respuesta vacía"), "invalid_output_format"],
    [new ToolFailureError("Error en query_knowledge: boom"), "tool_failure"],
    [new ValidationError("empty", "El mensaje está vacío."), "validation_error"],
  ] as Array<[AgentError, string]>)("clasifica %s", (err, type) => {
    expect(classifyError(err).type).toBe(type);
  });
});

describe("classifyError — errores de terceros", () => {
  it("AbortError de fetch → timeout", () => {
    expect(classifyError(withProps(new Error("This operation was aborted"), { name: "AbortError" })).type).toBe("timeout");
  });

  it("códigos de timeout de red → timeout", () => {
    expect(classifyError(withProps(new Error("x"), { code: "ETIMEDOUT" })).type).toBe("timeout");
    expect(classifyError(withProps(new Error("x"), { code: "UND_ERR_CONNECT_TIMEOUT" })).type).toBe("timeout");
  });

  it("HTTP 429 → rate_limit", () => {
    expect(classifyError(new Error("OpenAI API error 429: Too Many Requests")).type).toBe("rate_limit");
    expect(classifyError(withProps(new Error("q"), { status: 429 })).type).toBe("rate_limit");
  });

  it("HTTP 401/403 → auth_error", () => {
    expect(classifyError(withProps(new Error("Unauthorized"), { status: 401 })).type).toBe("auth_error");
    expect(classifyError(new Error("Incorrect API key provided")).type).toBe("auth_error");
  });

  it("fallos de red → network_error", () => {
    expect(classifyError(new Error("fetch failed")).type).toBe("network_error");
    expect(classifyError(withProps(new Error("connect ECONNREFUSED 1.2.3.4"), { code: "ECONNREFUSED" })).type).toBe("network_error");
    expect(classifyError(withProps(new Error("getaddrinfo ENOTFOUND api"), { code: "ENOTFOUND" })).type).toBe("network_error");
  });

  it("HTTP 5xx → provider_error", () => {
    expect(classifyError(withProps(new Error("Internal Server Error"), { status: 500 })).type).toBe("provider_error");
  });

  it("errores reportados por herramientas → tool_failure", () => {
    expect(classifyError("Error en web_search: no support").type).toBe("tool_failure");
    expect(classifyError(new Error("Herramienta desconocida: foo")).type).toBe("tool_failure");
    expect(isToolErrorMessage("Error en query_knowledge: x")).toBe(true);
    expect(isToolErrorMessage("Herramienta no disponible: x")).toBe(true);
    expect(isToolErrorMessage("{ \"count\": 2 }")).toBe(false);
  });

  it("JSON inválido / SyntaxError → invalid_output_format", () => {
    expect(classifyError(new SyntaxError("Unexpected token } in JSON")).type).toBe("invalid_output_format");
  });

  it("errores de Prisma → database_error", () => {
    const prismaError = withProps(new Error("Unique constraint failed"), { name: "PrismaClientKnownRequestError", code: "P2002" });
    expect(classifyError(prismaError).type).toBe("database_error");
    expect(classifyError(new Error("Invalid `prisma.knowledgeDocument.findMany()` invocation")).type).toBe("database_error");
    expect(classifyError(new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed")).type).toBe("database_error");
  });

  it("error desconocido → internal_error", () => {
    expect(classifyError(new Error("algo raro")).type).toBe("internal_error");
  });
});

describe("classifyError — ningún valor queda sin tipo", () => {
  it.each([undefined, null, 42, "texto plano", {}, { message: 5 }, [], new Error("")])(
    "asigna siempre un tipo válido a %p",
    (value) => {
      const record = classifyError(value);
      expect(ERROR_TYPES).toContain(record.type);
      expect(typeof record.message).toBe("string");
    },
  );

  it("la lista de tipos no tiene duplicados y coincide con las etiquetas", async () => {
    const { ERROR_TYPE_LABELS } = await import("../src/lib/observability/types");
    expect(new Set(ERROR_TYPES).size).toBe(ERROR_TYPES.length);
    expect(Object.keys(ERROR_TYPE_LABELS).sort()).toEqual([...ERROR_TYPES].sort());
  });
});
