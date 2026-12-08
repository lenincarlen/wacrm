"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Loader2, Unplug } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ChannelIcon } from "@/components/inbox/channel-icon";
import { useAuth } from "@/hooks/use-auth";
import type { MetaSocialChannel } from "@/lib/channels/types";
import { cn } from "@/lib/utils";

import { SettingsPanelHead } from "./settings-panel-head";
import {
  FacebookPagesConnect,
  type FacebookLoginConfig,
} from "./facebook-pages-connect";
import { FacebookConnectSetup } from "./facebook-connect-setup";

interface Connection {
  id: string;
  channel: MetaSocialChannel;
  page_id: string;
  page_name: string | null;
  instagram_account_id: string | null;
  instagram_username: string | null;
  status: "connected" | "disconnected";
}

const KNOWN_ERRORS = [
  "invalid_channel",
  "invalid_page_id",
  "missing_token",
  "invalid_token",
  "no_instagram_account",
  "already_connected_elsewhere",
] as const;

/**
 * Settings → Messenger & Instagram. Manual connection with a page id
 * and page access token; the guided "Connect with Facebook" button
 * replaces the form in a later phase.
 */
export function ChannelsConfig() {
  const t = useTranslations("Settings.channels");
  const tFb = useTranslations("Settings.channels.facebook");
  const tChannels = useTranslations("Channels");
  const { canEditSettings } = useAuth();

  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [channel, setChannel] = useState<MetaSocialChannel>("messenger");
  const [pageId, setPageId] = useState("");
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [fbConfig, setFbConfig] = useState<FacebookLoginConfig | null>(null);
  const [showManual, setShowManual] = useState(false);

  const webhookUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/meta/webhook`
      : "";

  const load = useCallback(async () => {
    const res = await fetch("/api/channels/connections");
    const json = await res.json().catch(() => ({}));
    setConnections(res.ok ? (json.connections ?? []) : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!canEditSettings) return;
    let cancelled = false;
    fetch("/api/channels/facebook-login")
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((c: FacebookLoginConfig) => !cancelled && setFbConfig(c))
      .catch(() => !cancelled && setFbConfig({ enabled: false }));
    return () => {
      cancelled = true;
    };
  }, [canEditSettings]);

  const fbEnabled = fbConfig?.enabled === true;

  function errorText(code: unknown): string {
    return typeof code === "string" &&
      (KNOWN_ERRORS as readonly string[]).includes(code)
      ? t(`errors.${code}`)
      : t("errors.generic");
  }

  async function handleConnect(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/channels/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel,
          page_id: pageId,
          access_token: token,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(errorText(json.error));
        return;
      }
      setToken("");
      setPageId("");
      if (json.subscribed) {
        toast.success(t("connected", { channel: tChannels(channel) }));
      } else {
        toast.warning(t("connectedNotSubscribed"));
      }
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function handleDisconnect(id: string) {
    setRemovingId(id);
    try {
      const res = await fetch(`/api/channels/connections/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        toast.error(t("errors.generic"));
        return;
      }
      toast.success(t("disconnected"));
      await load();
    } finally {
      setRemovingId(null);
      setConfirmingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <SettingsPanelHead title={t("title")} description={t("description")} />

      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="text-foreground">{t("connectedTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          {connections === null ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : connections.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("none")}</p>
          ) : (
            <ul className="divide-y divide-border">
              {connections.map((c) => (
                <li key={c.id} className="flex items-center gap-3 py-3">
                  <ChannelIcon channel={c.channel} className="size-5" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">
                      {c.channel === "instagram" && c.instagram_username
                        ? `@${c.instagram_username}`
                        : (c.page_name ?? c.page_id)}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {tChannels(c.channel)} ·{" "}
                      {c.channel === "instagram"
                        ? t("viaPage", { page: c.page_name ?? c.page_id })
                        : t("pageId", { id: c.page_id })}
                    </div>
                  </div>
                  {canEditSettings &&
                    (confirmingId === c.id ? (
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={removingId === c.id}
                          onClick={() => handleDisconnect(c.id)}
                        >
                          {removingId === c.id && (
                            <Loader2 className="mr-1 size-3 animate-spin" />
                          )}
                          {t("confirmDisconnect")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmingId(null)}
                        >
                          {t("cancel")}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground"
                        onClick={() => setConfirmingId(c.id)}
                      >
                        <Unplug className="mr-1 size-3.5" />
                        {t("disconnect")}
                      </Button>
                    ))}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {canEditSettings && fbEnabled && fbConfig && (
        <FacebookPagesConnect config={fbConfig} onConnected={load} />
      )}

      {canEditSettings && fbConfig && !fbEnabled && fbConfig.missing && (
        <FacebookConnectSetup
          title={tFb("title")}
          description={tFb("description")}
          missing={fbConfig.missing}
          configIdName="META_PAGES_LOGIN_CONFIG_ID"
        />
      )}

      {canEditSettings && fbConfig && !showManual && (
        <Button
          variant="link"
          className="h-auto p-0 text-xs text-muted-foreground"
          onClick={() => setShowManual(true)}
        >
          {t("showManual")}
        </Button>
      )}

      {canEditSettings && showManual && (
        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-foreground">{t("connectTitle")}</CardTitle>
            <CardDescription className="text-muted-foreground">
              {t("connectDesc")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleConnect} className="space-y-4">
              <div className="space-y-2">
                <Label>{t("channel")}</Label>
                <div className="flex gap-2">
                  {(["messenger", "instagram"] as const).map((ch) => (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => setChannel(ch)}
                      aria-pressed={channel === ch}
                      className={cn(
                        "flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors",
                        channel === ch
                          ? "border-primary bg-primary-soft text-foreground"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <ChannelIcon channel={ch} labelled={false} className="size-4" />
                      {tChannels(ch)}
                    </button>
                  ))}
                </div>
                {channel === "instagram" && (
                  <p className="text-xs text-muted-foreground">{t("instagramHint")}</p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="channel-page-id">{t("pageIdLabel")}</Label>
                <Input
                  id="channel-page-id"
                  inputMode="numeric"
                  autoComplete="off"
                  value={pageId}
                  onChange={(e) => setPageId(e.target.value)}
                  placeholder="1234567890"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="channel-token">{t("tokenLabel")}</Label>
                <Input
                  id="channel-token"
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t("tokenHint")}</p>
              </div>
              <Button type="submit" disabled={saving || !pageId.trim() || !token.trim()}>
                {saving && <Loader2 className="mr-1 size-4 animate-spin" />}
                {t("connect")}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="text-foreground">{t("webhookTitle")}</CardTitle>
          <CardDescription className="text-muted-foreground">
            {t("webhookDesc")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label className="text-muted-foreground">{t("webhookUrl")}</Label>
          <div className="flex gap-2">
            <Input
              readOnly
              value={webhookUrl}
              className="border-border bg-muted font-mono text-sm text-muted-foreground"
            />
            <Button
              variant="outline"
              size="icon"
              aria-label={t("copy")}
              onClick={() => {
                void navigator.clipboard.writeText(webhookUrl);
                toast.success(t("copied"));
              }}
              className="shrink-0"
            >
              <Copy className="size-4" />
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
