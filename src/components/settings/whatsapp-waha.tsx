'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, Loader2, QrCode, RotateCcw, Unlink } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';

type Phase = 'not_configured' | 'unreachable' | 'stopped' | 'starting' | 'qr' | 'connected' | 'failed';

interface WahaStatus {
  missing_env: string[];
  active: boolean;
  state: { phase: Phase; status: string | null; phone: string | null; name: string | null };
  qr: string | null;
}

/**
 * WhatsApp linked by QR through WAHA: shows the QR while WhatsApp asks
 * for it, the linked number once connected, and lets an admin unlink.
 */
export function WhatsAppWaha({
  canEdit,
  onChanged,
}: {
  canEdit: boolean;
  onChanged?: () => void | Promise<void>;
}) {
  const t = useTranslations('Settings.whatsappWaha');
  const [status, setStatus] = useState<WahaStatus | null>(null);
  const [busy, setBusy] = useState<'start' | 'logout' | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp/waha/session', { cache: 'no-store' });
      if (res.ok) setStatus((await res.json()) as WahaStatus);
    } catch {
      // next poll retries
    }
  }, []);

  const phase = status?.state.phase;
  const active = !!status?.active;

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const fast = active && (phase === 'qr' || phase === 'starting');
    const id = setInterval(() => void load(), fast ? 3_000 : 15_000);
    return () => clearInterval(id);
  }, [active, phase, load]);

  async function act(action: 'start' | 'logout') {
    setBusy(action);
    try {
      const res = await fetch('/api/whatsapp/waha/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string; missing_env?: string[] };
      if (!res.ok) {
        if (data.error === 'missing_env') toast.error(t('missingEnv', { vars: (data.missing_env ?? []).join(', ') }));
        else toast.error(t('startError', { message: data.message ?? data.error ?? String(res.status) }));
        return;
      }
      if (action === 'logout') toast.success(t('logoutDone'));
      await load();
      await onChanged?.();
    } finally {
      setBusy(null);
    }
  }

  const missing = status?.missing_env ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <QrCode className="size-5" />
          {t('title')}
          {active && phase === 'connected' && (
            <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-500">
              <CheckCircle2 className="size-3.5" />
              {t('connected')}
            </span>
          )}
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Alert className="border-amber-600/40 bg-amber-500/10">
          <AlertTriangle className="size-4 text-amber-500" />
          <AlertDescription className="text-sm">{t('risk')}</AlertDescription>
        </Alert>

        {!status && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('loading')}
          </p>
        )}

        {status && missing.length > 0 && (
          <p className="text-sm text-destructive">{t('missingEnv', { vars: missing.join(', ') })}</p>
        )}

        {status && missing.length === 0 && phase === 'unreachable' && (
          <p className="text-sm text-destructive">{t('unreachable')}</p>
        )}

        {status && missing.length === 0 && !active && (
          <div className="space-y-2">
            <Button onClick={() => void act('start')} disabled={!canEdit || busy !== null}>
              {busy === 'start' ? <Loader2 className="size-4 animate-spin" /> : <QrCode className="size-4" />}
              {busy === 'start' ? t('activating') : t('activate')}
            </Button>
            <p className="text-xs text-muted-foreground">{t('replacesMeta')}</p>
          </div>
        )}

        {active && phase === 'starting' && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('starting')}
          </p>
        )}

        {active && phase === 'qr' && (
          <div className="space-y-3">
            <p className="text-sm font-medium text-foreground">{t('scanTitle')}</p>
            <p className="text-sm text-muted-foreground">{t('scanSteps')}</p>
            {status?.qr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={status.qr} alt={t('scanTitle')} className="size-64 rounded-lg bg-white p-2" />
            ) : (
              <Loader2 className="size-6 animate-spin text-muted-foreground" />
            )}
          </div>
        )}

        {active && phase === 'connected' && (
          <p className="text-sm text-foreground">
            {t('connectedAs', { phone: status?.state.phone ? `+${status.state.phone}` : '—' })}
            {status?.state.name ? ` · ${status.state.name}` : ''}
          </p>
        )}

        {active && phase === 'failed' && <p className="text-sm text-destructive">{t('failed')}</p>}
        {active && phase === 'stopped' && <p className="text-sm text-muted-foreground">{t('stopped')}</p>}

        {active && canEdit && (
          <div className="flex flex-wrap gap-2">
            {(phase === 'stopped' || phase === 'failed') && (
              <Button variant="outline" onClick={() => void act('start')} disabled={busy !== null}>
                {busy === 'start' ? <Loader2 className="size-4 animate-spin" /> : <RotateCcw className="size-4" />}
                {t('restart')}
              </Button>
            )}
            {phase !== 'stopped' && (
              <Button variant="outline" onClick={() => void act('logout')} disabled={busy !== null}>
                {busy === 'logout' ? <Loader2 className="size-4 animate-spin" /> : <Unlink className="size-4" />}
                {t('logout')}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
