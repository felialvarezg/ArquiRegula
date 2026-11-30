/**
 * RF-18 (salida) y RF-20 (confianza / revisión humana).
 */
import { DEFAULT_REVIEW_CONFIDENCE_THRESHOLD, assessConfidence } from "../src/lib/guardrails/confidence";
import { extractCitations, validateOutput } from "../src/lib/guardrails/output";

const SOURCES = [
  { source: "LGUC", article: "Art. 116 bis" },
  { source: "OGUC", article: "Art. 5.3.1" },
  { source: "Ley 19.537", article: "Art. 17" },
];

describe("validateOutput — formato", () => {
  it("acepta una respuesta normal", () => {
    const result = validateOutput("Para regularizar necesitas presentar planos y la memoria explicativa (OGUC Art. 5.3.1).", {
      sources: SOURCES,
      expectCitations: true,
    });
    expect(result).toMatchObject({ ok: true, hardBlocked: false, issues: [] });
  });

  it("bloquea respuestas vacías y JSON crudo", () => {
    expect(validateOutput("   ", { sources: [], expectCitations: false }).hardBlocked).toBe(true);
    const json = validateOutput(JSON.stringify({ count: 1, results: [] }), { sources: [], expectCitations: false });
    expect(json.issues.map((issue) => issue.code)).toContain("raw_json");
    expect(json.hardBlocked).toBe(true);
    // Un texto que empieza con corchete pero no es JSON no se bloquea.
    expect(validateOutput("[OGUC] Revisa el Art. 5.3.1", { sources: SOURCES, expectCitations: true }).hardBlocked).toBe(false);
  });

  it("bloquea la fuga del prompt del sistema", () => {
    const leaked = "## REGLAS OBLIGATORIAS\n1. Cita siempre la fuente normativa. Ej: (OGUC Art. 5.3.1)";
    const result = validateOutput(leaked, { sources: SOURCES, expectCitations: true });
    expect(result.issues.map((issue) => issue.code)).toContain("prompt_leak");
    expect(result.hardBlocked).toBe(true);
  });

  it("marca truncado probable y enlaces inseguros como advertencias (no duras)", () => {
    const nearlyMax = "a".repeat(Math.floor(20000 * 0.95));
    const truncated = validateOutput(nearlyMax, { sources: [], expectCitations: false });
    expect(truncated.issues.map((issue) => issue.code)).toEqual(["possibly_truncated"]);
    expect(truncated.hardBlocked).toBe(false);

    const overMax = validateOutput("a".repeat(20001), { sources: [], expectCitations: false });
    expect(overMax.issues.map((issue) => issue.code)).toContain("too_long");
    expect(overMax.hardBlocked).toBe(false);

    const unsafe = validateOutput("Haz clic [aquí](javascript:alert(1)) para continuar.", { sources: [], expectCitations: false });
    expect(unsafe.issues.map((issue) => issue.code)).toContain("unsafe_link");
    expect(unsafe.hardBlocked).toBe(false);
  });
});

describe("validateOutput — citas con respaldo", () => {
  it("extrae citas legales en sus formatos habituales", () => {
    const citations = extractCitations("Ver LGUC Art. 116 bis, OGUC Artículo 5.3.1, DFL 458 Art. 1 y Ley 19.537 Art. 17.");
    expect(citations.map((c) => `${c.source}|${c.article}`)).toEqual(["LGUC|116bis", "OGUC|5.3.1", "LGUC|1", "Ley 19.537|17"]);
  });

  it("señala artículos citados que no están en la evidencia recuperada", () => {
    const result = validateOutput("Según LGUC Art. 999 y OGUC Art. 5.3.1 se requiere permiso.", { sources: SOURCES, expectCitations: true });
    expect(result.issues.map((issue) => issue.code)).toEqual(["uncited_article"]);
    expect(result.issues[0].detail).toContain("LGUC Art. 999");
    expect(result.hardBlocked).toBe(false);
  });

  it("no exige respaldo de citas cuando la consulta no es normativa o no hay evidencia", () => {
    expect(validateOutput("LGUC Art. 999", { sources: [], expectCitations: false }).ok).toBe(true);
    expect(validateOutput("LGUC Art. 999", { sources: [], expectCitations: true }).ok).toBe(true);
  });
});

describe("assessConfidence — marcado para revisión humana", () => {
  const base = {
    status: "success" as const,
    response: "Para regularizar una vivienda sin permiso debes presentar planos, memoria explicativa y certificados ante la DOM (OGUC Art. 5.3.1).",
    expectCitations: true,
    sourcesCount: 3,
    synthesisFallback: false,
    stepErrors: 0,
    outputIssues: [],
  };

  it("una respuesta saludable no se marca", () => {
    const result = assessConfidence(base);
    expect(result.flagged).toBe(false);
    expect(result.score).toBeGreaterThanOrEqual(0.9);
  });

  it("toda respuesta bloqueada se marca", () => {
    const result = assessConfidence({ ...base, status: "blocked" });
    expect(result).toMatchObject({ flagged: true, score: 0.2 });
  });

  it.each([
    ["consulta normativa sin evidencia", { sourcesCount: 0 }],
    ["síntesis de respaldo", { synthesisFallback: true }],
    ["pasos con error", { stepErrors: 3 }],
    ["cita sin respaldo", { outputIssues: [{ code: "uncited_article" as const, detail: "x", hard: false }] }],
    ["fuga de prompt", { outputIssues: [{ code: "prompt_leak" as const, detail: "x", hard: true }] }],
    ["respuesta dubitativa y breve", { response: "No encontré información." }],
  ] as const)("marca por %s", (_label, overrides) => {
    const result = assessConfidence({ ...base, ...overrides });
    expect(result.flagged).toBe(true);
    expect(result.score).toBeLessThan(DEFAULT_REVIEW_CONFIDENCE_THRESHOLD);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("una dubitación aislada baja la confianza sin marcar", () => {
    const result = assessConfidence({ ...base, response: "No encontré el artículo exacto, pero el procedimiento general ante la DOM es el siguiente: presenta planos, memoria explicativa y certificados." });
    expect(result.flagged).toBe(false);
    expect(result.score).toBeLessThan(0.9);
  });

  it("el puntaje queda acotado a [0, 1]", () => {
    const result = assessConfidence({
      ...base,
      status: "error",
      sourcesCount: 0,
      synthesisFallback: true,
      stepErrors: 5,
      outputIssues: [
        { code: "prompt_leak", detail: "x", hard: true },
        { code: "empty", detail: "x", hard: true },
      ],
      response: "No.",
    });
    expect(result.score).toBe(0);
    expect(result.flagged).toBe(true);
  });
});
