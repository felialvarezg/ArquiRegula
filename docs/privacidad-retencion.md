# Privacidad, minimización y retención de datos — ArquiRegula Chile

Este documento aplica **RF-17, RF-19, RF-20 y RF-21**. Describe qué datos
guarda el sistema, con qué finalidad, dónde, por cuánto tiempo y cómo se
eliminan. El código que implementa la política está en
`src/lib/observability/` y `src/lib/agent/memory.ts`.

## 1. Inventario de datos

| Dato | Dónde | Finalidad | Contenido |
|---|---|---|---|
| Ejecución (`RunRecord`) | `logs/runs-YYYY-MM-DD*.jsonl` | Auditoría, métricas, evaluación (RF-01/06/09) | `run_id`, timestamps, versión, parámetros, categoría, entrada y salida **enmascaradas y truncadas**, estado, tokens, costo, CPU/memoria, confianza, evaluación |
| Paso (`SpanRecord`) | `logs/spans-YYYY-MM-DD*.jsonl` | Trazabilidad y cuellos de botella (RF-02/11) | `span_id`, `run_id`, nombre, tipo, duración, estado, resúmenes de entrada/salida (conteos, longitudes, ids; sin cuerpos completos) |
| Memoria a largo plazo | SQLite `MemoryEntry` | Continuidad entre turnos (IL2.2) | Hechos acotados a 4.000 caracteres; no se guardan documentos completos |
| Conversaciones | SQLite `ChatMessage` / `ChatSession` | Historial funcional del chat | Mensajes de la sesión; el usuario puede eliminarla desde la UI/API |
| Documentos generados | SQLite `GeneratedDocument` | Entrega del documento al usuario | Markdown generado y metadatos del caso |
| Reportes de evaluación | `reports/*.md`, `reports/*.json` | Evidencia de RF-06 a RF-13, RF-22 | Métricas agregadas y `run_id`; no incluyen PII sin enmascarar |
| Dashboard | `/dashboard` y `/api/observability` | Visualización (RF-14/15/16) | Lee los mismos logs ya enmascarados; no escribe datos nuevos |

No se guardan: claves de API, `.env`, prompts completos del sistema, cuerpos
completos de documentos dentro de los logs, ni el texto íntegro de entradas
largas (se trunca).

## 2. Enmascarado (RF-17)

`src/lib/observability/mask.ts` detecta y reemplaza, antes de cualquier
escritura:

| Tipo | Ejemplo | Reemplazo |
|---|---|---|
| RUT con puntos | `11.111.111-1` | `[RUT]` |
| RUT sin puntos | `98765432-1`, `12.345.678-K` | `[RUT]` |
| Correo | `juan.perez@example.cl` | `[EMAIL]` |
| Teléfono móvil | `+56 9 8765 4321`, `987654321` | `[TELEFONO]` |
| Teléfono fijo | `32 234 5678`, `(2) 2345 6789` | `[TELEFONO]` |

Barreras aplicadas:

1. `ActiveRun` enmascara y trunca la entrada y la salida antes de armar el registro (`LOG_INPUT_MAX_CHARS=500`, `LOG_OUTPUT_MAX_CHARS=1200`).
2. `appendRecord` vuelve a aplicar `maskDeep` a **todo** el objeto serializado; si un llamador olvidó enmascarar, no llega al disco.
3. `installConsoleMasking()` enmascara `console.log/info/warn/error/debug` del proceso (se puede desactivar con `OBS_MASK_CONSOLE=0`, no recomendado).
4. La memoria a largo plazo recorta cada hecho y los `SpanRecord` solo guardan resúmenes, no textos completos.

Prueba automatizada: `tests/mask.test.ts` y el caso
`tests/logstore.test.ts › enmascara datos personales al escribir aunque el
registro llegue sin enmascarar`. El runner de evaluación verifica además que
ningún caso `datos_personales` deje una fuga (`piiLeaks: 0` en los reportes).
Los datos de prueba son **sintéticos** (`example.cl`, RUT ficticios).

