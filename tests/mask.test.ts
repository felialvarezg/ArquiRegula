/**
 * RF-17 — Enmascarado de datos personales (RUT chileno, correo, teléfono)
 * antes de escribir en cualquier log. Datos 100 % sintéticos.
 */
import { detectPii, maskDeep, maskText, truncateForLog } from "../src/lib/observability/mask";

describe("maskText — RUT chileno", () => {
  it("enmascara RUT con puntos", () => {
    expect(maskText("RUT 11.111.111-1").text).toBe("RUT [RUT]");
    expect(maskText("RUT 1.111.111-K").text).toBe("RUT [RUT]");
  });

  it("enmascara RUT sin puntos", () => {
    expect(maskText("RUT 7654321-K y 12345678-5").text).toBe("RUT [RUT] y [RUT]");
  });

  it("cuenta los RUT detectados", () => {
    expect(maskText("11.111.111-1 / 22.222.222-2").counts.rut).toBe(2);
  });
});

describe("maskText — correo", () => {
  it("enmascara correos electrónicos", () => {
    expect(maskText("Escribir a juan.perez@example.com").text).toBe("Escribir a [EMAIL]");
    expect(maskText("ana_torres+caso@dominio.cl").text).toBe("[EMAIL]");
    expect(maskText("maria.silva@correo.cl").counts.email).toBe(1);
  });
});

describe("maskText — teléfono chileno", () => {
  it.each([
    "+56 9 8765 4321",
    "9 8765 4321",
    "98765 4321",
    "9-8765-4321",
    "9.8765.4321",
    "987654321",
    "+56987654321",
    "02 2345 6789",
    "(2) 2345 6789",
    "32 234 5678",
    "+56 32 234 5678",
  ])("enmascara %s", (phone) => {
    expect(maskText(`cel ${phone}, fin`).text).toBe("cel [TELEFONO], fin");
  });

  it("no confunde un RUT sin puntos con un teléfono", () => {
    expect(maskText("RUT 12345678-5").text).toBe("RUT [RUT]");
  });
});

describe("maskText — falsos positivos", () => {
  it("no altera números de ley, artículos, fechas, roles ni superficies", () => {
    const text = "Rol de avalúo 1234-56, Ley 19.537, OGUC Art. 5.3.1, LGUC Art. 116 bis, 45 m², DS 47/1992, DFL 458/1975, fecha 2024-01-15, Ley 21.442";
    expect(maskText(text).text).toBe(text);
    expect(detectPii(text).hasPii).toBe(false);
  });
});

describe("maskDeep / truncateForLog", () => {
  it("enmascara recursivamente strings dentro de objetos y arreglos", () => {
    const value = {
      input: { text: "Juan Pérez RUT 11.111.111-1" },
      list: ["correo a_b@cd.ef", 42, true, null],
      nested: { deep: { deeper: ["+56 9 1234 5678"] } },
    };
    const masked = maskDeep(value) as typeof value;
    expect(masked.input.text).toBe("Juan Pérez RUT [RUT]");
    expect(masked.list[0]).toBe("correo [EMAIL]");
    expect(masked.list[1]).toBe(42);
    expect(masked.nested.deep.deeper[0]).toBe("[TELEFONO]");
    expect(value.input.text).toBe("Juan Pérez RUT 11.111.111-1");
  });

  it("tolera referencias circulares", () => {
    const value: Record<string, unknown> = { name: "x" };
    value.self = value;
    expect(() => JSON.stringify(maskDeep(value))).not.toThrow();
  });

  it("conserva los identificadores del sistema (run_id, span_id, session_id)", () => {
    const value = {
      runId: "5cf1f8f7-0e03-4298-9156-952615077e4a",
      spanId: "470a5f60-0414-4362-80bd-8f449308eb97",
      sessionId: "39cebe90-9607-4883-85b7-7333655bd3d2",
      input: { text: "RUT 11.111.111-1" },
    };
    const masked = maskDeep(value);
    expect(masked.runId).toBe(value.runId);
    expect(masked.spanId).toBe(value.spanId);
    expect(masked.sessionId).toBe(value.sessionId);
    expect(masked.input.text).toBe("RUT [RUT]");
    expect(maskText(value.runId).text).toBe(value.runId);
  });

  it("trunca textos largos e informa", () => {
    expect(truncateForLog("abcdef", 3)).toEqual({ text: "abc", truncated: true });
    expect(truncateForLog("abc", 3)).toEqual({ text: "abc", truncated: false });
  });
});
