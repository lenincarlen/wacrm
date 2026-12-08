"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { todayInTimeZone } from "@/lib/assistant/rates";
import { formatDecimal, parseDecimalInput, rateStatus } from "@/lib/assistant/registros";
import { RATE_KINDS, type Rate, type RateKind } from "@/lib/assistant/types";
import { createClient } from "@/lib/supabase/client";

import { Empty, Loading, Pill, selectClass } from "./shared";

interface Draft {
  concept: string;
  kind: RateKind;
  currency: string;
  rate: string;
  threshold: string;
  special: string;
  condition: string;
  active: boolean;
}

const EMPTY_DRAFT: Draft = {
  concept: "",
  kind: "transfer",
  currency: "",
  rate: "",
  threshold: "",
  special: "",
  condition: "",
  active: true,
};

function toDraft(r: Rate): Draft {
  return {
    concept: r.concept,
    kind: r.kind,
    currency: r.currency ?? "",
    rate: formatDecimal(r.rate),
    threshold: formatDecimal(r.threshold_eur, 2),
    special: formatDecimal(r.special_rate),
    condition: r.condition ?? "",
    active: r.active,
  };
}

type Parsed =
  | { ok: true; row: Omit<Rate, "id" | "account_id" | "created_at" | "updated_at" | "updated_on" | "sort_order"> }
  | { ok: false; error: "concept" | "number" | "pair" | "rateRequired" };

function parseDraft(d: Draft): Parsed {
  if (!d.concept.trim()) return { ok: false, error: "concept" };
  const num = (s: string) => (s.trim() ? parseDecimalInput(s) : null);
  const rate = num(d.rate);
  const threshold = num(d.threshold);
  const special = num(d.special);
  if ((d.rate.trim() && rate === null) || (d.threshold.trim() && threshold === null) || (d.special.trim() && special === null)) {
    return { ok: false, error: "number" };
  }
  if ((threshold === null) !== (special === null)) return { ok: false, error: "pair" };
  if (d.kind !== "info" && rate === null) return { ok: false, error: "rateRequired" };
  return {
    ok: true,
    row: {
      concept: d.concept.trim(),
      kind: d.kind,
      currency: d.currency.trim().toUpperCase() || null,
      rate,
      threshold_eur: threshold,
      special_rate: special,
      condition: d.condition.trim() || null,
      active: d.active,
    },
  };
}

/**
 * Rates of the day + fixed information. Staff type today's rate and
 * press "Today's rate": the assistant only quotes a transfer / currency
 * rate on the day it was updated.
 */
