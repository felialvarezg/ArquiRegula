/**
 * CLI de análisis de logs — ArquiRegula Chile (RF-09 · RF-11 · RF-12 · RF-13).
 *
 * Recalea exactamente las mismas métricas que el dashboard y escribe la
 * bitácora de hallazgos en Markdown + JSON.
 *
 * Uso:
 *   npm run analyze -- --version v1.1.0
 *   npm run analyze -- --from 2026-11-01 --to 2026-12-01 --category tipico
 */
import "./load-env";
import fs from "node:fs";
import path from "node:path";
import { computeMetrics } from "@/lib/metrics/aggregate";
import { buildFindings } from "@/lib/analysis/findings";
import { renderAnalysisMarkdown } from "@/lib/analysis/report";
import { getLogDir, readRuns, readSpans, setLogDir } from "@/lib/observability/logstore";
import type { MetricsFilter } from "@/lib/metrics/types";
import type { ScenarioCategory } from "@/lib/observability/types";

interface CliOptions {
  version?: string;
  from?: Date;
  to?: Date;
  category?: ScenarioCategory;
  review?: "flagged" | "not_flagged";
  logDir?: string;
  outDir: string;
  title?: string;
  help: boolean;
}

function parseDate(value: string, endOfDay: boolean): Date {
  const date = new Date(value.length === 10 ? `${value}T${endOfDay ? "23:59:59" : "00:00:00"}` : value);
  if (Number.isNaN(date.getTime())) throw new Error(`Fecha no válida: ${value}`);
  return date;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { outDir: "reports", help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = (): string => {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`Falta el valor de ${arg}`);
      index += 1;
      return value;
    };
    switch (arg) {
      case "--version":
        options.version = next();
        break;
      case "--from":
        options.from = parseDate(next(), false);
        break;
      case "--to":
        options.to = parseDate(next(), true);
        break;
      case "--category":
        options.category = next() as ScenarioCategory;
        break;
      case "--review":
        options.review = next() === "flagged" ? "flagged" : "not_flagged";
        break;
      case "--log-dir":
        options.logDir = next();
        break;
      case "--out":
      case "--reports-dir":
        options.outDir = next();
        break;
      case "--title":
        options.title = next();
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`Argumento desconocido: ${arg}`);
    }
  }
  return options;
}

function printHelp(): void {
  console.log(`Análisis de logs y bitácora de hallazgos

Opciones:
  --version <etiqueta>   Filtra por versión del agente (default: todas)
  --from <fecha>         Desde YYYY-MM-DD o ISO
  --to <fecha>           Hasta YYYY-MM-DD o ISO
  --category <nombre>    Filtra por escenario
  --review flagged       Solo ejecuciones marcadas para revisión humana
  --log-dir <ruta>       Directorio de logs (default: logs)
  --out <ruta>           Directorio de reportes (default: reports)
  --title <texto>        Título del reporte
  --help                 Muestra esta ayuda
`);
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  printHelp();
  process.exit(0);
}

if (options.logDir) setLogDir(options.logDir);

const filter: MetricsFilter = {
  version: options.version ?? "all",
  from: options.from,
  to: options.to,
  category: options.category ?? "all",
  review: options.review ?? "all",
};

const { runs } = readRuns({ from: options.from, to: options.to });
const { spans } = readSpans({ from: options.from, to: options.to });
const metrics = computeMetrics(runs, spans, filter);
const findings = buildFindings(metrics);

const now = new Date();
const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
const versionLabel = options.version ?? "all";
fs.mkdirSync(options.outDir, { recursive: true });
const jsonPath = path.join(options.outDir, `analysis-${versionLabel}-${stamp}.json`);
const markdownPath = path.join(options.outDir, `analysis-${versionLabel}-${stamp}.md`);

const markdown = renderAnalysisMarkdown(metrics, findings, {
  title: options.title ?? `Análisis de logs — ${versionLabel}`,
  agentVersion: versionLabel,
  datasetVersion: null,
  datasetId: null,
  generatedAt: now.toISOString(),
  logDir: getLogDir(),
  notes: [
    `Filtros: categoría=${filter.category ?? "all"}, revisión=${filter.review ?? "all"}, desde=${
      options.from?.toISOString() ?? "—"
    }, hasta=${options.to?.toISOString() ?? "—"}.`,
  ],
});

fs.writeFileSync(jsonPath, JSON.stringify({ metrics, findings }, null, 2), "utf8");
fs.writeFileSync(markdownPath, markdown, "utf8");

console.log("=== Análisis de logs ===");
console.log(`ejecuciones:      ${metrics.totals.runs}`);
console.log(`precisión:        ${(metrics.accuracy.overall * 100).toFixed(1)}%`);
console.log(`consistencia:     ${(metrics.consistency.agreement * 100).toFixed(1)}%`);
console.log(`tasa de error:    ${(metrics.errors.rate * 100).toFixed(1)}%`);
console.log(`latencia p50/p95: ${metrics.latency.overall.p50} / ${metrics.latency.overall.p95} ms`);
console.log(`paso crítico:     ${metrics.bottlenecks.critical?.name ?? "—"}`);
console.log("");
for (const finding of findings) console.log(`- ${finding.id} [${finding.severity}] ${finding.title}`);
console.log("");
console.log(`Reporte Markdown: ${markdownPath}`);
console.log(`Reporte JSON:     ${jsonPath}`);
