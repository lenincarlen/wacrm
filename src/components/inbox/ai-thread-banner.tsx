"use client";

import { useState, useEffect, useCallback } from "react";
import { Sparkles, Hand, Undo2, Loader2, Clock } from "lucide-react";
import { botMode } from "@/lib/assistant/bot-mode";
import type { BotMode } from "@/lib/assistant/types";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useAuth } from "@/hooks/use-auth";
import { fetchAiAccountStatus } from "@/lib/ai/account-status-cache";

interface AiThreadBannerProps {
  conversationId: string;
  /** `conversations.ai_autoreply_disabled` — bot paused on this thread. */
  disabled: boolean;
  /** `conversations.bot_paused_until` — temporary human mode (064). */
  pausedUntil?: string | null;
  /** `conversations.ai_handoff_summary` — note the bot left on handoff. */
  handoffSummary?: string | null;
  /** Current assignee; when a human owns the thread the bot won't run,
   *  so the "AI active" banner is suppressed. */
  assignedAgentId?: string | null;
  /** The acting agent — "Take over" assigns the thread to them. */
  currentUserId?: string | null;
  /** Called after a successful toggle so the parent can patch its local
   *  conversation state (the realtime UPDATE also arrives, but this keeps
   *  the banner instant). */
  onChange?: (patch: {
    ai_autoreply_disabled: boolean;
    bot_paused_until?: string | null;
    assigned_agent_id?: string | null;
  }) => void;
}

/**
 * Inbox banner that surfaces + controls the AI auto-reply bot per
 * conversation:
 *   - bot active here → "AI is replying automatically" + [Take over]
 *   - bot paused here → the handoff note (if any) + [Resume AI]
 * Renders nothing when the account has no auto-reply configured, or when
 * the bot is active but a human already owns the thread (nothing to do).
 */
export function AiThreadBanner({
  conversationId,
  disabled,
  pausedUntil = null,
  handoffSummary,
  assignedAgentId,
  currentUserId,
  onChange,
}: AiThreadBannerProps) {
  const t = useTranslations("Inbox.aiBanner");
  const { accountId } = useAuth();
  const [autoReplyOn, setAutoReplyOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  // Optimistic local mirror of the bot state so the banner flips
  // instantly on click; re-seeds whenever the thread (or its server
  // state via realtime) changes.
  const [state, setState] = useState({ disabled, pausedUntil });
  useEffect(
    () => setState({ disabled, pausedUntil }),
    [conversationId, disabled, pausedUntil],
  );
  const mode = botMode({
    ai_autoreply_disabled: state.disabled,
    bot_paused_until: state.pausedUntil,
  });

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    fetchAiAccountStatus(accountId).then((s) => alive && setAutoReplyOn(s.autoReplyOn));
    return () => {
      alive = false;
    };
  }, [accountId]);

  const setMode = useCallback(
    async (next: BotMode) => {
      setBusy(true);
      try {
        const res = await fetch(`/api/ai/autoreply/${conversationId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // Taking over (fixed) also assigns the thread to the acting agent.
          body: JSON.stringify({ mode: next, assign_to_me: next === "human_fixed" }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(j?.error ?? t("updateError"));
          return;
        }
        const patch = {
          ai_autoreply_disabled: next === "human_fixed",
          bot_paused_until:
            typeof j?.bot_paused_until === "string" ? j.bot_paused_until : null,
        };
        setState({ disabled: patch.ai_autoreply_disabled, pausedUntil: patch.bot_paused_until });
        onChange?.({
          ...patch,
          // Take over assigns to the acting agent; resume releases the
          // assignment. The realtime UPDATE reconciles the exact value.
          ...(next === "human_fixed"
            ? currentUserId
              ? { assigned_agent_id: currentUserId }
              : {}
            : next === "bot"
              ? { assigned_agent_id: null }
              : {}),
        });
        toast.success(
          next === "bot" ? t("resumed") : next === "human" ? t("pausedToast") : t("tookOver"),
        );
      } catch {
        toast.error(t("networkError"));
      } finally {
        setBusy(false);
      }
    },
    [conversationId, currentUserId, onChange, t],
  );

  // Account has no auto-reply → nothing to show. (Still loading → nothing.)
  if (!autoReplyOn) return null;

  // Paused for a while (a person replied, or someone paused it).
  if (mode === "human") {
    const until = new Date(state.pausedUntil!);
    return (
      <Banner tone="muted">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
          <span className="truncate font-medium text-foreground">
            {t("pausedUntil", {
              time: until.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            })}
          </span>
        </div>
        <BannerButton onClick={() => setMode("human_fixed")} busy={busy} icon={Hand}>
          {t("takeOver")}
        </BannerButton>
        <BannerButton onClick={() => setMode("bot")} busy={busy} icon={Undo2}>
          {t("resume")}
        </BannerButton>
      </Banner>
    );
  }

  // Paused until resumed (a human took over, or the model handed off).
  if (mode === "human_fixed") {
    return (
      <Banner tone="muted">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{t("pausedTitle")}</p>
          {handoffSummary && (
            <p className="truncate text-muted-foreground" title={handoffSummary}>
              {handoffSummary}
            </p>
          )}
        </div>
        <BannerButton onClick={() => setMode("bot")} busy={busy} icon={Undo2}>
          {t("resume")}
        </BannerButton>
      </Banner>
    );
  }

  // Active, but a human already owns it → the bot won't fire; no banner.
  if (assignedAgentId) return null;

  // Active on this thread.
  return (
    <Banner tone="primary">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Sparkles className="h-3.5 w-3.5 flex-shrink-0 text-primary" />
        <span className="truncate font-medium text-foreground">
          {t("activeText")}
        </span>
      </div>
      <BannerButton onClick={() => setMode("human")} busy={busy} icon={Clock}>
        {t("pause")}
      </BannerButton>
      <BannerButton onClick={() => setMode("human_fixed")} busy={busy} icon={Hand}>
        {t("takeOver")}
      </BannerButton>
    </Banner>
  );
}

function Banner({
  tone,
  children,
}: {
  tone: "primary" | "muted";
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 border-b px-3 py-2 text-xs sm:px-4",
        tone === "primary"
          ? "border-primary/20 bg-primary/5"
          : "border-border bg-muted/40",
      )}
    >
      {children}
    </div>
  );
}

function BannerButton({
  onClick,
  busy,
  icon: Icon,
  children,
}: {
  onClick: () => void;
  busy: boolean;
  icon: typeof Hand;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="inline-flex flex-shrink-0 items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-60"
    >
      {busy ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <Icon className="h-3 w-3" />
      )}
      {children}
    </button>
  );
}
