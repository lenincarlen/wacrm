"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ChannelIcon } from "@/components/inbox/channel-icon";
import { useFacebookSdk } from "@/hooks/use-facebook-sdk";
import type { MetaSocialChannel } from "@/lib/channels/types";

export interface FacebookLoginConfig {
  enabled: boolean;
  appId?: string;
  configId?: string;
  graphVersion?: string;
}

interface PublicPage {
  id: string;
  name: string | null;
  instagram: { id: string; username: string | null } | null;
}

type ChoiceKey = `${MetaSocialChannel}:${string}`;

const KNOWN_ERRORS = [
  "not_configured",
  "invalid_code",
  "code_exchange_failed",
  "selection_expired",
  "already_connected_elsewhere",
  "no_instagram_account",
] as const;

function FacebookGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 fill-current">
      <path d="M24 12.07C24 5.41 18.63 0 12 0S0 5.41 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07Z" />
    </svg>
  );
}

/**
 * "Connect with Facebook" for Messenger / Instagram: Meta's login
 * popup, then a picker of the pages (and linked Instagram accounts)
 * the customer granted.
 */
export function FacebookPagesConnect({
  config,
  onConnected,
}: {
  config: FacebookLoginConfig;
  onConnected: () => void | Promise<void>;
}) {
  const t = useTranslations("Settings.channels.facebook");
  const tErrors = useTranslations("Settings.channels.errors");
  const tChannels = useTranslations("Channels");
  const { sdk, error: sdkError } = useFacebookSdk(
    config.enabled ? (config.appId ?? null) : null,
    config.graphVersion ?? "v21.0",
  );

  const [busy, setBusy] = useState(false);
  const [pages, setPages] = useState<PublicPage[] | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<ChoiceKey>>(new Set());
  const [connecting, setConnecting] = useState(false);

  const insecure =
    typeof window !== "undefined" && window.location.protocol !== "https:";

  function errorText(code: unknown): string {
    return typeof code === "string" &&
      (KNOWN_ERRORS as readonly string[]).includes(code)
      ? tErrors(code)
      : tErrors("generic");
  }

  async function loadPages(code: string) {
    const res = await fetch("/api/channels/facebook-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(errorText(json.error));
      return;
    }
    const list = (json.pages ?? []) as PublicPage[];
    if (list.length === 0) {
      toast.error(t("noPages"));
      return;
    }
    // Pre-select everything that can be connected.
    const all = new Set<ChoiceKey>();
    for (const p of list) {
      all.add(`messenger:${p.id}`);
      if (p.instagram) all.add(`instagram:${p.id}`);
    }
    setChosen(all);
    setSelection(json.selection);
    setPages(list);
  }

  function start() {
    if (!sdk || !config.configId) return;
    setBusy(true);
    sdk.login(
      (response) => {
        const code = response.authResponse?.code;
        if (!code) {
          setBusy(false);
          return;
        }
        void loadPages(code).finally(() => setBusy(false));
      },
      {
        config_id: config.configId,
        response_type: "code",
        override_default_response_type: true,
      },
    );
  }

  function toggle(key: ChoiceKey, on: boolean) {
    setChosen((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function connect() {
    if (!selection || chosen.size === 0) return;
    setConnecting(true);
    try {
      const choices = [...chosen].map((key) => {
        const [channel, pageId] = key.split(":") as [MetaSocialChannel, string];
        return { channel, page_id: pageId };
      });
      const res = await fetch("/api/channels/facebook-login/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selection, choices }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(errorText(json.error));
        if (json.error === "selection_expired") setPages(null);
        return;
      }
      const results = (json.results ?? []) as {
        ok: boolean;
        error?: string;
        subscribed?: boolean;
      }[];
      const ok = results.filter((r) => r.ok).length;
      const failed = results.filter((r) => !r.ok);
      if (ok > 0) toast.success(t("connectedCount", { count: ok }));
      for (const f of failed) toast.error(errorText(f.error));
      if (results.some((r) => r.ok && r.subscribed === false)) {
        toast.warning(t("notSubscribed"));
      }
      setPages(null);
      setSelection(null);
      await onConnected();
    } finally {
      setConnecting(false);
    }
  }

  return (
    <>
      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="text-foreground">{t("title")}</CardTitle>
          <CardDescription className="text-muted-foreground">
            {t("description")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Button
            onClick={start}
            disabled={!sdk || busy || insecure}
            className="bg-[#1877F2] text-white hover:bg-[#166FE5]"
          >
            {busy || (!sdk && !sdkError && !insecure) ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <FacebookGlyph />
            )}
            {t("button")}
          </Button>
          {insecure && <p className="text-xs text-amber-500">{t("httpsRequired")}</p>}
          {sdkError && <p className="text-xs text-red-400">{t("sdkFailed")}</p>}
        </CardContent>
      </Card>

      <Dialog open={pages !== null} onOpenChange={(open) => !open && setPages(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("pickTitle")}</DialogTitle>
            <DialogDescription>{t("pickDescription")}</DialogDescription>
          </DialogHeader>
          <ul className="max-h-[50vh] space-y-3 overflow-y-auto">
            {(pages ?? []).map((p) => (
              <li key={p.id} className="rounded-lg border border-border p-3">
                <div className="mb-2 text-sm font-medium text-foreground">
                  {p.name ?? p.id}
                </div>
                <div className="space-y-2">
                  {(["messenger", "instagram"] as const).map((ch) => {
                    const key: ChoiceKey = `${ch}:${p.id}`;
                    const available = ch === "messenger" || p.instagram !== null;
                    const id = `fb-choice-${ch}-${p.id}`;
                    return (
                      <label
                        key={ch}
                        htmlFor={id}
                        className="flex items-center gap-2 text-sm text-muted-foreground"
                      >
                        <Checkbox
                          id={id}
                          disabled={!available}
                          checked={available && chosen.has(key)}
                          onCheckedChange={(v) => toggle(key, v === true)}
                        />
                        <ChannelIcon channel={ch} labelled={false} className="size-4" />
                        <span>
                          {tChannels(ch)}
                          {ch === "instagram" &&
                            (p.instagram
                              ? p.instagram.username
                                ? ` · @${p.instagram.username}`
                                : ""
                              : ` · ${t("noInstagram")}`)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPages(null)}>
              {t("cancel")}
            </Button>
            <Button onClick={connect} disabled={connecting || chosen.size === 0}>
              {connecting && <Loader2 className="size-4 animate-spin" />}
              {t("connectSelected")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
