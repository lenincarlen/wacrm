"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Eye, EyeOff, MessageSquare } from "lucide-react";

// `useSearchParams` opts the component out of static prerendering
// unless it sits under a Suspense boundary. We split the form into
// a child component so the outer page can prerender the chrome
// (background, brand panel) while the form hydrates with the query
// string on the client.
export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageInner />
    </Suspense>
  );
}

function LoginPageInner() {
  const searchParams = useSearchParams();
  // Forwarded from `/join/<token>` when the visitor already has an
  // account. After a successful sign-in we send them to the join
  // page to accept rather than to /dashboard.
  const inviteToken = searchParams.get("invite");
  const t = useTranslations("LoginPage");
  // Set by /auth/callback when an emailed link (confirmation, password
  // reset) could not be turned into a session — see src/lib/auth/callback.ts.
  const linkError = searchParams.get("error");
  const linkErrorMessage =
    linkError === "link_expired"
      ? t("linkExpired")
      : linkError === "link_invalid"
        ? t("linkInvalid")
        : null;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const supabase = createClient();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    // Full-page navigation (not router.push) so the browser issues a
    // fresh top-level request that carries the just-written Supabase
    // auth cookies to the middleware gating /dashboard. A soft
    // client-side navigation can reach the protected route before the
    // server observes the new session, so the middleware bounces it
    // back to /login — which looks like the page "just refreshing"
    // instead of signing in (issue #365). Mirrors the deliberate full
    // reload the invite-accept flow already uses in join/[token].
    const destination = inviteToken
      ? `/join/${encodeURIComponent(inviteToken)}`
      : "/dashboard";
    window.location.href = destination;
  };

  const inputClass =
    "h-12 border-border bg-background text-base text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20";

  return (
    <div className="flex min-h-screen bg-muted/40">
      {/* Form column */}
      <div className="flex w-full flex-col justify-center px-6 py-12 sm:px-12 lg:w-1/2 lg:px-20">
        <div className="mx-auto w-full max-w-md">
          <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
            {inviteToken ? t("titleAccept") : t("signIn")}
          </h1>
          <p className="mt-3 text-muted-foreground">
            {inviteToken ? t("descAccept") : t("descWelcome")}
          </p>

          <form onSubmit={handleLogin} className="mt-10 flex flex-col gap-6">
            {linkErrorMessage && !error && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
                {linkErrorMessage}
              </div>
            )}
            {error && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400">
                {error}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Label htmlFor="email" className="text-base font-medium text-foreground">
                {t("emailLabel")}
                <span className="text-red-500" aria-hidden="true">*</span>
              </Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                placeholder={t("emailPlaceholder")}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className={inputClass}
              />
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="password" className="text-base font-medium text-foreground">
                {t("passwordLabel")}
                <span className="text-red-500" aria-hidden="true">*</span>
              </Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder={t("passwordPlaceholder")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className={`${inputClass} pr-12`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? t("hidePassword") : t("showPassword")}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                </button>
              </div>
              {/* Below the input so Tab goes email -> password -> link. */}
              <Link
                href="/forgot-password"
                className="self-end text-sm text-muted-foreground hover:text-foreground"
              >
                {t("forgotPassword")}
              </Link>
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="h-14 w-full rounded-xl bg-primary text-lg font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {loading ? t("signingIn") : t("signIn")}
            </Button>
          </form>

          <p className="mt-8 text-center text-sm text-muted-foreground">
            {t("noAccount")}{" "}
            <Link
              href={
                inviteToken
                  ? `/signup?invite=${encodeURIComponent(inviteToken)}`
                  : "/signup"
              }
              className="font-medium text-primary hover:text-primary/80"
            >
              {t("createAccount")}
            </Link>
          </p>
        </div>
      </div>

      {/* Brand column, hidden on small screens. */}
      <div
        aria-hidden="true"
        className="relative hidden overflow-hidden bg-gradient-to-br from-primary via-primary/85 to-primary/60 lg:flex lg:w-1/2 lg:flex-col lg:items-center lg:justify-center lg:px-16"
      >
        <div className="pointer-events-none absolute -bottom-32 -right-32 h-[28rem] w-[28rem] rounded-full bg-white/10 blur-3xl" />
        <div className="pointer-events-none absolute -left-24 -top-24 h-80 w-80 rounded-full bg-black/10 blur-3xl" />

        <div className="relative max-w-xl text-center text-primary-foreground">
          <h2 className="text-5xl font-semibold leading-tight tracking-tight">
            {t("heroTitle")}{" "}
            <span className="text-primary-foreground/70">{t("heroHighlight")}</span>
          </h2>
          <p className="mt-6 text-lg text-primary-foreground/85">
            {t("heroSubtitle")}
          </p>
        </div>

        <div className="relative mt-16 flex items-center gap-10">
          <div className="flex flex-col gap-6">
            {[
              { name: "WhatsApp", dot: "bg-green-400" },
              { name: "Messenger", dot: "bg-sky-400" },
              { name: "Instagram", dot: "bg-pink-400" },
            ].map((c) => (
              <div
                key={c.name}
                className="flex items-center gap-3 rounded-full border border-white/20 bg-white/15 px-5 py-2.5 text-lg text-primary-foreground backdrop-blur-sm"
              >
                <span className={`h-3 w-3 rounded-full ${c.dot}`} />
                {c.name}
              </div>
            ))}
          </div>
          <div className="h-px w-16 bg-white/40" />
          <div className="flex h-36 w-36 items-center justify-center rounded-full bg-white/20 shadow-2xl ring-1 ring-white/30 backdrop-blur-sm">
            <MessageSquare className="h-16 w-16 text-primary-foreground" />
          </div>
        </div>
      </div>
    </div>
  );
}
