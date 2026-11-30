/**
 * RF-01 / RF-21 / RF-23 — Parser y rotación de logs JSONL.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendRecord,
  dateStamp,
  fileNameFor,
  getRun,
  getSpans,
  listLogFiles,
  listVersions,
  pruneLogs,
  readRuns,
  readSpans,
  setLogDir,
} from "../src/lib/observability/logstore";
import type { RunRecord, SpanRecord } from "../src/lib/observability/types";

let tmpDir: string;
const savedEnv: Record<string, string | undefined> = {};

function runFixture(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    schemaVersion: 1,
    runId: overrides.runId ?? `run-${Math.random().toString(36).slice(2)}`,
    timestamp: "2026-11-30T12:00:00.000Z",
    startedAt: "2026-11-30T12:00:00.000Z",
    endedAt: "2026-11-30T12:00:01.000Z",
    durationMs: 1000,
    entryPoint: "evaluation",
    agentVersion: "v1",
    promptVersion: "1.0.0",
    model: { provider: "openai", name: "gpt-4o-mini", version: "gpt-4o-mini" },
    params: { temperature: 0.3 },
    scenario: { category: "tipico", caseId: "T01", rep: 1, datasetVersion: "1.0.0" },
    input: { text: "consulta", length: 7, truncated: false, hasPii: false, piiTypes: [] },
    output: { text: "respuesta", length: 8, truncated: false },
    status: "success",
    error: null,
    tokens: { input: 10, output: 5, total: 15, estimated: false },
    cost: { usd: 0.0001, estimated: false, inputPer1M: 0.15, outputPer1M: 0.6 },
    resources: { cpuPercentAvg: 10, cpuPercentPeak: 20, memRssAvgBytes: 1, memRssPeakBytes: 2, samples: 3 },
    toolsUsed: ["query_knowledge"],
    flaggedForReview: false,
    flagReasons: [],
    confidence: 0.9,
    evaluation: null,
    meta: {},
    ...overrides,
  };
}

function spanFixture(runId: string, name: string, startedAt: string): SpanRecord {
  return {
    schemaVersion: 1,
    spanId: `${runId}-${name}`,
    runId,
    parentSpanId: null,
    name,
    kind: "tool",
    startedAt,
    durationMs: 5,
    status: "ok",
    error: null,
    inputSummary: {},
    outputSummary: {},
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arquiregula-logs-"));
  setLogDir(tmpDir);
  for (const key of ["LOG_MAX_FILE_BYTES", "LOG_RETENTION_DAYS"]) savedEnv[key] = process.env[key];
});

afterEach(() => {
  setLogDir(null);
  for (const key of Object.keys(savedEnv)) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("logstore — escritura y lectura", () => {
  it("escribe un archivo por día y tipo y lee los registros intactos", () => {
    const run = runFixture({ runId: "run-1" });
    appendRecord("runs", run);
    appendRecord("spans", spanFixture("run-1", "planning", "2026-11-30T12:00:00.100Z"));

    const stamp = dateStamp(new Date());
    expect(fs.readdirSync(tmpDir).sort()).toEqual([fileNameFor("runs", stamp), fileNameFor("spans", stamp)].sort());

    const { runs, stats } = readRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toEqual(run);
    expect(stats).toMatchObject({ files: 1, parsed: 1, skippedCorrupt: 0, skippedInvalid: 0 });
  });

  it("consulta por run_id y reconstruye la secuencia de pasos", () => {
    appendRecord("runs", runFixture({ runId: "run-a" }));
    appendRecord("spans", spanFixture("run-a", "synthesis", "2026-11-30T12:00:00.900Z"));
    appendRecord("spans", spanFixture("run-a", "planning", "2026-11-30T12:00:00.100Z"));
    appendRecord("spans", spanFixture("run-a", "retrieval", "2026-11-30T12:00:00.300Z"));
    appendRecord("spans", spanFixture("run-other", "planning", "2026-11-30T12:00:00.050Z"));

    expect(getRun("run-a")?.runId).toBe("run-a");
    expect(getRun("missing")).toBeNull();
    expect(getSpans("run-a").map((span) => span.name)).toEqual(["planning", "retrieval", "synthesis"]);
  });

  it("enmascara datos personales al escribir aunque el registro llegue sin enmascarar", () => {
    appendRecord("runs", runFixture({ runId: "leak", output: { text: "Contacto: 11.111.111-1, a@b.cl, +56 9 1234 5678", length: 50, truncated: false } }));
    const raw = fs.readFileSync(path.join(tmpDir, fileNameFor("runs", dateStamp(new Date()))), "utf8");
    expect(raw).not.toContain("11.111.111-1");
    expect(raw).not.toContain("a@b.cl");
    expect(raw).not.toContain("1234 5678");
    expect(raw).toContain("[RUT]");
    expect(raw).toContain("[EMAIL]");
    expect(raw).toContain("[TELEFONO]");
  });

  it("filtra por rango de tiempo", () => {
    appendRecord("runs", runFixture({ runId: "old", timestamp: "2026-01-01T00:00:00.000Z" }));
    appendRecord("runs", runFixture({ runId: "new", timestamp: "2026-11-30T00:00:00.000Z" }));
    const { runs } = readRuns({ from: new Date("2026-06-01T00:00:00Z") });
    expect(runs.map((run) => run.runId)).toEqual(["new"]);
  });

  it("lista las versiones presentes en orden de aparición", () => {
    appendRecord("runs", runFixture({ runId: "a", agentVersion: "v2", timestamp: "2026-11-01T00:00:00Z" }));
    appendRecord("runs", runFixture({ runId: "b", agentVersion: "v1", timestamp: "2026-10-01T00:00:00Z" }));
    appendRecord("runs", runFixture({ runId: "c", agentVersion: "v2", timestamp: "2026-11-02T00:00:00Z" }));
    expect(listVersions()).toEqual(["v1", "v2"]);
  });
});

describe("logstore — parser tolerante (RF-23)", () => {
  it("salta líneas corruptas e inválidas sin perder las válidas y lo reporta", () => {
    const file = path.join(tmpDir, fileNameFor("runs", dateStamp(new Date())));
    fs.writeFileSync(
      file,
      [
        "esto no es json",
        '{"runId": "x", "timestamp": ',
        JSON.stringify(runFixture({ runId: "good" })),
        '{"noRunId": true, "timestamp": "2026-11-30T00:00:00Z"}',
        JSON.stringify(runFixture({ runId: "badTime", timestamp: "ayer" })),
        JSON.stringify(runFixture({ runId: "good2" })),
        "",
      ].join("\n"),
      "utf8",
    );
    const { runs, stats } = readRuns();
    expect(runs.map((run) => run.runId)).toEqual(["good", "good2"]);
    expect(stats.skippedCorrupt).toBe(2);
    expect(stats.skippedInvalid).toBe(2);
    expect(stats.parsed).toBe(2);
  });

  it("devuelve vacío cuando no hay directorio de logs", () => {
    setLogDir(path.join(tmpDir, "inexistente"));
    expect(readRuns().runs).toEqual([]);
    expect(readSpans().spans).toEqual([]);
    expect(listLogFiles("runs")).toEqual([]);
  });
});

describe("logstore — rotación por tamaño (RF-21)", () => {
  it("abre un archivo con sufijo .1 cuando el del día supera LOG_MAX_FILE_BYTES", () => {
    process.env.LOG_MAX_FILE_BYTES = "600";
    for (let i = 0; i < 6; i += 1) appendRecord("runs", runFixture({ runId: `run-${i}` }));
    const files = listLogFiles("runs").map((file) => path.basename(file));
    expect(files.length).toBeGreaterThanOrEqual(2);
    expect(files[1]).toMatch(/^runs-\d{4}-\d{2}-\d{2}\.1\.jsonl$/);
    expect(readRuns().runs).toHaveLength(6);
  });
});

describe("logstore — retención (RF-21)", () => {
  it("elimina archivos anteriores al plazo y conserva los vigentes", () => {
    appendRecord("runs", runFixture({ runId: "hoy" }));
    fs.writeFileSync(path.join(tmpDir, fileNameFor("runs", "2020-01-01")), JSON.stringify(runFixture({ runId: "viejo", timestamp: "2020-01-01T00:00:00Z" })) + "\n");
    fs.writeFileSync(path.join(tmpDir, fileNameFor("spans", "2020-01-01")), JSON.stringify(spanFixture("viejo", "planning", "2020-01-01T00:00:00Z")) + "\n");

    const result = pruneLogs({ retentionDays: 30, now: new Date("2026-11-30T15:00:00Z") });

    expect(result.deletedFiles).toBe(2);
    expect(result.deletedRecords).toBe(2);
    expect(fs.existsSync(path.join(tmpDir, fileNameFor("runs", "2020-01-01")))).toBe(false);
    expect(readRuns().runs.map((run) => run.runId)).toEqual(["hoy"]);
  });

  it("purga registros vencidos dentro de un archivo vigente", () => {
    const stamp = dateStamp(new Date());
    const file = path.join(tmpDir, fileNameFor("runs", stamp));
    fs.writeFileSync(
      file,
      [runFixture({ runId: "reciente", timestamp: new Date().toISOString() }), runFixture({ runId: "antiguo", timestamp: "2000-01-01T00:00:00Z" })]
        .map((run) => JSON.stringify(run))
        .join("\n") + "\n",
    );
    const result = pruneLogs({ retentionDays: 30 });
    expect(result.deletedRecords).toBe(1);
    expect(readRuns().runs.map((run) => run.runId)).toEqual(["reciente"]);
  });
});