export function RatesEditor() {
  const t = useTranslations("Registros.rates");
  const { accountId, canSendMessages, canEditSettings } = useAuth();
  const [rates, setRates] = useState<Rate[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [newDraft, setNewDraft] = useState<Draft>(EMPTY_DRAFT);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [timezone, setTimezone] = useState("Europe/Madrid");
  const today = todayInTimeZone(timezone);

  const load = useCallback(async () => {
    if (!accountId) return;
    const db = createClient();
    const [{ data, error }, { data: cfg }] = await Promise.all([
      db
        .from("rates")
        .select("*")
        .eq("account_id", accountId)
        .order("kind")
        .order("sort_order")
        .order("concept"),
      db.from("assistant_configs").select("timezone").eq("account_id", accountId).maybeSingle(),
    ]);
    if (error) toast.error(t("loadError"));
    if (cfg?.timezone) setTimezone(cfg.timezone);
    const list = (data as Rate[]) ?? [];
    setRates(list);
    setDrafts(Object.fromEntries(list.map((r) => [r.id, toDraft(r)])));
  }, [accountId, t]);

  useEffect(() => {
    // Async fetch; state is set after the await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  function errorToast(error: string) {
    toast.error(t(`errors.${error}`));
  }

  async function save(rate: Rate, markToday: boolean) {
    const parsed = parseDraft(drafts[rate.id]);
    if (!parsed.ok) return errorToast(parsed.error);
    setSavingId(rate.id);
    const { error } = await createClient()
      .from("rates")
      .update({ ...parsed.row, ...(markToday ? { updated_on: today } : {}) })
      .eq("id", rate.id);
    setSavingId(null);
    if (error) return errorToast(error.code === "23505" ? "duplicate" : "save");
    toast.success(markToday ? t("savedToday") : t("saved"));
    void load();
  }

  async function create() {
    if (!accountId) return;
    const parsed = parseDraft(newDraft);
    if (!parsed.ok) return errorToast(parsed.error);
    setSavingId("new");
    const { error } = await createClient()
      .from("rates")
      .insert({
        ...parsed.row,
        account_id: accountId,
        updated_on: parsed.row.kind === "info" ? null : today,
        sort_order: (rates?.length ?? 0) + 1,
      });
    setSavingId(null);
    if (error) return errorToast(error.code === "23505" ? "duplicate" : "save");
    setNewDraft(EMPTY_DRAFT);
    toast.success(t("created"));
    void load();
  }

  async function remove(rate: Rate) {
    const { error } = await createClient().from("rates").delete().eq("id", rate.id);
    if (error) return errorToast("save");
    void load();
  }

  if (rates === null) return <Loading />;

  const field = (
    draft: Draft,
    set: (d: Draft) => void,
    key: keyof Draft,
    label: string,
    opts: { numeric?: boolean; className?: string } = {},
  ) => (
    <label className={`space-y-1 ${opts.className ?? ""}`}>
      <span className="block text-[11px] text-muted-foreground">{label}</span>
      <Input
        value={draft[key] as string}
        inputMode={opts.numeric ? "decimal" : undefined}
        disabled={!canSendMessages}
        onChange={(e) => set({ ...draft, [key]: e.target.value })}
        className="h-8 text-sm"
      />
    </label>
  );

  const editor = (draft: Draft, set: (d: Draft) => void) => (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
      {field(draft, set, "concept", t("concept"), { className: "col-span-2" })}
      {draft.kind !== "info" && field(draft, set, "currency", t("currency"))}
      {draft.kind !== "info" && field(draft, set, "rate", t("rate"), { numeric: true })}
      {draft.kind === "transfer" && field(draft, set, "threshold", t("threshold"), { numeric: true })}
      {draft.kind === "transfer" && field(draft, set, "special", t("special"), { numeric: true })}
      {field(draft, set, "condition", draft.kind === "info" ? t("infoText") : t("condition"), {
        className: "col-span-2 sm:col-span-6",
      })}
    </div>
  );

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t("intro", { today })}</p>

      {rates.length === 0 && <Empty>{t("empty")}</Empty>}

      {RATE_KINDS.map((kind) => {
        const list = rates.filter((r) => r.kind === kind);
        if (list.length === 0) return null;
        return (
          <section key={kind} className="space-y-3">
            <h3 className="text-sm font-semibold text-foreground">{t(`kinds.${kind}`)}</h3>
            {list.map((r) => {
              const draft = drafts[r.id];
              const status = rateStatus(r, today);
              return (
                <div key={r.id} className="space-y-3 rounded-xl border border-border bg-card p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{r.concept}</span>
                    <Pill
                      tone={
                        status === "today" ? "green" : status === "stale" ? "amber" : status === "info" ? "blue" : "muted"
                      }
                    >
                      {t(`status.${status}`)}
                    </Pill>
                    <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={draft.active}
                        disabled={!canSendMessages}
                        onChange={(e) =>
                          setDrafts({ ...drafts, [r.id]: { ...draft, active: e.target.checked } })
                        }
                      />
                      {t("active")}
                    </label>
                  </div>
                  {editor(draft, (d) => setDrafts({ ...drafts, [r.id]: d }))}
                  {canSendMessages && (
                    <div className="flex flex-wrap gap-2">
                      {r.kind !== "info" && (
                        <Button size="sm" onClick={() => save(r, true)} disabled={savingId === r.id}>
                          {savingId === r.id ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Check className="size-3.5" />
                          )}
                          {t("saveToday")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => save(r, false)}
                        disabled={savingId === r.id}
                      >
                        {t("save")}
                      </Button>
                      {canEditSettings && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="ml-auto text-muted-foreground"
                          onClick={() => remove(r)}
                          aria-label={t("delete")}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}

      {canSendMessages && (
        <section className="space-y-3 rounded-xl border border-dashed border-border p-3">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">{t("newTitle")}</h3>
            <select
              value={newDraft.kind}
              onChange={(e) => setNewDraft({ ...newDraft, kind: e.target.value as RateKind })}
              className={selectClass}
              aria-label={t("kind")}
            >
              {RATE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}`)}
                </option>
              ))}
            </select>
          </div>
          {editor(newDraft, setNewDraft)}
          <Button size="sm" onClick={create} disabled={savingId === "new"}>
            {savingId === "new" ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
            {t("add")}
          </Button>
        </section>
      )}
    </div>
  );
}
