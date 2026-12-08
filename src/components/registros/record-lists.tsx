"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format, formatDistanceToNow } from "date-fns";
import { CheckCheck } from "lucide-react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChannelIcon } from "@/components/inbox/channel-icon";
import { useAuth } from "@/hooks/use-auth";
import { getDateLocale } from "@/i18n/date-locale";
import { botMode } from "@/lib/assistant/bot-mode";
import {
  BOT_MODES,
  PROMO_CONSENTS,
  type AssistantError,
  type BotMode,
  type ConsentEvent,
  type PromoConsent,
} from "@/lib/assistant/types";
import { conversationChannel } from "@/lib/channels/types";
import { createClient } from "@/lib/supabase/client";
import type { Contact, Conversation } from "@/types";

import { Empty, Loading, Pill, selectClass } from "./shared";

function contactLabel(c: Partial<Contact> | null | undefined, fallback: string): string {
  return c?.name || (c?.instagram_username ? `@${c.instagram_username}` : "") || c?.phone || fallback;
}

const MODE_TONE = { bot: "green", human: "amber", human_fixed: "red" } as const;
const CONSENT_TONE = { pending: "muted", yes: "green", no: "red" } as const;

// ------------------------------------------------------------------
// Conversaciones
// ------------------------------------------------------------------

type ConvRow = Conversation & { contact: Contact | null };

