/** =========================================================================
 *  Logstore — escritura, lectura y rotación de logs JSONL — ArquiRegula Chile
 *  (RF-01 · RF-21 · parser de logs de RF-23)
 *
 *  Layout (LOG_DIR, por defecto `logs/`):
 *    runs-YYYY-MM-DD.jsonl     un `RunRecord` por línea
 *    spans-YYYY-MM-DD.jsonl    un `SpanRecord` por línea
 *
 *  Rotación: un archivo por día y tipo. Si el archivo del día supera
 *  LOG_MAX_FILE_BYTES se abre `runs-YYYY-MM-DD.1.jsonl`, `.2`, etc.
 *  Retención (RF-21): `pruneLogs` elimina los archivos anteriores a
 *  LOG_RETENTION_DAYS y purga registros vencidos dentro de los vigentes.
 *
 *  Toda línea pasa por `maskDeep` antes de escribirse: ningún dato personal
 *  llega al disco aunque el llamador haya olvidado enmascarar (RF-17).
 * =========================================================================
 */

import fs from "node:fs";
import path from "node:path";
import { maskDeep } from "./mask";
import type { RunRecord, SpanRecord } from "./types";

export type LogKind = "runs" | "spans";

const FILE_PATTERN = /^(runs|spans)-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.jsonl$/;
const DEFAULT_LOG_DIR = "logs";
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_RETENTION_DAYS = 30;

let overrideLogDir: string | null = null;

export function getLogDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ overrideLogDir ?? (process.env.LOG_DIR?.trim() || DEFAULT_LOG_DIR));
}

/** Fija el directorio de logs (tests). `null` vuelve a la configuración por entorno. */
export function setLogDir(dir: string | null): void {
  overrideLogDir = dir;
}

export function getLogMaxFileBytes(): number {
  const parsed = Number(process.env.LOG_MAX_FILE_BYTES);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_MAX_FILE_BYTES;
}

export function getRetentionDays(): number {
  const parsed = Number(process.env.LOG_RETENTION_DAYS);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_RETENTION_DAYS;
}

