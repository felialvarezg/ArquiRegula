import type { Metadata } from "next";
import { DashboardClient } from "@/components/dashboard/dashboard-client";

export const metadata: Metadata = {
  title: "Observabilidad y evaluación · ArquiRegula Chile",
  description:
    "KPIs, latencias, errores, recursos y trazabilidad de las ejecuciones del agente de regularización.",
};

export const dynamic = "force-dynamic";

export default function DashboardPage() {
  return <DashboardClient />;
}
