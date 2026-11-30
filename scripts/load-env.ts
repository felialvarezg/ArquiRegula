/**
 * Carga `.env` para los scripts ejecutados con Node.js nativo.
 *
 * Next.js carga `.env` automáticamente, pero los scripts de evaluación,
 * análisis y retención se ejecutan fuera del servidor. Este módulo aplica las
 * variables sin sobrescribir las que ya estén definidas en el proceso.
 */
import fs from "node:fs";
import path from "node:path";

const envFile = path.resolve(process.env.ENV_FILE?.trim() || ".env");

if (fs.existsSync(envFile)) {
  const content = fs.readFileSync(envFile, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] !== undefined) continue;
    let value = rawValue.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    // Comentarios en línea fuera de comillas (solo para valores sin comillas).
    if (!rawValue.trim().startsWith('"') && !rawValue.trim().startsWith("'")) {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    process.env[key] = value;
  }
}

export {};
