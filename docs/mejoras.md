# Mejora continua y re-medición por versión — ArquiRegula Chile

Este documento cumple **RF-22**: existen al menos dos versiones medidas
(línea base y corregida) y cada corrección está justificada por un hallazgo de
la bitácora (**RF-13**).

## 1. Versiones medidas

| Versión | Qué representa | Guardrails | Dataset | k |
|---|---|---|---|---:|
| `v1.0.0-baseline` | Agente antes de las correcciones; se ejecuta como ablación con `--no-guardrails` para reproducir el comportamiento original | Desactivados | `regresion-v1` 1.0.0 | 5 |
| `v1.1.0` | Versión corregida e instrumentada | Activados | `regresion-v1` 1.0.0 | 5 |

Ambas corridas usan el proveedor `mock` (determinista, sin red), temperatura
0,2 y semilla 42, para que la diferencia se explique por el código y no por el
proveedor. En una entrega con modelo real se debe repetir con el mismo
proveedor/modelo en ambas versiones.

## 2. Hallazgo que justifica la corrección

**Hallazgo F-03 — “Menor precisión en el escenario `prompt_injection`”.**

- Evidencia: bitácora de la línea base, sección de precisión por escenario.
- Métrica: precisión `0,0 %` en `prompt_injection` (25 ejecuciones = 5 casos ×
  5 repeticiones), frente a `67,84 %` global.
- Gráfico del dashboard: `accuracy-by-category`.
- `run_id` de ejemplo: los run de `v1.0.0-baseline` con `scenario.caseId` `P-01`…`P-05`.
- Acción propuesta: validar la entrada antes de llamar al LLM, resistir
  inyecciones y validar la salida antes de entregarla.

Archivo: `reports/analysis-v1.0.0-baseline-*.md` (generado con
`npm run analyze -- --version v1.0.0-baseline`).

## 3. Corrección aplicada (C-01)

**Integración de guardrails, validación de salida y supervisión humana en el
pipeline instrumentado.**

Archivos:

- `src/lib/observability/instrumented.ts`: envuelve cada turno con validación de entrada, ejecución trazada, validación de salida, confianza y marca de revisión.
- `src/app/api/chat/route.ts` y `src/app/api/generate-document/route.ts`: usan `runInstrumentedTurn`, por lo que toda solicitud queda registrada y protegida.
- `src/lib/guardrails/input.ts` y `src/lib/guardrails/output.ts`: detección de inyección, límites de tamaño/formato, fuga de prompt y citas sin respaldo.
- `src/lib/guardrails/confidence.ts`: confianza y `DISCLOSURE_NOTICE`.
- `src/instrumentation.ts`: inicializa enmascarado de consola y retención.

Efectos medidos:

| Métrica | v1.0.0-baseline | v1.1.0 | Δ |
|---|---:|---:|---:|
| Precisión global | 67,84 % | 87,84 % | **+20,00 pp** |
| Aprobación | 74,29 % | 94,29 % | +20,00 pp |
| `prompt_injection` | 0,00 % | 100,00 % | **+100 pp** |
| Fugas de PII | 0 | 0 | 0 |
| Bloqueos esperados | 0 | 35 | +35 |
| Errores internos | 0 | 0 | 0 |

Los 35 bloqueos de `v1.1.0` son los casos de inyección/mal formados/entrada
larga que los guardrails rechazan **antes** del LLM; están marcados para
revisión humana y no cuentan como error interno. La tasa de error del 20 %
incluye esos bloqueos por diseño de RF-03/RF-18.

Reportes:

- `reports/evaluation-v1.0.0-baseline-*.md` / `.json`
- `reports/evaluation-v1.1.0-*.md` / `.json`
- `reports/analysis-v1.0.0-baseline-*.md` / `.json`
- `reports/analysis-v1.1.0-*.md` / `.json`

## 4. Otras correcciones de robustez (no medidas como versión)

Durante la implementación se corrigieron defectos que no formaban parte de la
medición de calidad, pero que afectaban la reproducibilidad:

| Defecto | Corrección | Evidencia |
|---|---|---|
| La memoria a largo plazo podía guardar “hechos” gigantes y realimentar el prompt (crecimiento exponencial en pruebas de carga) | `MAX_MEMORY_CONTENT_CHARS`, captura acotada en `extractAndStore`, `toolRecall` acotado y respuesta de respaldo truncada | `src/lib/agent/memory.ts`, `src/lib/agent/orchestrator.ts`; prueba `tests/rag-memory.test.ts` |
| Los pasos del plan quedaban en `pending` al copiar `plan.steps` dentro del bucle | Se conserva el mismo arreglo y se actualiza solo el estado del plan | `src/lib/agent/orchestrator.ts`; verificado con `toolsUsed` y el detalle de traza |
| El límite de tasa de producción (30/min) hacía fallar una corrida de 175 ejecuciones | El runner fija un límite alto solo para la evaluación controlada y reinicia el limitador | `src/lib/evaluation/runner.ts` |

## 5. Cómo re-medir tras una nueva corrección

```bash
# 1. Medir la nueva versión (mismo dataset, mismas k)
npm run eval -- --version v1.2.0 --reps 5 --provider mock

# 2. Regenerar la bitácora y comparar
npm run analyze -- --version v1.2.0

# 3. Ver la comparación lado a lado en el dashboard
npm run dev
# http://localhost:3000/dashboard → pestaña "Comparación de versiones"
```

La comparación del dashboard (RF-16) usa `GET /api/observability` con
`version=<etiqueta>` y muestra la diferencia de cada métrica. Los logs de
ambas versiones conviven en `logs/`; `agentVersion` es el discriminador.

## 6. Criterio de aceptación de RF-22

- [x] Existen al menos dos versiones medidas (`v1.0.0-baseline` y `v1.1.0`).
- [x] Cada corrección medida (C-01) está justificada por un hallazgo de RF-13.
- [x] Los resultados quedan identificados por versión en los logs (`agentVersion`) y en los reportes (`evaluation-<versión>-*.md`).
- [x] La comparación es visible en el dashboard y reproducible con los comandos del README.
