"use client";

import { useEffect, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
  assistantSettingsFromRow,
  parseAssistantSettings,
  type AssistantSettingsForm,
  AUTO_TEXT_FIELDS,
} from "@/lib/assistant/settings-form";
import { DEFAULT_CURRENCY_QUOTE, DEFAULT_TRANSFER_QUOTE } from "@/lib/assistant/calc";
import { ASSISTANT_TEXT_DEFAULTS } from "@/lib/assistant/texts";
import { invalidateAiAccountStatus } from "@/lib/ai/account-status-cache";

import { AssistantMenusEditor } from "./assistant-menus";
import { AssistantImportExport } from "./assistant-import";

import { SettingsPanelHead } from "./settings-panel-head";

/**
 * Settings → Assistant: the business details and rules the assistant
 * uses (migration 064). Everything specific to a business lives here,
 * not in code.
 */
export function AssistantSettings() {
  const t = useTranslations("Settings.assistant");
  const { accountId, canEditSettings } = useAuth();
  const [form, setForm] = useState<AssistantSettingsForm | null>(null);
  const [saving, setSaving] = useState(false);
  // Bumped after an import so the form and the menus reload.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    createClient()
      .from("assistant_configs")
      .select("*")
      .eq("account_id", accountId)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setForm(assistantSettingsFromRow(data));
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, reloadKey]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form || !accountId) return;
    const parsed = parseAssistantSettings(form);
    if (!parsed.ok) {
      toast.error(t(`errors.${parsed.error}`));
      return;
    }
    setSaving(true);
    const { error } = await createClient()
      .from("assistant_configs")
      .upsert({ account_id: accountId, ...parsed.value }, { onConflict: "account_id" });
    setSaving(false);
    if (error) {
      toast.error(t("errors.save"));
      return;
    }
    // The inbox bot controls depend on whether the assistant is on.
    invalidateAiAccountStatus(accountId);
    toast.success(t("saved"));
  }

  if (!form) {
    return (
      <section>
        <SettingsPanelHead title={t("title")} description={t("description")} />
        <div className="flex justify-center py-12">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      </section>
    );
  }

  const set = (patch: Partial<AssistantSettingsForm>) => setForm({ ...form, ...patch });
  const text = (key: keyof AssistantSettingsForm, opts: { type?: string; inputMode?: "numeric" } = {}) => (
    <div className="space-y-1.5">
      <Label htmlFor={`as-${key}`}>{t(`fields.${key}`)}</Label>
      <Input
        id={`as-${key}`}
        type={opts.type ?? "text"}
        inputMode={opts.inputMode}
        value={String(form[key])}
        disabled={!canEditSettings}
        onChange={(e) => set({ [key]: e.target.value } as Partial<AssistantSettingsForm>)}
      />
    </div>
  );

  const area = (
    key: "tone" | "extra_rules" | "rate_quote_template" | "currency_quote_template" | (typeof AUTO_TEXT_FIELDS)[number],
    rows: number,
    hint?: string,
  ) => (
    <div className="space-y-1.5 sm:col-span-2">
      <Label htmlFor={`as-${key}`}>{t(`fields.${key}`)}</Label>
      <Textarea
        id={`as-${key}`}
        rows={rows}
        value={form[key]}
        placeholder={hint}
        disabled={!canEditSettings}
        onChange={(e) => set({ [key]: e.target.value } as Partial<AssistantSettingsForm>)}
      />
    </div>
  );

  const setFaq = (i: number, patch: Partial<{ q: string; a: string }>) =>
    set({ faq: form.faq.map((e, j) => (j === i ? { ...e, ...patch } : e)) });

  return (
    <section className="animate-in fade-in-50 duration-200">
      <SettingsPanelHead title={t("title")} description={t("description")} />
      <form onSubmit={save} className="space-y-6">
        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-foreground">{t("botTitle")}</CardTitle>
            <CardDescription className="text-muted-foreground">{t("botDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-sm text-foreground sm:col-span-2">
              <input
                type="checkbox"
                checked={form.enabled}
                disabled={!canEditSettings}
                onChange={(e) => set({ enabled: e.target.checked })}
              />
              {t("fields.enabled")}
            </label>
            {text("assistant_name")}
            {text("menu_repeat_limit", { inputMode: "numeric" })}
            {area("tone", 3)}
            {area("extra_rules", 8)}
            <div className="space-y-2 sm:col-span-2">
              <Label>{t("fields.faq")}</Label>
              {form.faq.length === 0 && (
                <p className="text-xs text-muted-foreground">{t("faqEmpty")}</p>
              )}
              {form.faq.map((entry, i) => (
                <div key={i} className="grid gap-2 rounded-lg border border-border p-2 sm:grid-cols-[1fr_2fr_auto]">
                  <Input
                    value={entry.q}
                    placeholder={t("faqQuestion")}
                    aria-label={t("faqQuestion")}
                    disabled={!canEditSettings}
                    onChange={(e) => setFaq(i, { q: e.target.value })}
                  />
                  <Input
                    value={entry.a}
                    placeholder={t("faqAnswer")}
                    aria-label={t("faqAnswer")}
                    disabled={!canEditSettings}
                    onChange={(e) => setFaq(i, { a: e.target.value })}
                  />
                  {canEditSettings && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t("faqRemove")}
                      onClick={() => set({ faq: form.faq.filter((_, j) => j !== i) })}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              ))}
              {canEditSettings && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => set({ faq: [...form.faq, { q: "", a: "" }] })}
                >
                  <Plus className="size-3.5" />
                  {t("faqAdd")}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-foreground">{t("ratesTitle")}</CardTitle>
            <CardDescription className="text-muted-foreground">{t("ratesDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {text("max_transfer_eur", { inputMode: "numeric" })}
            {text("catalog_url", { type: "url" })}
            {area("rate_quote_template", 3, DEFAULT_TRANSFER_QUOTE)}
            {area("currency_quote_template", 2, DEFAULT_CURRENCY_QUOTE)}
            <p className="text-xs text-muted-foreground sm:col-span-2">{t("templateHelp")}</p>
            <div className="sm:col-span-2">{text("calc_note")}</div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-foreground">{t("businessTitle")}</CardTitle>
            <CardDescription className="text-muted-foreground">{t("businessDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {text("business_name")}
            {text("timezone")}
            <div className="sm:col-span-2">{text("address")}</div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="as-opening_hours">{t("fields.opening_hours")}</Label>
              <Textarea
                id="as-opening_hours"
                rows={2}
                value={form.opening_hours}
                disabled={!canEditSettings}
                onChange={(e) => set({ opening_hours: e.target.value })}
              />
            </div>
            {text("privacy_policy_url", { type: "url" })}
            {text("privacy_version")}
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-foreground">{t("rulesTitle")}</CardTitle>
            <CardDescription className="text-muted-foreground">{t("rulesDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {text("human_pause_hours", { inputMode: "numeric" })}
            {text("optout_keywords")}
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-foreground">{t("autoTitle")}</CardTitle>
            <CardDescription className="text-muted-foreground">{t("autoDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {AUTO_TEXT_FIELDS.map((key) => (
              <div key={key} className="contents">
                {area(key, 2, ASSISTANT_TEXT_DEFAULTS[key])}
              </div>
            ))}
            <p className="text-xs text-muted-foreground sm:col-span-2">{t("autoHelp")}</p>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-foreground">{t("followupTitle")}</CardTitle>
            <CardDescription className="text-muted-foreground">{t("followupDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-sm text-foreground sm:col-span-2">
              <input
                type="checkbox"
                checked={form.followup_enabled}
                disabled={!canEditSettings}
                onChange={(e) => set({ followup_enabled: e.target.checked })}
              />
              {t("fields.followup_enabled")}
            </label>
            {text("followup_min_hours", { inputMode: "numeric" })}
            {text("followup_max_hours", { inputMode: "numeric" })}
            {text("followup_start_hour", { inputMode: "numeric" })}
            {text("followup_end_hour", { inputMode: "numeric" })}
          </CardContent>
        </Card>

        {canEditSettings && (
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            {t("save")}
          </Button>
        )}
      </form>

      <div className="mt-8 space-y-6">
        <AssistantMenusEditor reloadKey={reloadKey} />
        <AssistantImportExport onImported={() => setReloadKey((k) => k + 1)} />
      </div>
    </section>
  );
}
