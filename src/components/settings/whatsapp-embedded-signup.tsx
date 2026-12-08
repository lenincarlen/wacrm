"use client";

import { useEffect, useRef, useState } from "react";
import { Copy, Loader2 } from "lucide-react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { isFacebookOrigin, useFacebookSdk } from "@/hooks/use-facebook-sdk";
import { parseEmbeddedSignupMessage } from "@/lib/whatsapp/embedded-signup-message";

interface SignupConfig {
  enabled: boolean;
  appId?: string;
  configId?: string;
  graphVersion?: string;
}

const KNOWN_ERRORS = [
  "not_configured",
  "invalid_signup_payload",
  "code_exchange_failed",
] as const;

/** How long to wait for the popup's session info after login returns. */
const SESSION_WAIT_MS = 3000;

function FacebookGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 fill-current">
      <path d="M24 12.07C24 5.41 18.63 0 12 0S0 5.41 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07Z" />
    </svg>
  );
}

/**
 * "Connect with Facebook" for WhatsApp — Meta's Embedded Signup. The
 * customer logs in to Meta, picks or creates their business, WhatsApp
 * account and number in Meta's own popup; we receive a code plus the
 * WABA / number ids and the server finishes the connection.
 *
 * Renders nothing when the deploy isn't configured for it.
 */
export function WhatsAppEmbeddedSignup({
  onConnected,
}: {
  onConnected: () => void | Promise<void>;
}) {
  const t = useTranslations("Settings.whatsapp.embeddedSignup");
  const [config, setConfig] = useState<SignupConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState<string | null>(null);
  const session = useRef<{ phoneNumberId: string; wabaId: string } | null>(null);

  const { sdk, error: sdkError } = useFacebookSdk(
    config?.enabled ? (config.appId ?? null) : null,
    config?.graphVersion ?? "v21.0",
  );

  useEffect(() => {
    let cancelled = false;
    fetch("/api/whatsapp/embedded-signup")
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((c: SignupConfig) => !cancelled && setConfig(c))
      .catch(() => !cancelled && setConfig({ enabled: false }));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!isFacebookOrigin(event.origin)) return;
      const msg = parseEmbeddedSignupMessage(event.data);
      if (!msg) return;
      if (msg.kind === "finish") {
        session.current = { phoneNumberId: msg.phoneNumberId, wabaId: msg.wabaId };
      } else if (msg.kind === "error") {
        toast.error(msg.message ?? t("errors.generic"));
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [t]);

  if (!config?.enabled) return null;

  const insecure =
    typeof window !== "undefined" && window.location.protocol !== "https:";

  async function waitForSession() {
    const start = Date.now();
    while (!session.current && Date.now() - start < SESSION_WAIT_MS) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return session.current;
  }

  async function finish(code: string) {
    const ids = await waitForSession();
    if (!ids) {
      toast.error(t("errors.noNumber"));
      return;
    }
    const res = await fetch("/api/whatsapp/embedded-signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        phone_number_id: ids.phoneNumberId,
        waba_id: ids.wabaId,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
      const code = json.error;
      toast.error(
        typeof code === "string" && (KNOWN_ERRORS as readonly string[]).includes(code)
          ? t(`errors.${code}`)
          : typeof code === "string"
            ? code
            : t("errors.generic"),
      );
      if (json.saved) await onConnected();
      return;
    }
    toast.success(t("connected"));
    if (typeof json.registration_pin === "string") setPin(json.registration_pin);
    await onConnected();
  }

  function start() {
    if (!sdk || !config?.configId) return;
    session.current = null;
    setBusy(true);
    sdk.login(
      (response) => {
        const code = response.authResponse?.code;
        if (!code) {
          setBusy(false);
          return; // closed or cancelled — nothing to report
        }
        void finish(code).finally(() => setBusy(false));
      },
      {
        config_id: config.configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, featureType: "", sessionInfoVersion: "3" },
      },
    );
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
          {insecure && (
            <p className="text-xs text-amber-500">{t("httpsRequired")}</p>
          )}
          {sdkError && <p className="text-xs text-red-400">{t("sdkFailed")}</p>}
          <p className="text-xs text-muted-foreground">{t("manualHint")}</p>
        </CardContent>
      </Card>

      <Dialog open={pin !== null} onOpenChange={(open) => !open && setPin(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("pinTitle")}</DialogTitle>
            <DialogDescription>{t("pinDescription")}</DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-center gap-3 py-2">
            <code className="rounded-lg bg-muted px-4 py-2 text-2xl font-semibold tracking-[0.3em]">
              {pin}
            </code>
            <Button
              variant="outline"
              size="icon"
              aria-label={t("copyPin")}
              onClick={() => {
                if (pin) void navigator.clipboard.writeText(pin);
                toast.success(t("pinCopied"));
              }}
            >
              <Copy className="size-4" />
            </Button>
          </div>
          <DialogFooter>
            <Button onClick={() => setPin(null)}>{t("pinSaved")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
