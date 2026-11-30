"use client";

import Link from "next/link";
import { BookOpen, Info } from "lucide-react";
import { DISCLOSURE_NOTICE } from "@/lib/guardrails/confidence";

export function Footer() {
  return (
    <footer className="mt-auto border-t border-border/60 bg-secondary/30">
      <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 px-4 py-5 text-center sm:flex-row sm:px-6 sm:text-left">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <BookOpen className="h-3.5 w-3.5 text-primary" />
          <span>
            Base de conocimiento: 23 fragmentos de LGUC, OGUC y Ley 19.537 ·{" "}
            <Link href="/dashboard" className="underline underline-offset-2 hover:text-foreground">
              Observabilidad y evaluación
            </Link>
          </span>
        </div>
        <div className="flex max-w-xl items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          <span>{DISCLOSURE_NOTICE}</span>
        </div>
      </div>
    </footer>
  );
}
