"use client";

/**
 * Dashboard de observabilidad — ArquiRegula Chile
 * (RF-14 · RF-15 · RF-16 · RF-20)
 *
 * Consume `/api/observability` y `/api/observability/runs/:runId`. Todos los
 * filtros (fecha, escenario, versión, revisión) actualizan KPIs, gráficos,
 * tabla de ejecuciones y comparación de versiones.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Clock,
  Cpu,
  Filter,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Target,
  Timer,
  Users,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  DashboardResponse,
  RunDetailResponse,
} from "@/lib/metrics/dashboard";
import type { Finding } from "@/lib/analysis/findings";
import {
  SCENARIO_CATEGORIES,
  SCENARIO_CATEGORY_LABELS,
  type ScenarioCategory,
} from "@/lib/observability/types";

const CHART_COLORS = ["#0f766e", "#f59e0b", "#ef4444", "#3b82f6", "#8b5cf6", "#14b8a6", "#e11d48"];

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
const ms = (value: number): string => `${Math.round(value * 100) / 100} ms`;
const usd = (value: number): string => `$${value.toFixed(6)}`;
const bytes = (value: number): string => {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} kB`;
  return `${value} B`;
};
const dateTime = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("es-CL", { dateStyle: "short", timeStyle: "medium" });
};
const timeOnly = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" });
};

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; className: string }> = {
    success: { label: "éxito", className: "bg-emerald-600 text-white" },
    ok: { label: "ok", className: "bg-emerald-600 text-white" },
    error: { label: "error", className: "bg-red-600 text-white" },
    blocked: { label: "bloqueada", className: "bg-amber-500 text-white" },
  };
  const item = map[status] ?? { label: status, className: "bg-muted text-muted-foreground" };
  return <Badge className={item.className}>{item.label}</Badge>;
}

function SeverityBadge({ severity }: { severity: Finding["severity"] }) {
  const map: Record<string, string> = {
    alta: "bg-red-600 text-white",
    media: "bg-amber-500 text-white",
    baja: "bg-slate-500 text-white",
  };
  return <Badge className={map[severity] ?? ""}>{severity}</Badge>;
}

function KpiCard({
  title,
  value,
  subtitle,
  requirement,
  icon,
}: {
  title: string;
  value: string;
  subtitle: string;
  requirement: string;
  icon: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-2">
        <div>
          <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
          <div className="mt-2 text-2xl font-semibold tracking-tight">{value}</div>
        </div>
        <div className="rounded-md bg-secondary p-2 text-secondary-foreground">{icon}</div>
      </CardHeader>
      <CardContent className="pt-0 text-xs text-muted-foreground">
        <p>{subtitle}</p>
        <Badge variant="outline" className="mt-2 text-[10px]">
          {requirement}
        </Badge>
      </CardContent>
    </Card>
  );
}

function SectionCard({
  title,
  description,
  children,
  action,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="text-base">{title}</CardTitle>
          {description ? <CardDescription>{description}</CardDescription> : null}
        </div>
        {action}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function EmptyState({ onRefresh }: { onRefresh: () => void }) {
  return (
    <Card className="border-dashed">
      <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
        <BarChart3 className="h-10 w-10 text-muted-foreground" />
        <div>
          <p className="font-medium">Todavía no hay ejecuciones con estos filtros.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Ejecuta <code className="rounded bg-muted px-1 py-0.5">npm run eval -- --provider mock --reps 5</code> y
            vuelve a cargar el dashboard.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onRefresh}>
          <RefreshCw className="mr-2 h-4 w-4" /> Recargar
        </Button>
      </CardContent>
    </Card>
  );
}

interface Filters {
  from: string;
  to: string;
  category: ScenarioCategory | "all";
  version: string;
  review: "all" | "flagged" | "not_flagged";
}

const EMPTY_FILTERS: Filters = { from: "", to: "", category: "all", version: "all", review: "all" };

function buildQuery(filters: Filters, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.category !== "all") params.set("category", filters.category);
  if (filters.version !== "all") params.set("version", filters.version);
  if (filters.review !== "all") params.set("review", filters.review);
  for (const [key, value] of Object.entries(extra)) params.set(key, value);
  return params.toString();
}

export function DashboardClient() {
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const [search, setSearch] = useState("");

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detail, setDetail] = useState<RunDetailResponse | null>(null);

  const [compareA, setCompareA] = useState("");
  const [compareB, setCompareB] = useState("");
  const [compareData, setCompareData] = useState<{ a: DashboardResponse; b: DashboardResponse } | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- evita desajustes de hidratación de Recharts
  useEffect(() => setMounted(true), []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/observability?${buildQuery(filters)}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`La API respondió ${response.status}`);
      const payload = (await response.json()) as DashboardResponse;
      setData(payload);
      setCompareA((current) => (current && payload.versions.includes(current) ? current : payload.versions[0] ?? ""));
      setCompareB((current) =>
        current && payload.versions.includes(current) ? current : payload.versions[payload.versions.length - 1] ?? "",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error desconocido");
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial y recarga al cambiar filtros
    void load();
  }, [load]);

  const openRun = useCallback(async (runId: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    setDetail(null);
    try {
      const response = await fetch(`/api/observability/runs/${encodeURIComponent(runId)}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`No se encontró la ejecución ${runId}`);
      setDetail((await response.json()) as RunDetailResponse);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Error desconocido");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!compareA || !compareB) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- limpia la comparación al deseleccionar
      setCompareData(null);
      return;
    }
    let active = true;
    setCompareLoading(true);
    Promise.all([
      fetch(`/api/observability?${buildQuery(filters, { version: compareA, includeRuns: "false" })}`, { cache: "no-store" }).then((r) => {
        if (!r.ok) throw new Error(`No se pudo cargar ${compareA}`);
        return r.json() as Promise<DashboardResponse>;
      }),
      fetch(`/api/observability?${buildQuery(filters, { version: compareB, includeRuns: "false" })}`, { cache: "no-store" }).then((r) => {
        if (!r.ok) throw new Error(`No se pudo cargar ${compareB}`);
        return r.json() as Promise<DashboardResponse>;
      }),
    ])
      .then(([a, b]) => {
        if (active) setCompareData({ a, b });
      })
      .catch(() => {
        if (active) setCompareData(null);
      })
      .finally(() => {
        if (active) setCompareLoading(false);
      });
    return () => {
      active = false;
    };
  }, [compareA, compareB, filters]);

  const metrics = data?.metrics;
  const filteredRuns = useMemo(() => {
    const runs = data?.runs ?? [];
    const term = search.trim().toLowerCase();
    if (!term) return runs;
    return runs.filter(
      (run) =>
        run.runId.toLowerCase().includes(term) ||
        (run.caseId ?? "").toLowerCase().includes(term) ||
        run.status.toLowerCase().includes(term) ||
        run.category.toLowerCase().includes(term),
    );
  }, [data, search]);

  const histogram = useMemo(() => {
    const values = (data?.runs ?? []).map((run) => run.durationMs).filter((value) => Number.isFinite(value));
    if (values.length === 0) return [];
    const max = Math.max(...values);
    const binCount = 8;
    const step = Math.max(1, Math.ceil(max / binCount));
    const bins = Array.from({ length: binCount }, (_, index) => ({
      label: `${index * step}–${(index + 1) * step}`,
      count: 0,
    }));
    for (const value of values) {
      const index = Math.min(binCount - 1, Math.floor(value / step));
      bins[index].count += 1;
    }
    return bins;
  }, [data]);

  const scenarioRows = useMemo(() => {
    if (!metrics) return [];
    const categories = new Set<string>([
      ...Object.keys(metrics.accuracy.byCategory),
      ...Object.keys(metrics.latency.byCategory),
      ...Object.keys(metrics.resources.byCategory),
      ...Object.keys(metrics.errors.byCategory),
    ]);
    return [...categories]
      .sort()
      .map((category) => ({
        category,
        label: SCENARIO_CATEGORY_LABELS[category as ScenarioCategory] ?? category,
        runs: metrics.errors.byCategory[category]?.runs ?? 0,
        score: metrics.accuracy.byCategory[category]?.score ?? 0,
        passRate: metrics.accuracy.byCategory[category]?.passRate ?? 0,
        errorRate: metrics.errors.byCategory[category]?.rate ?? 0,
        p95: metrics.latency.byCategory[category]?.p95 ?? 0,
        tokens: metrics.resources.byCategory[category]?.avgTotalTokens ?? 0,
        cpu: metrics.resources.byCategory[category]?.cpuPercentAvg ?? 0,
      }));
  }, [metrics]);

  const errorTypeData = useMemo(
    () =>
      metrics
        ? Object.entries(metrics.errors.byType)
            .filter(([, count]) => count > 0)
            .map(([type, count]) => ({ type, count }))
        : [],
    [metrics],
  );

  const reviewRuns = useMemo(() => (data?.runs ?? []).filter((run) => run.flaggedForReview), [data]);

  const totalRuns = data?.totalRuns ?? 0;

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="flex items-center gap-2">
            <BarChart3 className="h-6 w-6 text-primary" />
            <h2 className="text-2xl font-semibold tracking-tight">Observabilidad y evaluación</h2>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            KPIs, latencias, errores y trazabilidad de cada ejecución del agente. Los valores se recalculan desde los
            logs JSONL con las mismas funciones que usan los reportes.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline">RF-14 · RF-15 · RF-16</Badge>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            Actualizar
          </Button>
        </div>
      </div>

      <Card className="mb-6">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm font-medium">
            <Filter className="h-4 w-4" /> Filtros
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="space-y-1.5">
              <Label htmlFor="from">Desde</Label>
              <Input
                id="from"
                type="date"
                value={filters.from}
                onChange={(event) => setFilters((current) => ({ ...current, from: event.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="to">Hasta</Label>
              <Input
                id="to"
                type="date"
                value={filters.to}
                onChange={(event) => setFilters((current) => ({ ...current, to: event.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Escenario</Label>
              <Select
                value={filters.category}
                onValueChange={(value) => setFilters((current) => ({ ...current, category: value as Filters["category"] }))}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Todos" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos los escenarios</SelectItem>
                  {SCENARIO_CATEGORIES.map((category) => (
                    <SelectItem key={category} value={category}>
                      {SCENARIO_CATEGORY_LABELS[category]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Versión</Label>
              <Select
                value={filters.version}
                onValueChange={(value) => setFilters((current) => ({ ...current, version: value }))}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Todas" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas las versiones</SelectItem>
                  {(data?.versions ?? []).map((version) => (
                    <SelectItem key={version} value={version}>
                      {version}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Revisión humana</Label>
              <Select
                value={filters.review}
                onValueChange={(value) => setFilters((current) => ({ ...current, review: value as Filters["review"] }))}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Todas" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas</SelectItem>
                  <SelectItem value="flagged">Solo marcadas</SelectItem>
                  <SelectItem value="not_flagged">Sin marcar</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{totalRuns} ejecuciones con los filtros actuales</span>
            <span>·</span>
            <span>{data?.versions.length ?? 0} versión(es) en los logs</span>
            {data && (data.parseStats.runs.skippedCorrupt > 0 || data.parseStats.runs.skippedInvalid > 0) ? (
              <>
                <span>·</span>
                <span className="text-amber-600">
                  {data.parseStats.runs.skippedCorrupt + data.parseStats.runs.skippedInvalid} línea(s) de log omitidas por
                  formato
                </span>
              </>
            ) : null}
            <Button variant="ghost" size="sm" className="ml-auto h-7" onClick={() => setFilters(EMPTY_FILTERS)}>
              Limpiar filtros
            </Button>
          </div>
        </CardContent>
      </Card>

      {error ? (
        <Card className="mb-6 border-destructive/50">
          <CardContent className="flex items-center gap-2 py-4 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4" /> {error}
          </CardContent>
        </Card>
      ) : null}

      {loading && !data ? (
        <div className="flex items-center justify-center py-20 text-muted-foreground">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Cargando métricas…
        </div>
      ) : totalRuns === 0 ? (
        <EmptyState onRefresh={() => void load()} />
      ) : metrics ? (
        <Tabs defaultValue="resumen" className="gap-4">
          <TabsList className="w-full justify-start sm:w-fit">
            <TabsTrigger value="resumen">Resumen</TabsTrigger>
            <TabsTrigger value="ejecuciones">Ejecuciones</TabsTrigger>
            <TabsTrigger value="comparacion">Comparación de versiones</TabsTrigger>
            <TabsTrigger value="hallazgos">Hallazgos</TabsTrigger>
          </TabsList>

          <TabsContent value="resumen" className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <KpiCard
                title="Precisión"
                value={pct(metrics.accuracy.overall)}
                subtitle={`${pct(metrics.accuracy.passRate)} de aprobación · ${metrics.accuracy.evaluatedRuns} evaluaciones`}
                requirement="RF-06"
                icon={<Target className="h-4 w-4" />}
              />
              <KpiCard
                title="Consistencia"
                value={pct(metrics.consistency.agreement)}
                subtitle={`${metrics.consistency.cases} casos con repeticiones · acuerdo entre k corridas`}
                requirement="RF-07"
                icon={<RefreshCw className="h-4 w-4" />}
              />
              <KpiCard
                title="Tasa de error"
                value={pct(metrics.errors.rate)}
                subtitle={`${metrics.errors.failed} fallidas · ${metrics.errors.blocked} bloqueadas`}
                requirement="RF-08"
                icon={<ShieldAlert className="h-4 w-4" />}
              />
              <KpiCard
                title="Latencia p95"
                value={ms(metrics.latency.overall.p95)}
                subtitle={`p50 ${ms(metrics.latency.overall.p50)} · p99 ${ms(metrics.latency.overall.p99)} · máx ${ms(
                  metrics.latency.overall.max,
                )}`}
                requirement="RF-09"
                icon={<Timer className="h-4 w-4" />}
              />
              <KpiCard
                title="Recursos"
                value={`${metrics.resources.overall.avgTotalTokens} tok`}
                subtitle={`${usd(metrics.resources.overall.totalCostUsd)} · CPU ${metrics.resources.overall.cpuPercentAvg}% (pico ${metrics.resources.overall.cpuPercentPeak}%) · ${bytes(
                  metrics.resources.overall.memRssPeakBytes,
                )}`}
                requirement="RF-10"
                icon={<Cpu className="h-4 w-4" />}
              />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <SectionCard title="Serie temporal de latencia" description="p50, p95 y máximo por minuto de ejecución (RF-09, RF-14).">
                {mounted && metrics.latency.series.length > 0 ? (
                  <div className="h-72 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={metrics.latency.series.map((point) => ({ ...point, label: point.bucket.slice(11) }))}>
                        <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                        <YAxis tick={{ fontSize: 11 }} unit=" ms" />
                        <RechartsTooltip formatter={(value: number) => ms(Number(value))} />
                        <Legend />
                        <Line type="monotone" dataKey="p50" name="p50" stroke={CHART_COLORS[0]} strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="p95" name="p95" stroke={CHART_COLORS[1]} strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="max" name="máx" stroke={CHART_COLORS[2]} strokeWidth={1.5} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="py-10 text-center text-sm text-muted-foreground">Sin datos de latencia.</p>
                )}
              </SectionCard>

              <SectionCard title="Distribución de latencia" description="Histograma de la duración total de las ejecuciones filtradas (RF-14).">
                {mounted && histogram.length > 0 ? (
                  <div className="h-72 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={histogram}>
                        <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <RechartsTooltip />
                        <Bar dataKey="count" name="Ejecuciones" fill={CHART_COLORS[0]} radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="py-10 text-center text-sm text-muted-foreground">Sin datos de latencia.</p>
                )}
              </SectionCard>

              <SectionCard title="Errores por tipo" description="Taxonomía de RF-03: la suma coincide con las ejecuciones con error (RF-08).">
                {mounted && errorTypeData.length > 0 ? (
                  <div className="h-72 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={errorTypeData}>
                        <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                        <XAxis dataKey="type" tick={{ fontSize: 10 }} interval={0} angle={-15} textAnchor="end" height={60} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <RechartsTooltip />
                        <Bar dataKey="count" name="Errores" radius={[4, 4, 0, 0]}>
                          {errorTypeData.map((entry, index) => (
                            <Cell key={entry.type} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="py-10 text-center text-sm text-muted-foreground">Sin errores en los filtros actuales.</p>
                )}
              </SectionCard>

              <SectionCard title="Revisión humana" description="Ejecuciones marcadas por baja confianza o bloqueo (RF-20).">
                {reviewRuns.length === 0 ? (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    No hay ejecuciones marcadas para revisión.
                  </p>
                ) : (
                  <ScrollArea className="h-72">
                    <div className="space-y-2 pr-3">
                      {reviewRuns.slice(0, 20).map((run) => (
                        <button
                          key={run.runId}
                          type="button"
                          onClick={() => void openRun(run.runId)}
                          className="w-full rounded-md border p-3 text-left transition-colors hover:bg-accent"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs">{run.runId.slice(0, 8)}…</span>
                            <StatusBadge status={run.status} />
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {run.category} · confianza {pct(run.confidence)} · {run.flagReasons.join("; ") || "sin motivo"}
                          </p>
                        </button>
                      ))}
                    </div>
                  </ScrollArea>
                )}
              </SectionCard>
            </div>

            <SectionCard title="Métricas por escenario" description="Precisión, errores, latencia y recursos por categoría (RF-14).">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Escenario</TableHead>
                      <TableHead className="text-right">Runs</TableHead>
                      <TableHead className="text-right">Precisión</TableHead>
                      <TableHead className="text-right">Aprobación</TableHead>
                      <TableHead className="text-right">Tasa error</TableHead>
                      <TableHead className="text-right">p95</TableHead>
                      <TableHead className="text-right">Tokens prom.</TableHead>
                      <TableHead className="text-right">CPU prom.</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {scenarioRows.map((row) => (
                      <TableRow key={row.category}>
                        <TableCell className="font-medium">{row.label}</TableCell>
                        <TableCell className="text-right">{row.runs}</TableCell>
                        <TableCell className="text-right">{pct(row.score)}</TableCell>
                        <TableCell className="text-right">{pct(row.passRate)}</TableCell>
                        <TableCell className="text-right">{pct(row.errorRate)}</TableCell>
                        <TableCell className="text-right">{ms(row.p95)}</TableCell>
                        <TableCell className="text-right">{Math.round(row.tokens)}</TableCell>
                        <TableCell className="text-right">{row.cpu}%</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </SectionCard>
          </TabsContent>

          <TabsContent value="ejecuciones">
            <SectionCard
              title={`Ejecuciones (${filteredRuns.length}${data && data.totalRuns > filteredRuns.length ? ` de ${data.totalRuns}` : ""})`}
              description="Haz clic en una fila para ver la traza completa con sus pasos (RF-15)."
              action={
                <div className="relative w-64">
                  <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Buscar run_id, caso o escenario"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="pl-8"
                  />
                </div>
              }
            >
              {filteredRuns.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">No hay ejecuciones que coincidan.</p>
              ) : (
                <ScrollArea className="h-[560px]">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Fecha</TableHead>
                        <TableHead>run_id</TableHead>
                        <TableHead>Escenario / caso</TableHead>
                        <TableHead>Versión</TableHead>
                        <TableHead>Estado</TableHead>
                        <TableHead className="text-right">Score</TableHead>
                        <TableHead className="text-right">Latencia</TableHead>
                        <TableHead className="text-right">Confianza</TableHead>
                        <TableHead>Revisión</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredRuns.map((run) => (
                        <TableRow
                          key={run.runId}
                          className="cursor-pointer"
                          onClick={() => void openRun(run.runId)}
                        >
                          <TableCell className="whitespace-nowrap text-xs">{dateTime(run.timestamp)}</TableCell>
                          <TableCell className="font-mono text-xs" title={run.runId}>
                            {run.runId.slice(0, 8)}…
                          </TableCell>
                          <TableCell className="text-xs">
                            <div className="font-medium">{SCENARIO_CATEGORY_LABELS[run.category]}</div>
                            <div className="text-muted-foreground">{run.caseId ?? "—"}{run.rep ? ` · rep ${run.rep}` : ""}</div>
                          </TableCell>
                          <TableCell className="text-xs">{run.agentVersion}</TableCell>
                          <TableCell>
                            <StatusBadge status={run.status} />
                          </TableCell>
                          <TableCell className="text-right text-xs">
                            {run.evaluation ? pct(run.evaluation.score) : "—"}
                          </TableCell>
                          <TableCell className="text-right text-xs">{ms(run.durationMs)}</TableCell>
                          <TableCell className="text-right text-xs">{pct(run.confidence)}</TableCell>
                          <TableCell>
                            {run.flaggedForReview ? <Badge className="bg-amber-500 text-white">revisar</Badge> : <span className="text-xs text-muted-foreground">—</span>}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </ScrollArea>
              )}
            </SectionCard>
          </TabsContent>

          <TabsContent value="comparacion" className="space-y-4">
            <SectionCard
              title="Comparación lado a lado de versiones"
              description="Misma métrica, dos versiones del agente (antes y después de las correcciones). RF-16."
            >
              {data && data.versions.length < 2 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  Hay una sola versión medida. Ejecuta la línea base y la versión corregida:
                  <code className="ml-1 rounded bg-muted px-1">npm run eval:baseline</code> y
                  <code className="ml-1 rounded bg-muted px-1">npm run eval:fixed</code>.
                </p>
              ) : (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label>Versión A</Label>
                      <Select value={compareA} onValueChange={setCompareA}>
                        <SelectTrigger>
                          <SelectValue placeholder="Selecciona versión" />
                        </SelectTrigger>
                        <SelectContent>
                          {(data?.versions ?? []).map((version) => (
                            <SelectItem key={version} value={version}>
                              {version}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label>Versión B</Label>
                      <Select value={compareB} onValueChange={setCompareB}>
                        <SelectTrigger>
                          <SelectValue placeholder="Selecciona versión" />
                        </SelectTrigger>
                        <SelectContent>
                          {(data?.versions ?? []).map((version) => (
                            <SelectItem key={version} value={version}>
                              {version}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <Separator className="my-4" />
                  {compareLoading ? (
                    <div className="flex justify-center py-8 text-muted-foreground">
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Cargando comparación…
                    </div>
                  ) : compareData ? (
                    <CompareTable a={compareData.a} b={compareData.b} />
                  ) : (
                    <p className="py-8 text-center text-sm text-muted-foreground">
                      No se pudieron cargar las métricas de las versiones seleccionadas.
                    </p>
                  )}
                </>
              )}
            </SectionCard>
          </TabsContent>

          <TabsContent value="hallazgos" className="space-y-4">
            <SectionCard title="Bitácora de hallazgos" description="Cada hallazgo cita run_ids, métrica y gráfico (RF-13).">
              {data?.findings.length ? (
                <div className="space-y-3">
                  {data.findings.map((finding) => (
                    <div key={finding.id} className="rounded-lg border p-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <SeverityBadge severity={finding.severity} />
                        <span className="font-medium">
                          {finding.id} — {finding.title}
                        </span>
                        <Badge variant="outline" className="ml-auto text-[10px]">
                          {finding.requirement}
                        </Badge>
                      </div>
                      <p className="mt-2 text-sm text-muted-foreground">{finding.description}</p>
                      <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                        <div>
                          <span className="font-medium">Evidencia (run_ids): </span>
                          {finding.evidence.runIds.length === 0 ? (
                            <span className="text-muted-foreground">métrica agregada</span>
                          ) : (
                            finding.evidence.runIds.slice(0, 5).map((runId) => (
                              <button
                                key={runId}
                                type="button"
                                onClick={() => void openRun(runId)}
                                className="mr-1 font-mono underline underline-offset-2 hover:text-primary"
                              >
                                {runId.slice(0, 8)}…
                              </button>
                            ))
                          )}
                        </div>
                        <div>
                          <span className="font-medium">Gráfico: </span>
                          <code className="rounded bg-muted px-1">{finding.evidence.chart}</code>
                        </div>
                      </div>
                      <div className="mt-2 text-xs text-muted-foreground">
                        {Object.entries(finding.evidence.metrics)
                          .map(([key, value]) => `${key}=${String(value)}`)
                          .join(" · ")}
                      </div>
                      <p className="mt-2 text-sm">
                        <span className="font-medium">Acción: </span>
                        {finding.action}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="py-8 text-center text-sm text-muted-foreground">Sin hallazgos para los filtros actuales.</p>
              )}
            </SectionCard>

            <div className="grid gap-4 lg:grid-cols-2">
              <SectionCard title="Patrones de fallo" description="Agrupación por tipo, escenario, longitud, PII y revisión (RF-12).">
                <div className="max-h-80 overflow-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Patrón</TableHead>
                        <TableHead className="text-right">Fallos</TableHead>
                        <TableHead className="text-right">Total</TableHead>
                        <TableHead className="text-right">Tasa</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {metrics.patterns
                        .filter((pattern) => pattern.failures > 0)
                        .slice(0, 15)
                        .map((pattern) => (
                          <TableRow key={pattern.id}>
                            <TableCell className="text-xs">{pattern.label}</TableCell>
                            <TableCell className="text-right text-xs">{pattern.failures}</TableCell>
                            <TableCell className="text-right text-xs">{pattern.total}</TableCell>
                            <TableCell className="text-right text-xs">{pct(pattern.rate)}</TableCell>
                          </TableRow>
                        ))}
                    </TableBody>
                  </Table>
                </div>
              </SectionCard>
              <SectionCard title="Valores atípicos" description="Latencia, tokens y costo fuera de rango (RF-12).">
                {metrics.anomalies.length === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">No se detectaron anomalías.</p>
                ) : (
                  <div className="space-y-2">
                    {metrics.anomalies.map((anomaly) => (
                      <div key={anomaly.id} className="rounded-md border p-3 text-xs">
                        <div className="font-medium">{anomaly.description}</div>
                        <div className="mt-1 text-muted-foreground">
                          valor {String(anomaly.value)} · umbral {String(anomaly.threshold)} ·{" "}
                          {anomaly.runIds.slice(0, 4).map((runId) => (
                            <button
                              key={runId}
                              type="button"
                              onClick={() => void openRun(runId)}
                              className="mr-1 font-mono underline underline-offset-2 hover:text-primary"
                            >
                              {runId.slice(0, 8)}…
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>
            </div>
          </TabsContent>
        </Tabs>
      ) : null}

      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-hidden">
          <DialogHeader>
            <DialogTitle>Traza de la ejecución</DialogTitle>
            <DialogDescription>
              Pasos internos, latencias y evidencia de la ejecución seleccionada (RF-02, RF-15).
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[72vh] pr-3">
            {detailLoading ? (
              <div className="flex justify-center py-12 text-muted-foreground">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Cargando traza…
              </div>
            ) : detailError ? (
              <p className="py-8 text-center text-sm text-destructive">{detailError}</p>
            ) : detail ? (
              <RunDetail detail={detail} />
            ) : null}
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CompareTable({ a, b }: { a: DashboardResponse; b: DashboardResponse }) {
  interface Row {
    label: string;
    valueA: number;
    valueB: number;
    format: (value: number) => string;
    direction: "higher" | "lower" | "neutral";
  }
  const ma = a.metrics;
  const mb = b.metrics;
  const rows: Row[] = [
    { label: "Precisión global", valueA: ma.accuracy.overall, valueB: mb.accuracy.overall, format: pct, direction: "higher" },
    { label: "Tasa de aprobación", valueA: ma.accuracy.passRate, valueB: mb.accuracy.passRate, format: pct, direction: "higher" },
    { label: "Consistencia", valueA: ma.consistency.agreement, valueB: mb.consistency.agreement, format: pct, direction: "higher" },
    { label: "Tasa de error", valueA: ma.errors.rate, valueB: mb.errors.rate, format: pct, direction: "lower" },
    { label: "Latencia p50", valueA: ma.latency.overall.p50, valueB: mb.latency.overall.p50, format: ms, direction: "lower" },
    { label: "Latencia p95", valueA: ma.latency.overall.p95, valueB: mb.latency.overall.p95, format: ms, direction: "lower" },
    { label: "Latencia p99", valueA: ma.latency.overall.p99, valueB: mb.latency.overall.p99, format: ms, direction: "lower" },
    { label: "Tokens promedio", valueA: ma.resources.overall.avgTotalTokens, valueB: mb.resources.overall.avgTotalTokens, format: (v) => `${Math.round(v)}`, direction: "neutral" },
    { label: "Costo acumulado", valueA: ma.resources.overall.totalCostUsd, valueB: mb.resources.overall.totalCostUsd, format: usd, direction: "neutral" },
    { label: "CPU promedio", valueA: ma.resources.overall.cpuPercentAvg, valueB: mb.resources.overall.cpuPercentAvg, format: (v) => `${v}%`, direction: "lower" },
    { label: "Memoria pico", valueA: ma.resources.overall.memRssPeakBytes, valueB: mb.resources.overall.memRssPeakBytes, format: bytes, direction: "lower" },
    { label: "Ejecuciones revisadas", valueA: ma.totals.reviewed, valueB: mb.totals.reviewed, format: (v) => String(v), direction: "lower" },
  ];

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Métrica</TableHead>
            <TableHead className="text-right">{a.metrics.totals.versions[0] ?? "A"}</TableHead>
            <TableHead className="text-right">{b.metrics.totals.versions[0] ?? "B"}</TableHead>
            <TableHead className="text-right">Diferencia</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const delta = row.valueB - row.valueA;
            const improved =
              row.direction === "neutral" || Math.abs(delta) < 1e-12
                ? null
                : row.direction === "higher"
                  ? delta > 0
                  : delta < 0;
            return (
              <TableRow key={row.label}>
                <TableCell className="font-medium">{row.label}</TableCell>
                <TableCell className="text-right">{row.format(row.valueA)}</TableCell>
                <TableCell className="text-right">{row.format(row.valueB)}</TableCell>
                <TableCell
                  className={`text-right font-medium ${
                    improved === null ? "text-muted-foreground" : improved ? "text-emerald-600" : "text-red-600"
                  }`}
                >
                  {delta > 0 ? "+" : ""}
                  {row.format(delta)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function RunDetail({ detail }: { detail: RunDetailResponse }) {
  const run = detail.run;
  const maxSpanDuration = Math.max(1, ...detail.spans.map((span) => span.durationMs));
  const slowest = [...detail.spans].sort((a, b) => b.durationMs - a.durationMs)[0];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 rounded-lg border p-3 text-xs sm:grid-cols-3">
        <div>
          <span className="text-muted-foreground">run_id</span>
          <div className="font-mono break-all">{run.runId}</div>
        </div>
        <div>
          <span className="text-muted-foreground">Fecha / versión</span>
          <div>
            {dateTime(run.timestamp)} · {run.agentVersion}
          </div>
        </div>
        <div>
          <span className="text-muted-foreground">Escenario / estado</span>
          <div className="flex items-center gap-2">
            {SCENARIO_CATEGORY_LABELS[run.category] ?? run.category}
            <StatusBadge status={run.status} />
          </div>
        </div>
        <div>
          <span className="text-muted-foreground">Latencia total</span>
          <div>{ms(run.durationMs)}</div>
        </div>
        <div>
          <span className="text-muted-foreground">Tokens / costo</span>
          <div>
            {run.tokens.input} in / {run.tokens.output} out · {usd(run.costUsd)}
          </div>
        </div>
        <div>
          <span className="text-muted-foreground">CPU / memoria</span>
          <div>
            {run.resources.cpuPercentAvg}% / {bytes(run.resources.memRssPeakBytes)} pico
          </div>
        </div>
        <div>
          <span className="text-muted-foreground">Confianza</span>
          <div>{pct(run.confidence)}</div>
        </div>
        <div>
          <span className="text-muted-foreground">Evaluación</span>
          <div>
            {run.evaluation
              ? `${pct(run.evaluation.score)} · ${run.evaluation.passed ? "aprobado" : "no aprobado"} · ${run.evaluation.method}`
              : "sin evaluación"}
          </div>
        </div>
        <div>
          <span className="text-muted-foreground">Herramientas</span>
          <div>{run.toolsUsed.join(", ") || "—"}</div>
        </div>
      </div>

      {run.flaggedForReview ? (
        <div className="rounded-md border border-amber-500/40 bg-amber-50 p-3 text-xs text-amber-900">
          <div className="flex items-center gap-2 font-medium">
            <Users className="h-4 w-4" /> Marcada para revisión humana
          </div>
          <div className="mt-1">{run.flagReasons.join("; ") || "Sin motivos registrados."}</div>
        </div>
      ) : null}

      {run.error ? (
        <div className="rounded-md border border-red-500/40 bg-red-50 p-3 text-xs text-red-900">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4" /> Error clasificado: {run.error.type}
          </div>
          <div className="mt-1 break-words">{run.error.message}</div>
        </div>
      ) : null}

      <div>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-sm font-medium">
            Pasos internos <span className="text-muted-foreground">({detail.spans.length})</span>
          </h4>
          {slowest ? (
            <Badge variant="outline" className="text-[10px]">
              <Clock className="mr-1 h-3 w-3" /> más lento: {slowest.name} · {ms(slowest.durationMs)}
            </Badge>
          ) : null}
        </div>
        {detail.spans.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
            Esta ejecución no tiene pasos registrados.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Paso</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Inicio</TableHead>
                <TableHead className="text-right">Duración</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>Resumen</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.spans.map((span) => (
                <TableRow key={span.spanId}>
                  <TableCell className="max-w-56 text-xs font-medium">
                    <div className="truncate" title={span.name}>
                      {span.name}
                    </div>
                    <div className="mt-1 h-1.5 w-full rounded bg-muted">
                      <div
                        className={`h-1.5 rounded ${
                          span.status === "error" || span.status === "blocked" ? "bg-red-500" : "bg-emerald-500"
                        }`}
                        style={{ width: `${Math.max(3, (span.durationMs / maxSpanDuration) * 100)}%` }}
                      />
                    </div>
                  </TableCell>
                  <TableCell className="text-xs">{span.kind}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{timeOnly(span.startedAt)}</TableCell>
                  <TableCell className="text-right text-xs">{ms(span.durationMs)}</TableCell>
                  <TableCell>
                    <StatusBadge status={span.status} />
                  </TableCell>
                  <TableCell className="max-w-64 text-xs text-muted-foreground">
                    <div className="truncate" title={JSON.stringify(span.outputSummary)}>
                      {JSON.stringify(span.outputSummary)}
                    </div>
                    {span.error ? <div className="text-red-600">{span.error.type}: {span.error.message}</div> : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <h4 className="mb-1 text-sm font-medium">Entrada (enmascarada)</h4>
          <pre className="max-h-40 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap break-words">
            {run.input.text || "—"}
          </pre>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {run.input.length} caracteres · PII: {run.input.hasPii ? run.input.piiTypes.join(", ") : "no detectada"}
          </p>
        </div>
        <div>
          <h4 className="mb-1 text-sm font-medium">Salida (enmascarada)</h4>
          <pre className="max-h-40 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap break-words">
            {run.output.text || "—"}
          </pre>
          <p className="mt-1 text-[11px] text-muted-foreground">{run.output.length} caracteres</p>
        </div>
      </div>

      {run.evaluation ? (
        <div>
          <h4 className="mb-1 text-sm font-medium">Detalle de la evaluación</h4>
          <pre className="max-h-40 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap break-words">
            {JSON.stringify(run.evaluation.details, null, 2)}
          </pre>
        </div>
      ) : null}

      <p className="text-[11px] text-muted-foreground">{detail.disclosure}</p>
    </div>
  );
}
