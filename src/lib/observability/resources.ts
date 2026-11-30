/** =========================================================================
 *  Muestreo de recursos del proceso — ArquiRegula Chile (RF-01 · RF-10)
 *
 *  Mide CPU (porcentaje de un núcleo) y memoria RSS durante una ejecución.
 *  Las medidas son del proceso completo: son exactas con ejecución secuencial
 *  (el runner de evaluación corre en serie por defecto).
 * =========================================================================
 */

import type { ResourceUsage } from "./types";

const nowMs = (): number => Number(process.hrtime.bigint()) / 1e6;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export const EMPTY_RESOURCE_USAGE: ResourceUsage = {
  cpuPercentAvg: 0,
  cpuPercentPeak: 0,
  memRssAvgBytes: 0,
  memRssPeakBytes: 0,
  samples: 0,
};

export class ResourceSampler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private prevCpu: NodeJS.CpuUsage = { user: 0, system: 0 };
  private prevAt = 0;
  private samples = 0;
  private cpuSum = 0;
  private cpuPeak = 0;
  private memSum = 0;
  private memPeak = 0;

  constructor(private readonly intervalMs = 100) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.prevCpu = process.cpuUsage();
    this.prevAt = nowMs();
    this.timer = setInterval(() => this.sample(), this.intervalMs);
    // No mantiene vivo el proceso por sí solo.
    this.timer.unref();
  }

  sample(): void {
    if (!this.running) return;
    const current = process.cpuUsage();
    const delta = process.cpuUsage(this.prevCpu);
    this.prevCpu = current;
    const now = nowMs();
    const elapsedMs = Math.max(now - this.prevAt, 1e-3);
    this.prevAt = now;
    // delta está en microsegundos; elapsedMs en milisegundos.
    const cpuPercent = (delta.user + delta.system) / 1000 / (elapsedMs * 1000) * 100;
    const rssBytes = process.memoryUsage().rss;
    this.samples += 1;
    this.cpuSum += cpuPercent;
    this.cpuPeak = Math.max(this.cpuPeak, cpuPercent);
    this.memSum += rssBytes;
    this.memPeak = Math.max(this.memPeak, rssBytes);
  }

  /** Detiene el muestreo (toma una última muestra del tramo parcial) y devuelve el resumen. */
  stop(): ResourceUsage {
    if (this.running) this.sample();
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    return this.summary();
  }

  summary(): ResourceUsage {
    const count = Math.max(this.samples, 1);
    return {
      cpuPercentAvg: round2(this.cpuSum / count),
      cpuPercentPeak: round2(this.cpuPeak),
      memRssAvgBytes: Math.round(this.memSum / count),
      memRssPeakBytes: this.memPeak,
      samples: this.samples,
    };
  }
}
