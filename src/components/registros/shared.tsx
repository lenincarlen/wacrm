"use client";

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";

export const selectClass =
  "h-8 rounded-lg border border-border bg-muted px-2 text-xs text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60";

export function Loading() {
  return (
    <div className="flex justify-center py-12">
      <Loader2 className="size-5 animate-spin text-primary" />
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xl border border-dashed border-border py-10 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

export function Pill({
  tone,
  children,
}: {
  tone: "red" | "amber" | "green" | "muted" | "blue";
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium whitespace-nowrap",
        tone === "red" && "bg-red-500/10 text-red-500",
        tone === "amber" && "bg-amber-500/10 text-amber-600 dark:text-amber-400",
        tone === "green" && "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
        tone === "blue" && "bg-sky-500/10 text-sky-600 dark:text-sky-400",
        tone === "muted" && "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

export const PRIORITY_TONE = { high: "red", medium: "amber", low: "muted" } as const;
