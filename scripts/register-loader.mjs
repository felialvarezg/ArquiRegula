/**
 * Registra `ts-loader.mjs` para los scripts ejecutados con Node.js nativo.
 * Se importa con `--import ./scripts/register-loader.mjs`.
 */
import { register } from "node:module";
import { pathToFileURL } from "node:url";

register(new URL("./ts-loader.mjs", import.meta.url), pathToFileURL("./"));