export function ConversationsTable() {
  const t = useTranslations("Registros.conversations");
  const tModes = useTranslations("Registros.modes");
  const dateLocale = getDateLocale(useLocale());
  const { accountId, canSendMessages } = useAuth();
  const [rows, setRows] = useState<ConvRow[] | null>(null);
  const [modeFilter, setModeFilter] = useState<BotMode | "">("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accountId) return;
    const { data, error } = await createClient()
      .from("conversations")
      .select(
        "id, channel, status, last_message_text, last_message_at, ai_autoreply_disabled, bot_paused_until, service_in_progress, contact:contacts(id, name, phone, instagram_username)",
      )
      .eq("account_id", accountId)
      .eq("status", "open")
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(200);
    if (error) toast.error(t("loadError"));
    setRows((data as unknown as ConvRow[]) ?? []);
  }, [accountId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function setMode(row: ConvRow, mode: BotMode) {
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/ai/autoreply/${row.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (!res.ok) {
        toast.error(t("updateError"));
        return;
      }
      await load();
    } finally {
      setBusyId(null);
    }
  }

  const visible = useMemo(
    () => (rows ?? []).filter((r) => !modeFilter || botMode(r) === modeFilter),
    [rows, modeFilter],
  );

  if (rows === null) return <Loading />;

  return (
    <div className="space-y-4">
      <select
        value={modeFilter}
        onChange={(e) => setModeFilter(e.target.value as BotMode | "")}
        className={selectClass}
        aria-label={t("filterMode")}
      >
        <option value="">{t("allModes")}</option>
        {BOT_MODES.map((m) => (
          <option key={m} value={m}>
            {tModes(m)}
          </option>
        ))}
      </select>

      {visible.length === 0 ? (
        <Empty>{t("empty")}</Empty>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {visible.map((r) => {
            const mode = botMode(r);
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                <ChannelIcon channel={conversationChannel(r)} labelled={false} className="size-4" />
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/inbox?c=${r.id}`}
                    className="block truncate font-medium text-foreground hover:underline"
                  >
                    {contactLabel(r.contact, t("unknownContact"))}
                  </Link>
                  <div className="truncate text-xs text-muted-foreground">
                    {r.service_in_progress ? `${r.service_in_progress} · ` : ""}
                    {r.last_message_at
                      ? formatDistanceToNow(new Date(r.last_message_at), {
                          addSuffix: true,
                          locale: dateLocale,
                        })
                      : ""}
                  </div>
                </div>
                <Pill tone={MODE_TONE[mode]}>
                  {mode === "human" && r.bot_paused_until
                    ? t("pausedUntil", { time: format(new Date(r.bot_paused_until), "HH:mm") })
                    : tModes(mode)}
                </Pill>
                {canSendMessages && (
                  <select
                    value={mode}
                    disabled={busyId === r.id}
                    onChange={(e) => setMode(r, e.target.value as BotMode)}
                    className={selectClass}
                    aria-label={t("changeMode")}
                  >
                    {BOT_MODES.map((m) => (
                      <option key={m} value={m}>
                        {tModes(m)}
                      </option>
                    ))}
                  </select>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// Clientes
// ------------------------------------------------------------------

export function CustomersTable() {
  const t = useTranslations("Registros.customers");
  const tConsent = useTranslations("Registros.consent");
  const { accountId } = useAuth();
  const [rows, setRows] = useState<Contact[] | null>(null);
  const [consent, setConsent] = useState<PromoConsent | "">("");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    if (!accountId) return;
    const { data, error } = await createClient()
      .from("contacts")
      .select("id, name, phone, instagram_username, promo_consent, promo_consent_at, last_channel, created_at")
      .eq("account_id", accountId)
      .order("created_at", { ascending: false })
      .limit(1000);
    if (error) toast.error(t("loadError"));
    setRows((data as Contact[]) ?? []);
  }, [accountId, t]);

  useEffect(() => {
    // Async fetch; state is set after the await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (rows ?? []).filter(
      (c) =>
        (!consent || (c.promo_consent ?? "pending") === consent) &&
        (!q ||
          [c.name, c.phone, c.instagram_username].some((v) => v?.toLowerCase().includes(q))),
    );
  }, [rows, consent, query]);

  if (rows === null) return <Loading />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("search")}
          className="h-8 max-w-xs text-sm"
        />
        <select
          value={consent}
          onChange={(e) => setConsent(e.target.value as PromoConsent | "")}
          className={selectClass}
          aria-label={t("filterConsent")}
        >
          <option value="">{t("allConsents")}</option>
          {PROMO_CONSENTS.map((c) => (
            <option key={c} value={c}>
              {tConsent(c)}
            </option>
          ))}
        </select>
      </div>
      {visible.length === 0 ? (
        <Empty>{t("empty")}</Empty>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {visible.map((c) => {
            const value = (c.promo_consent ?? "pending") as PromoConsent;
            return (
              <li key={c.id} className="flex items-center gap-3 p-3 text-sm">
                {c.last_channel ? (
                  <ChannelIcon channel={c.last_channel} labelled={false} className="size-4" />
                ) : (
                  <span className="size-4" />
                )}
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {contactLabel(c, "—")}
                </span>
                <Pill tone={CONSENT_TONE[value]}>{tConsent(value)}</Pill>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// Consentimientos
// ------------------------------------------------------------------

type ConsentRow = ConsentEvent & { contact: Pick<Contact, "name" | "phone" | "instagram_username"> | null };

export function ConsentsTable() {
  const t = useTranslations("Registros.consents");
  const { accountId } = useAuth();
  const [rows, setRows] = useState<ConsentRow[] | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    createClient()
      .from("consent_events")
      .select("*, contact:contacts(name, phone, instagram_username)")
      .eq("account_id", accountId)
      .order("created_at", { ascending: false })
      .limit(500)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) toast.error(t("loadError"));
        setRows((data as ConsentRow[]) ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, t]);

  if (rows === null) return <Loading />;
  if (rows.length === 0) return <Empty>{t("empty")}</Empty>;

  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card">
      {rows.map((e) => (
        <li key={e.id} className="space-y-1 p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            {e.channel && <ChannelIcon channel={e.channel} labelled={false} className="size-4" />}
            <span className="font-medium text-foreground">{contactLabel(e.contact, "—")}</span>
            <Pill tone={e.value === "yes" ? "green" : "red"}>{t(`actions.${e.action}`, { value: e.value })}</Pill>
            <span className="ml-auto text-xs text-muted-foreground">
              {format(new Date(e.created_at), "dd/MM/yyyy HH:mm")}
            </span>
          </div>
          {e.source_text && <p className="text-xs text-muted-foreground">«{e.source_text}»</p>}
          {e.privacy_version && (
            <p className="text-[11px] text-muted-foreground">
              {t("version", { version: e.privacy_version })}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------
// Errores
// ------------------------------------------------------------------

export function ErrorsTable() {
  const t = useTranslations("Registros.errors");
  const { accountId, user, canSendMessages } = useAuth();
  const [rows, setRows] = useState<AssistantError[] | null>(null);
  const [onlyOpen, setOnlyOpen] = useState(true);

  const load = useCallback(async () => {
    if (!accountId) return;
    let q = createClient()
      .from("assistant_errors")
      .select("*")
      .eq("account_id", accountId)
      .order("created_at", { ascending: false })
      .limit(300);
    if (onlyOpen) q = q.eq("status", "open");
    const { data, error } = await q;
    if (error) toast.error(t("loadError"));
    setRows((data as AssistantError[]) ?? []);
  }, [accountId, onlyOpen, t]);

  useEffect(() => {
    // Async fetch; state is set after the await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function markReviewed(e: AssistantError) {
    const { error } = await createClient()
      .from("assistant_errors")
      .update({ status: "reviewed", reviewed_at: new Date().toISOString(), reviewed_by: user?.id ?? null })
      .eq("id", e.id);
    if (error) {
      toast.error(t("updateError"));
      return;
    }
    void load();
  }

  if (rows === null) return <Loading />;

  return (
    <div className="space-y-4">
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} />
        {t("onlyOpen")}
      </label>
      {rows.length === 0 ? (
        <Empty>{onlyOpen ? t("emptyOpen") : t("empty")}</Empty>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {rows.map((e) => (
            <li key={e.id} className="space-y-1 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{e.kind}</span>
                <Pill tone={e.status === "open" ? "red" : "muted"}>{t(`status.${e.status}`)}</Pill>
                <span className="ml-auto text-xs text-muted-foreground">
                  {format(new Date(e.created_at), "dd/MM/yyyy HH:mm")}
                </span>
              </div>
              {e.detail && <p className="text-xs break-words text-muted-foreground">{e.detail}</p>}
              <div className="flex gap-3 text-xs">
                {e.conversation_id && (
                  <Link href={`/inbox?c=${e.conversation_id}`} className="text-primary hover:underline">
                    {t("openChat")}
                  </Link>
                )}
                {e.status === "open" && canSendMessages && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-xs"
                    onClick={() => markReviewed(e)}
                  >
                    <CheckCheck className="size-3" />
                    {t("markReviewed")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