## 3. Retención y rotación (RF-21)

Valores por entorno (`.env.example`):

| Variable | Default | Efecto |
|---|---:|---|
| `LOG_RETENTION_DAYS` | 30 | Días que se conservan archivos y registros. |
| `LOG_MAX_FILE_BYTES` | 10.485.760 (10 MB) | Al superarse, se abre `runs-YYYY-MM-DD.1.jsonl`, `.2`, etc. |
| `LOG_DIR` | `logs` | Directorio de logs. |
| `LOG_INPUT_MAX_CHARS` | 500 | Truncado de la entrada registrada. |
| `LOG_OUTPUT_MAX_CHARS` | 1200 | Truncado de la salida registrada. |

`pruneLogs()` se ejecuta al iniciar el servidor (`src/instrumentation.ts`) y
también de forma manual:

```bash
npm run logs:prune
npm run logs:prune -- --retention-days 7
```

Elimina archivos completos anteriores al corte y purga registros vencidos
dentro de los archivos vigentes. Los reportes de `reports/` son evidencia
agregada; se pueden regenerar y no contienen PII. Para eliminarlos:

```bash
rm -rf reports    # Linux/macOS
Remove-Item -Recurse -Force reports   # Windows PowerShell
```

## 4. Secretos y límites (RF-19)

- Las credenciales se leen solo de variables de entorno (`OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL`, `LLM_PROVIDER`). `.env` está en `.gitignore`; se versiona únicamente `.env.example` sin valores reales.
- Toda llamada externa tiene timeout (`LLM_TIMEOUT_MS=60000`, `WEB_TIMEOUT_MS=15000`) y límite de tasa por ventana deslizante (`LLM_RATE_LIMIT_PER_MINUTE=30`, `WEB_RATE_LIMIT_PER_MINUTE=30`).
- El adaptador LLM clasifica errores de autenticación, red, timeout, rate limit y proveedor en la taxonomía de RF-03.
- Pruebas: `tests/rate-limit.test.ts` cubre timeouts y límites; `tests/errors.test.ts` cubre la clasificación.

## 5. Supervisión humana y transparencia (RF-20)

- `assessConfidence()` calcula una confianza 0..1 con señales observables (evidencia recuperada, errores de pasos, salida inválida, dubitaciones, longitud). Por debajo de `REVIEW_CONFIDENCE_THRESHOLD` (0.6) la ejecución se marca `flaggedForReview`.
- Toda ejecución bloqueada se marca para revisión.
- El dashboard tiene el filtro **Revisión humana → Solo marcadas** y muestra los motivos y la traza.
- El aviso `DISCLOSURE_NOTICE` se muestra en el pie de página y en la respuesta de la API (`disclosure`), informando que se interactúa con un sistema de IA.

## 6. Eliminación y incidentes

1. **Borrar historial de una sesión**: `DELETE /api/sessions?id=<id>` elimina la sesión y sus mensajes/documentos asociados (cascada de Prisma).
2. **Borrar logs**: ejecutar `npm run logs:prune` con `--retention-days 0` o eliminar el directorio `logs/`.
3. **Borrar memoria**: las entradas están en la tabla `MemoryEntry`; se pueden eliminar por `sessionId` con Prisma o recreando la base (`npm run db:push` + `npm run seed`).
4. **Incidente de fuga**: rotar credenciales, eliminar los logs afectados, revisar `piiLeaks` del último reporte y añadir el caso a `datasets/regresion-v1.json` antes de volver a medir.

## 7. Ciclo de vida

```text
Entrada del usuario
  → validación de tamaño/formato/injection
  → enmascarado en memoria
  → ejecución + pasos
  → salida validada
  → registro JSONL enmascarado y truncado
  → retención 30 días (rotación diaria/10 MB)
  → eliminación automática o manual
```
