/**
 * Instrumentación del servidor Next.js (RF-01, RF-17, RF-21).
 *
 * Se ejecuta una sola vez al arrancar el servidor: instala el enmascarado de
 * la consola y aplica la política de retención de logs.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { initObservability } = await import("@/lib/observability/telemetry");
  initObservability();
}
