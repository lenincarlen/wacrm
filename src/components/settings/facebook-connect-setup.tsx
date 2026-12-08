"use client";

import { CheckCircle2, CircleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function FacebookGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 fill-current">
      <path d="M24 12.07C24 5.41 18.63 0 12 0S0 5.41 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07Z" />
    </svg>
  );
}

/**
 * "Connect with Facebook" while this deploy isn't set up for it yet:
 * the same button, disabled, with the checklist of what is missing
 * (setting names only, never values) and a pointer to the guide.
 */
export function FacebookConnectSetup({
  title,
  description,
  missing,
  configIdName,
}: {
  title: string;
  description: string;
  /** Setting names the server reported as missing. */
  missing: string[];
  /** META_WA_SIGNUP_CONFIG_ID or META_PAGES_LOGIN_CONFIG_ID. */
  configIdName: string;
}) {
  const t = useTranslations("Settings.facebookSetup");
  const https = typeof window === "undefined" || window.location.protocol === "https:";
  const items = [
    { ok: !missing.includes("META_APP_ID") && !missing.includes("META_APP_SECRET"), label: t("app"), names: "META_APP_ID, META_APP_SECRET" },
    { ok: !missing.includes(configIdName), label: t("loginConfig"), names: configIdName },
    { ok: https, label: t("https"), names: null },
  ];

  return (
    <Card className="border-border bg-card">
      <CardHeader>
        <CardTitle className="text-foreground">{title}</CardTitle>
        <CardDescription className="text-muted-foreground">{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Button disabled className="bg-[#1877F2] text-white hover:bg-[#166FE5]">
          <FacebookGlyph />
          {t("button")}
        </Button>
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
          <p className="font-medium text-foreground">{t("pendingTitle")}</p>
          <ul className="mt-2 space-y-1.5">
            {items.map((item) => (
              <li key={item.label} className="flex items-start gap-2">
                {item.ok ? (
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />
                ) : (
                  <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />
                )}
                <span className="text-muted-foreground">
                  {item.label}
                  {item.names && !item.ok && (
                    <code className="ml-1 rounded bg-muted px-1 py-0.5 text-[11px]">{item.names}</code>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">{t("guide")}</p>
        </div>
      </CardContent>
    </Card>
  );
}
