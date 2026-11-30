/**
 * Loader de módulos para ejecutar los scripts TypeScript con Node.js nativo
 * (`node --experimental-transform-types`), sin depender de `tsx`/esbuild.
 *
 * Resuelve:
 *   - el alias `@/…` → `<cwd>/src/…`
 *   - imports relativos sin extensión → `.ts`, `.tsx` o `/index.ts`
 *
 * Uso:
 *   node --experimental-transform-types --import ./scripts/register-loader.mjs scripts/evaluate.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = process.cwd();
const srcRoot = path.join(projectRoot, "src");

const CANDIDATE_SUFFIXES = [".ts", ".tsx", ".mts", ".js", ".mjs"];

function withSuffixes(basePath) {
  const candidates = [];
  for (const suffix of CANDIDATE_SUFFIXES) candidates.push(basePath + suffix);
  for (const suffix of CANDIDATE_SUFFIXES) candidates.push(path.join(basePath, `index${suffix}`));
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function resolveFileUrl(basePath) {
  const found = withSuffixes(basePath);
  return found ? pathToFileURL(found).href : null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const url = resolveFileUrl(path.join(srcRoot, specifier.slice(2)));
    if (url) return { url, shortCircuit: true };
  }

  if (specifier.startsWith(".") && context.parentURL) {
    const parentPath = path.dirname(fileURLToPath(context.parentURL));
    const url = resolveFileUrl(path.resolve(parentPath, specifier));
    if (url) return { url, shortCircuit: true };
  }

  return nextResolve(specifier, context);
}
