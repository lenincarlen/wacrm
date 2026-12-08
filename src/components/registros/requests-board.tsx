"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { MessageSquare, Phone } from "lucide-react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "next-intl";

import { ChannelIcon } from "@/components/inbox/channel-icon";
import { useAuth } from "@/hooks/use-auth";
import { getDateLocale } from "@/i18n/date-locale";
import { formatRequestReference } from "@/lib/assistant/rates";
import { groupRequestsByStatus } from "@/lib/assistant/registros";
import {
  REQUEST_STATUSES,
  type AssistantRequest,
  type RequestStatus,
} from "@/lib/assistant/types";
import { createClient } from "@/lib/supabase/client";

import { Empty, Loading, Pill, PRIORITY_TONE, selectClass } from "./shared";

type Row = AssistantRequest & { contact: { name: string | null } | null };

export function RequestsBoard() {
  const t = useTranslations("Registros.requests");
  const dateLocale = getDateLocale(useLocale());
  const { accountId, canSendMessages } = useAuth();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [service, setService] = useState("");

  const load = useCallback(async () => {
    if (!accountId) return;
    const { data, error } = await createClient()
      .from("assistant_requests")
      .select("*, contact:contacts(name)")
      .eq("account_id", accountId)
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) toast.error(t("loadError"));
    setRows((data as Row[]) ?? []);
  }, [accountId, t]);

  useEffect(() => {
    // Async fetch; state is set after the await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const services = useMemo(
    () => [...new Set((rows ?? []).map((r) => r.service))].sort(),
    [rows],
  );
  const groups = useMemo(
    () =>
      groupRequestsByStatus(
        (rows ?? []).filter((r) => !service || r.service === service),
      ) as Record<RequestStatus, Row[]>,
    [rows, service],
  );

  async function move(row: Row, status: RequestStatus) {
    const patch = { status, closed_at: status === "done" ? new Date().toISOString() : null };
    setRows((prev) => prev?.map((r) => (r.id === row.id ? { ...r, ...patch } : r)) ?? null);
    const { error } = await createClient()
      .from("assistant_requests")
      .update(patch)
      .eq("id", row.id);
    if (error) {
      toast.error(t("updateError"));
      void load();
    }
  }

  if (rows === null) return <Loading />;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <select
          value={service}
          onChange={(e) => setService(e.target.value)}
          className={selectClass}
          aria-label={t("filterService")}
        >
          <option value="">{t("allServices")}</option>
          {services.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">
          {t("count", { count: rows.filter((r) => r.status !== "done").length })}
        </span>
      </div>

      {rows.length === 0 ? (
        <Empty>{t("empty")}</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {REQUEST_STATUSES.map((status) => (
            <section key={status} className="rounded-xl border border-border bg-card/50 p-3">
              <h3 className="mb-3 flex items-center justify-between text-sm font-semibold text-foreground">
                {t(`status.${status}`)}
                <span className="text-xs font-normal text-muted-foreground">
                  {groups[status].length}
                </span>
              </h3>
              <div className="space-y-2">
                {groups[status].map((r) => (
                  <article
                    key={r.id}
                    className="space-y-1.5 rounded-lg border border-border bg-card p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-muted-foreground">
                        {formatRequestReference(r.number)}
                      </span>
                      <Pill tone={PRIORITY_TONE[r.priority]}>{t(`priority.${r.priority}`)}</Pill>
                    </div>
                    <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                      {r.channel && (
                        <ChannelIcon channel={r.channel} labelled={false} className="size-3.5" />
                      )}
                      <span className="truncate">{r.contact?.name ?? t("unknownContact")}</span>
                    </div>
                    <div className="text-muted-foreground">{r.service}</div>
                    {r.summary && <p className="text-foreground/90">{r.summary}</p>}
                    {r.contact_preference === "call" && (
                      <div className="flex items-center gap-1 text-foreground">
                        <Phone className="size-3" />
                        {[r.call_phone, r.call_slot].filter(Boolean).join(" · ") || t("call")}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-muted-foreground">
                        {formatDistanceToNow(new Date(r.created_at), {
                          addSuffix: true,
                          locale: dateLocale,
                        })}
                      </span>
                      {r.conversation_id && (
                        <Link
                          href={`/inbox?c=${r.conversation_id}`}
                          className="inline-flex items-center gap-1 text-primary hover:underline"
                        >
                          <MessageSquare className="size-3" />
                          {t("openChat")}
                        </Link>
                      )}
                    </div>
                    <select
                      value={r.status}
                      disabled={!canSendMessages}
                      onChange={(e) => move(r, e.target.value as RequestStatus)}
                      className={`${selectClass} w-full`}
                      aria-label={t("moveTo")}
                    >
                      {REQUEST_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {t(`status.${s}`)}
                        </option>
                      ))}
                    </select>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
