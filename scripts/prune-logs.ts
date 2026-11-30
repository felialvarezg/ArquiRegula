/**
 * CLI de retención de logs — ArquiRegula Chile (RF-21).
 *
 * Aplica la política documentada en `docs/privacidad-retencion.md`:
 * elimina archivos y registros anteriores a LOG_RETENTION_DAYS.
 *
 * Uso:
 *   npm run logs:prune
 *   npm run logs:prune -- --retention-days 7
 */
import "./load-env";
import { pruneLogs, getLogDir } from "@/lib/observability/logstore";

const args = process.argv.slice(2);
let retentionDays: number | undefined;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--retention-days") {
    retentionDays = Number(args[index + 1]);
    index += 1;
  }
}

const result = pruneLogs({ retentionDays });
console.log(`Directorio: ${getLogDir()}`);
console.log(`Retención:  ${result.retentionDays} días`);
console.log(`Archivos eliminados: ${result.deletedFiles}`);
console.log(`Registros eliminados: ${result.deletedRecords}`);
