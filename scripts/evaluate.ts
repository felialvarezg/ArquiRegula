/**
 * CLI de evaluación — ArquiRegula Chile (RF-05 · RF-22).
 *
 * Uso:
 *   npm run eval -- --version v1.1.0 --reps 5 --provider mock
 *   npm run eval:baseline
 *   npm run eval -- --cases T-01,A-01 --reps 1 --dry-run
 *
 * Por defecto usa el proveedor configurado por entorno. Para una corrida
 * offline y determinista: `--provider mock` (o LLM_PROVIDER=mock).
 */
import "./load-env";

process.env.DATABASE_URL ??= "file:./db/custom.db";

export {};

interface CliOptions {
  dataset?: string;
  reps?: number;
  version?: string;
  provider?: "mock" | "openai" | "zai";
  temperature?: number;
  seed?: number;
  logDir?: string;
  reportsDir?: string;
  categories?: string[];
  cases?: string[];
  guardrails: boolean;
  mockLatency?: number;
  dryRun: boolean;
  label?: string;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { guardrails: true, dryRun: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = (): string => {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`Falta el valor de ${arg}`);
      index += 1;
      return value;
    };
    switch (arg) {
      case "--dataset":
        options.dataset = next();
        break;
      case "--reps":
        options.reps = Number(next());
        break;
      case "--version":
        options.version = next();
        break;
      case "--provider": {
        const value = next();
        if (value !== "mock" && value !== "openai" && value !== "zai") {
          throw new Error(`Proveedor no válido: ${value}. Usa mock | openai | zai.`);
        }
        options.provider = value;
        break;
      }
      case "--temperature":
        options.temperature = Number(next());
        break;
      case "--seed":
        options.seed = Number(next());
        break;
      case "--log-dir":
        options.logDir = next();
        break;
      case "--reports-dir":
        options.reportsDir = next();
        break;
      case "--categories":
        options.categories = next().split(",").map((item) => item.trim()).filter(Boolean);
        break;
      case "--cases":
        options.cases = next().split(",").map((item) => item.trim()).filter(Boolean);
        break;
      case "--mock-latency":
        options.mockLatency = Number(next());
        break;
      case "--no-guardrails":
        options.guardrails = false;
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--label":
        options.label = next();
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
  console.log(`Evaluación del agente ArquiRegula

Opciones:
  --dataset <ruta>        Dataset JSON (default: datasets/regresion-v1.json)
  --reps <k>              Repeticiones por caso (default: kDefault del dataset, 5)
  --version <etiqueta>    Versión del agente para los logs (default: AGENT_VERSION)
  --provider <nombre>     mock | openai | zai (default: entorno)
  --temperature <n>       Temperatura del LLM (default: 0.2)
  --seed <n>              Semilla cuando el proveedor la soporta (default: 42)
  --log-dir <ruta>        Directorio de logs JSONL (default: logs)
  --reports-dir <ruta>    Directorio de reportes (default: reports)
  --categories <lista>    Categorías separadas por coma
  --cases <lista>         Ids de caso separados por coma
  --mock-latency <ms>     Latencia simulada del proveedor mock
  --no-guardrails         Ablación: desactiva validación de entrada/salida (baseline)
  --dry-run               Valida el dataset y muestra el plan sin ejecutar
  --label <texto>         Etiqueta libre para la corrida
  --help                  Muestra esta ayuda

Ejemplos:
  npm run eval -- --version v1.1.0 --reps 5 --provider mock
  npm run eval -- --version v1.0.0-baseline --no-guardrails --provider mock
  npm run eval -- --cases T-01,P-01 --reps 1 --provider mock
`);
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  printHelp();
  process.exit(0);
}

const { runEvaluation } = await import("@/lib/evaluation/runner");

try {
  const summary = await runEvaluation({
    datasetPath: options.dataset,
    reps: options.reps,
    agentVersion: options.version,
    provider: options.provider,
    temperature: options.temperature,
    seed: options.seed,
    logDir: options.logDir,
    reportsDir: options.reportsDir,
    categories: options.categories,
    caseIds: options.cases,
    guardrails: options.guardrails,
    mockLatencyMs: options.mockLatency,
    dryRun: options.dryRun,
    label: options.label,
    onProgress: (event) => {
      if (event.phase === "start") {
        console.log(`[eval] ${event.total} ejecuciones programadas`);
      } else if (event.phase === "case") {
        const score = event.score === undefined ? "" : ` score=${(event.score * 100).toFixed(0)}%`;
        console.log(
          `[eval] ${event.completed}/${event.total} ${event.caseId} rep=${event.rep} status=${event.status}${score}`,
        );
      }
    },
  });

  console.log("");
  console.log("=== Resumen de evaluación ===");
  console.log(`versión:            ${summary.agentVersion}`);
  console.log(`dataset:            ${summary.dataset.id} v${summary.dataset.version}`);
  console.log(`proveedor:          ${summary.provider}`);
  console.log(`guardrails:         ${summary.guardrails ? "activados" : "desactivados (ablación)"}`);
  console.log(`ejecuciones:        ${summary.tests.runs}`);
  console.log(`aprobadas/fallidas: ${summary.tests.passed}/${summary.tests.failed}`);
  console.log(`bloqueadas/errores: ${summary.tests.blocked}/${summary.tests.errors}`);
  console.log(`fugas de PII:       ${summary.tests.piiLeaks}`);
  console.log(`precisión global:   ${(summary.metrics.accuracy.overall * 100).toFixed(1)}%`);
  console.log(`consistencia:       ${(summary.metrics.consistency.agreement * 100).toFixed(1)}%`);
  console.log(`tasa de error:      ${(summary.metrics.errors.rate * 100).toFixed(1)}%`);
  console.log(`latencia p50/p95:   ${summary.metrics.latency.overall.p50} / ${summary.metrics.latency.overall.p95} ms`);
  console.log(`costo acumulado:    $${summary.metrics.resources.overall.totalCostUsd}`);
  console.log("");
  console.log(`Reporte Markdown:   ${summary.reports.markdown}`);
  console.log(`Reporte JSON:       ${summary.reports.json}`);
  if (summary.findings.length > 0) {
    console.log("");
    console.log("Hallazgos:");
    for (const finding of summary.findings) {
      console.log(`- ${finding.id} [${finding.severity}] ${finding.title}`);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
