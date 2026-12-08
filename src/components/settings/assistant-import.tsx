"use client";

import { useRef, useState } from "react";
import { Download, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useAuth } from "@/hooks/use-auth";
import { createClient } from "@/lib/supabase/client";
import {
  buildAssistantExport,
  parseAssistantImport,
  type AssistantImport,
} from "@/lib/assistant/config-import";
import { assistantSettingsFromRow, parseAssistantSettings } from "@/lib/assistant/settings-form";
import { toNumber } from "@/lib/assistant/rates";
import type { AssistantMenu, AssistantMenuOption, Rate } from "@/lib/assistant/types";

/**
 * Settings → Assistant: download the configuration as JSON, or load a
 * file (for example docs/asistente-ejemplo-locutorio.json). Sections
 * missing from the file are left untouched; menus are replaced as a
 * whole in one transaction.
 */
export function AssistantImportExport({ onImported }: { onImported: () => void }) {
  const t = useTranslations("Settings.assistant.import");
  const tSettings = useTranslations("Settings.assistant");
  const { accountId, canEditSettings } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"export" | "import" | null>(null);

  async function exportConfig() {
    if (!accountId) return;
    setBusy("export");
    const db = createClient();
    const [cfg, menus, options, rates] = await Promise.all([
      db.from("assistant_configs").select("*").eq("account_id", accountId).maybeSingle(),
      db.from("assistant_menus").select("*").eq("account_id", accountId),
      db.from("assistant_menu_options").select("*").eq("account_id", accountId),
      db.from("rates").select("*").eq("account_id", accountId),
    ]);
    setBusy(null);
    if (cfg.error || menus.error || options.error || rates.error) {
      toast.error(t("errors.exportFailed"));
      return;
    }
    const json = buildAssistantExport({
      config: cfg.data as Record<string, unknown> | null,
      menus: (menus.data as AssistantMenu[]) ?? [],
      options: (options.data as AssistantMenuOption[]) ?? [],
      rates: (rates.data as Rate[]) ?? [],
    });
    const blob = new Blob([JSON.stringify(json, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `asistente-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function applyImport(value: AssistantImport): Promise<boolean> {
    if (!accountId) return false;
    const db = createClient();

    // 1) Validate the assistant section against the current row before
    //    writing anything.
    let assistantRow: Record<string, unknown> | null = null;
    if (value.assistant) {
      const { data: current } = await db
        .from("assistant_configs")
        .select("*")
        .eq("account_id", accountId)
        .maybeSingle();
      const parsed = parseAssistantSettings(
        assistantSettingsFromRow({ ...(current ?? {}), ...value.assistant } as never),
      );
      if (!parsed.ok) {
        toast.error(tSettings(`errors.${parsed.error}`));
        return false;
      }
      assistantRow = { account_id: accountId, ...parsed.value };
    }

    if (assistantRow) {
      const { error } = await db.from("assistant_configs").upsert(assistantRow, { onConflict: "account_id" });
      if (error) return fail();
    }

    if (value.menus) {
      const { error } = await db.rpc("replace_assistant_menus", {
        p_account_id: accountId,
        p_menus: value.menus,
      });
      if (error) return fail();
    }

    if (value.rates) {
      const { data: existing, error } = await db.from("rates").select("*").eq("account_id", accountId);
      if (error) return fail();
      const byKey = new Map(
        ((existing as Rate[]) ?? []).map((r) => [`${r.kind}:${r.concept.trim().toLowerCase()}`, r]),
      );
      for (const r of value.rates) {
        const match = byKey.get(`${r.kind}:${r.concept.toLowerCase()}`);
        // An imported number is never quoted until someone confirms it
        // as today's rate in Records.
        const res = match
          ? await db
              .from("rates")
              .update({
                ...r,
                ...(toNumber(match.rate) !== r.rate ? { updated_on: null } : {}),
              })
              .eq("id", match.id)
          : await db.from("rates").insert({ ...r, account_id: accountId, updated_on: null });
        if (res.error) return fail();
      }
    }
    return true;

    function fail() {
      toast.error(t("errors.applyFailed"));
      return false;
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 512 * 1024) {
      toast.error(t("errors.tooBig"));
      return;
    }
    const parsed = parseAssistantImport(await file.text());
    if (!parsed.ok) {
      toast.error(t(`errors.${parsed.error.code}`, parsed.error.values ?? {}));
      return;
    }
    const { assistant, menus, rates } = parsed.value;
    const summary = [
      assistant ? t("summary.assistant") : null,
      menus ? t("summary.menus", { count: menus.length }) : null,
      rates ? t("summary.rates", { count: rates.length }) : null,
    ]
      .filter(Boolean)
      .join("\n");
    if (!window.confirm(`${t("confirm")}\n\n${summary}`)) return;
    setBusy("import");
    const ok = await applyImport(parsed.value);
    setBusy(null);
    if (ok) toast.success(t("done"));
    onImported();
  }

  return (
    <Card className="border-border bg-card">
      <CardHeader>
        <CardTitle className="text-foreground">{t("title")}</CardTitle>
        <CardDescription className="text-muted-foreground">{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={exportConfig} disabled={busy !== null}>
          {busy === "export" ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
          {t("export")}
        </Button>
        {canEditSettings && (
          <>
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
              {busy === "import" ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
              {t("import")}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={onFile}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