/** Sello de fecha local `YYYY-MM-DD` usado en los nombres de archivo. */
export function dateStamp(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function fileNameFor(kind: LogKind, stamp: string, seq = 0): string {
  return `${kind}-${stamp}${seq > 0 ? `.${seq}` : ""}.jsonl`;
}

/** Inicio del día local de `date`. */
export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function parseStamp(stamp: string): Date {
  const [year, month, day] = stamp.split("-").map(Number);
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

function compareFileNames(a: string, b: string): number {
  const ma = FILE_PATTERN.exec(a)!;
  const mb = FILE_PATTERN.exec(b)!;
  if (ma[2] !== mb[2]) return ma[2] < mb[2] ? -1 : 1;
  return Number(ma[3] ?? 0) - Number(mb[3] ?? 0);
}

/** Archivos de un tipo, ordenados por fecha y secuencia. */
export function listLogFiles(kind: LogKind): string[] {
  const dir = getLogDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((name) => ({ name, match: FILE_PATTERN.exec(name) }))
    .filter((item): item is { name: string; match: RegExpExecArray } => item.match !== null && item.match[1] === kind)
    .sort((a, b) => compareFileNames(a.name, b.name))
    .map((item) => path.join(/*turbopackIgnore: true*/ dir, item.name));
}

function resolveTargetFile(kind: LogKind, incomingBytes: number, now: Date): string {
  const stamp = dateStamp(now);
  const today = listLogFiles(kind).filter((file) => FILE_PATTERN.exec(path.basename(file))![2] === stamp);
  const last = today[today.length - 1];
  if (last) {
    const size = fs.statSync(last).size;
    if (size + incomingBytes <= getLogMaxFileBytes()) return last;
    const seq = Number(FILE_PATTERN.exec(path.basename(last))![3] ?? 0) + 1;
    return path.join(getLogDir(), fileNameFor(kind, stamp, seq));
  }
  return path.join(getLogDir(), fileNameFor(kind, stamp));
}

/** Escribe un registro al final del archivo vigente (enmascarado). */
export function appendRecord(kind: LogKind, record: RunRecord | SpanRecord): void {
  fs.mkdirSync(getLogDir(), { recursive: true });
  const line = Buffer.from(JSON.stringify(maskDeep(record)) + "\n", "utf8");
  fs.appendFileSync(resolveTargetFile(kind, line.length, new Date()), line);
}

export interface ParseStats {
  files: number;
  lines: number;
  parsed: number;
  /** Líneas que no son JSON válido (escritura interrumpida). */
  skippedCorrupt: number;
  /** Líneas JSON sin los campos mínimos (runId/spanId y marca de tiempo). */
  skippedInvalid: number;
}

export interface LogQuery {
  from?: Date;
  to?: Date;
}

type LineResult = { record: RunRecord | SpanRecord } | "corrupt" | "invalid";

/** Convierte una línea JSONL en un registro; nunca lanza. */
export function readLine(line: string, kind: LogKind): LineResult {
  const trimmed = line.trim();
  if (!trimmed) return "invalid";
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return "corrupt";
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return "invalid";
  const record = value as Record<string, unknown>;
  const idOk =
    typeof record.runId === "string" && (kind === "runs" || typeof record.spanId === "string");
  const timeOk = typeof (kind === "runs" ? record.timestamp : record.startedAt) === "string";
  return idOk && timeOk ? { record: value as RunRecord | SpanRecord } : "invalid";
}

function recordTime(record: RunRecord | SpanRecord, kind: LogKind): number {
  return Date.parse(kind === "runs" ? (record as RunRecord).timestamp : (record as SpanRecord).startedAt);
}

function readFileRecords(file: string, kind: LogKind): { records: Array<RunRecord | SpanRecord>; stats: ParseStats } {
  const stats: ParseStats = { files: 1, lines: 0, parsed: 0, skippedCorrupt: 0, skippedInvalid: 0 };
  const records: Array<RunRecord | SpanRecord> = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    stats.lines += 1;
    const result = readLine(line, kind);
    if (result === "corrupt") {
      stats.skippedCorrupt += 1;
      continue;
    }
    if (result === "invalid") {
      stats.skippedInvalid += 1;
      continue;
    }
    records.push(result.record);
    stats.parsed += 1;
  }
  return { records, stats };
}

/** Lee y parsea todos los registros de un tipo dentro del rango de tiempo. */
export function readRecords<T extends RunRecord | SpanRecord>(
  kind: LogKind,
  query: LogQuery = {},
): { records: T[]; stats: ParseStats } {
  const stats: ParseStats = { files: 0, lines: 0, parsed: 0, skippedCorrupt: 0, skippedInvalid: 0 };
  const records: T[] = [];
  const from = query.from ? query.from.getTime() : Number.NEGATIVE_INFINITY;
  const to = query.to ? query.to.getTime() : Number.POSITIVE_INFINITY;

  for (const file of listLogFiles(kind)) {
    const parsedFile = readFileRecords(file, kind);
    stats.files += parsedFile.stats.files;
    stats.lines += parsedFile.stats.lines;
    stats.parsed += parsedFile.stats.parsed;
    stats.skippedCorrupt += parsedFile.stats.skippedCorrupt;
    stats.skippedInvalid += parsedFile.stats.skippedInvalid;
    for (const record of parsedFile.records) {
      const time = recordTime(record, kind);
      if (Number.isNaN(time)) {
        stats.skippedInvalid += 1;
        stats.parsed -= 1;
        continue;
      }
      if (time < from || time > to) continue;
      records.push(record as T);
    }
  }
  return { records, stats };
}

export function readRuns(query: LogQuery = {}): { runs: RunRecord[]; stats: ParseStats } {
  const { records, stats } = readRecords<RunRecord>("runs", query);
  return { runs: records, stats };
}

export function readSpans(query: LogQuery = {}): { spans: SpanRecord[]; stats: ParseStats } {
  const { records, stats } = readRecords<SpanRecord>("spans", query);
  return { spans: records, stats };
}

/** Devuelve un registro de ejecución por su `runId`. */
export function getRun(runId: string): RunRecord | null {
  return readRuns().runs.find((run) => run.runId === runId) ?? null;
}

/** Devuelve los pasos de una ejecución en orden de inicio. */
export function getSpans(runId: string): SpanRecord[] {
  return readSpans()
    .spans.filter((span) => span.runId === runId)
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/** Versiones del agente presentes en los logs, de la más antigua a la más reciente. */
export function listVersions(runs?: RunRecord[]): string[] {
  const source = runs ?? readRuns().runs;
  const order = new Map<string, string>();
  for (const run of source) {
    if (!order.has(run.agentVersion)) order.set(run.agentVersion, run.timestamp);
  }
  return [...order.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([version]) => version);
}

export interface PruneResult {
  deletedFiles: number;
  deletedRecords: number;
  retentionDays: number;
}

/**
 * Aplica la política de retención (RF-21): elimina los archivos anteriores al
 * plazo y los registros vencidos dentro de los archivos vigentes.
 */
export function pruneLogs(options: { retentionDays?: number; now?: Date } = {}): PruneResult {
  const retentionDays = options.retentionDays ?? getRetentionDays();
  const now = options.now ?? new Date();
  const cutoff = startOfLocalDay(now);
  cutoff.setDate(cutoff.getDate() - retentionDays);

  const result: PruneResult = { deletedFiles: 0, deletedRecords: 0, retentionDays };
  for (const kind of ["runs", "spans"] as const) {
    for (const file of listLogFiles(kind)) {
      const fileDate = parseStamp(FILE_PATTERN.exec(path.basename(file))![2]);
      if (fileDate.getTime() < cutoff.getTime()) {
        result.deletedRecords += readFileRecords(file, kind).records.length;
        fs.rmSync(file);
        result.deletedFiles += 1;
        continue;
      }
      const { records } = readFileRecords(file, kind);
      const kept = records.filter((record) => recordTime(record, kind) >= cutoff.getTime());
      const removed = records.length - kept.length;
      if (removed === 0) continue;
      result.deletedRecords += removed;
      const temp = `${file}.tmp`;
      fs.writeFileSync(temp, kept.map((record) => JSON.stringify(record)).join("\n") + (kept.length ? "\n" : ""), "utf8");
      fs.renameSync(temp, file);
    }
  }
  return result;
}
