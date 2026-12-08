'use client';

import { useState } from 'react';
import { Building2, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/hooks/use-auth';

const MAX_NAME_LEN = 80; // same cap as PATCH /api/account

/**
 * Company name shown at the top of the sidebar. Stored as the account
 * name (PATCH /api/account, admin+); members see it read-only.
 */
export function CompanyNameCard() {
  const t = useTranslations('Settings.company');
  const { account, canEditSettings, refreshProfile } = useAuth();
  // null = untouched, so the field follows the loaded account name.
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!account) return null;
  const value = draft ?? account.name;
  const name = value.trim();
  const dirty = name !== account.name;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name || name.length > MAX_NAME_LEN) {
      toast.error(t('invalid', { max: MAX_NAME_LEN }));
      return;
    }
    setSaving(true);
    const res = await fetch('/api/account', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      const body = (await res?.json().catch(() => null)) as { error?: string } | null;
      toast.error(body?.error ?? t('saveFailed'));
      return;
    }
    await refreshProfile();
    setDraft(null);
    toast.success(t('saved'));
  }

  return (
    <Card className="mt-4 gap-3 px-5 py-4">
      <div className="flex items-center gap-2">
        <Building2 className="size-4 text-primary" />
        <span className="text-sm font-semibold text-foreground">{t('title')}</span>
      </div>
      <p className="text-xs text-muted-foreground">{t('description')}</p>
      {canEditSettings ? (
        <form onSubmit={save} className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={value}
            maxLength={MAX_NAME_LEN}
            aria-label={t('title')}
            placeholder={t('placeholder')}
            onChange={(e) => setDraft(e.target.value)}
            className="sm:max-w-sm"
          />
          <Button type="submit" disabled={saving || !dirty}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            {t('save')}
          </Button>
        </form>
      ) : (
        <div className="text-sm text-foreground">{account.name}</div>
      )}
    </Card>
  );
}
