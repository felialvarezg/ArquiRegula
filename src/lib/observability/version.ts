/** =========================================================================
 *  Versionado del agente — ArquiRegula Chile (RF-01 · RF-16 · RF-22)
 *
 *  Cada ejecución registra tres versiones que permiten comparar mediciones:
 *    - agentVersion  (AGENT_VERSION)      código del agente / correcciones
 *    - promptVersion (PROMPT_VERSION)     revisión de los prompts
 *    - model.version                       proveedor y modelo reportado
 * =========================================================================
 */

import { PROMPT_VERSION } from "@/lib/rag/prompts";

export const DEFAULT_AGENT_VERSION = "v1.0.0";

/** Etiqueta de versión del agente (p. ej. `v1-baseline`, `v2-fixed`). */
export function getAgentVersion(): string {
  return process.env.AGENT_VERSION?.trim() || DEFAULT_AGENT_VERSION;
}

export function getPromptVersion(): string {
  return PROMPT_VERSION;
}
