'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Image from 'next/image';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { CheckCircle2, Hash, ImageIcon, Loader2, LogOut, QrCode } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

// ============================================================
// Linking a "só fotos" connection (Fases 2b e 2c, migration 102).
//
// One panel for the three places that link one: Settings › WhatsApp
// (the CRM's own number), the connect link without login, and the
// agency's lookup number. `endpoint` answers GET (state), POST
// ({ phone? } → start pairing) and, where unlinking is allowed, DELETE.
//
// Two ways to pair, as on WhatsApp Web: a QR code, or an 8-digit code
// typed on the phone — the only way when this page is open on that
// same phone.
// ============================================================

interface LeitorState {
  available: boolean;
  configured: boolean;
  status: string;
  connected: boolean;
  qrcode: string | null;
  paircode: string | null;
  phone: string | null;
  profileName: string | null;
  /** Only from the connect link: the CRM is on the official API in coexistence. */
  eligible?: boolean;
}

const POLL_MS = 2500;
const POLL_TIMEOUT_MS = 2 * 60 * 1000;

export function LeitorFotosPanel({
  endpoint,
  canManage,
  allowDisconnect = true,
  title,
  description,
  onChange,
  className,
  children,
}: {
  endpoint: string;
  canManage: boolean;
  allowDisconnect?: boolean;
  title?: string;
  description?: ReactNode;
  /** After linking or unlinking. */
  onChange?: (connected: boolean) => void;
  className?: string;
  /** Extra content under the state (e.g. the agency's test). */
  children?: ReactNode;
}) {
  const t = useTranslations('Fotos.leitor');
  const [state, setState] = useState<LeitorState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<'qr' | 'code' | null>(null);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState<'connect' | 'disconnect' | null>(null);
  const [polling, setPolling] = useState(false);
  const startedAt = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(endpoint, { cache: 'no-store' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setState(json as LeitorState);
      setLoadError(null);
      return json as LeitorState;
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '');
      return null;
    }
  }, [endpoint]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!polling) return;
    const id = setInterval(async () => {
      const s = await refresh();
      if (s?.connected) {
        setPolling(false);
        setMode(null);
        toast.success(t('connectedToast'));
        onChange?.(true);
        return;
      }
      if (Date.now() - startedAt.current > POLL_TIMEOUT_MS) {
        setPolling(false);
        toast.error(t('timeout'));
      }
    }, POLL_MS);
    return () => clearInterval(id);
  }, [polling, refresh, onChange, t]);

  const start = async (how: 'qr' | 'code') => {
    const digits = phone.replace(/\D/g, '');
    if (how === 'code' && (digits.length < 10 || digits.length > 15)) {
      toast.error(t('phoneInvalid'));
      return;
    }
    setBusy('connect');
    setMode(how);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(how === 'code' ? { phone: digits } : {}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? '');
      startedAt.current = Date.now();
      setPolling(true);
      void refresh();
    } catch (err) {
      setMode(null);
      toast.error(t('failed', { message: err instanceof Error ? err.message : '' }));
    } finally {
      setBusy(null);
    }
  };

  const unlink = async () => {
    if (!window.confirm(t('disconnectConfirm'))) return;
    setBusy('disconnect');
    try {
      const res = await fetch(endpoint, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? '');
      toast.success(t('disconnected'));
      setPolling(false);
      await refresh();
      onChange?.(false);
    } catch (err) {
      toast.error(t('failed', { message: err instanceof Error ? err.message : '' }));
    } finally {
      setBusy(null);
    }
  };

  const connected = state?.connected === true;
  const unavailable = state !== null && !state.available;
  const notEligible = state?.eligible === false;

  return (
    <div className={cn('space-y-3 rounded-xl border border-border bg-card p-4 text-left', className)}>
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-full',
            connected ? 'bg-emerald-500/10 text-emerald-600' : 'bg-primary/10 text-primary',
          )}
        >
          {connected ? <CheckCircle2 className="size-4" /> : <ImageIcon className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">{title ?? t('title')}</p>
          <p className="text-xs text-muted-foreground">
            {connected
              ? [t('on'), state?.phone && `+${state.phone}`].filter(Boolean).join(' · ')
              : (description ?? t('description'))}
          </p>
        </div>
        {connected && canManage && allowDisconnect && (
          <Button variant="ghost" size="sm" onClick={unlink} disabled={busy !== null}>
            {busy === 'disconnect' ? <Loader2 className="size-4 animate-spin" /> : <LogOut className="size-4" />}
            {t('disconnect')}
          </Button>
        )}
      </div>

      {state === null && !loadError && (
        <div className="flex justify-center py-2">
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        </div>
      )}
      {loadError && <p className="text-xs text-destructive">{loadError}</p>}
      {unavailable && <p className="text-xs text-muted-foreground">{t('unavailable')}</p>}
      {notEligible && !connected && <p className="text-xs text-muted-foreground">{t('notEligible')}</p>}

      {state && !connected && !unavailable && !notEligible && canManage && (
        <div className="motion-enter space-y-3">
          <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
            <li>{t('how1')}</li>
            <li>{t('how2')}</li>
            <li>{t('how3')}</li>
          </ul>

          {!polling && (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button onClick={() => start('qr')} disabled={busy !== null} className="sm:flex-1">
                {busy === 'connect' && mode === 'qr' ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <QrCode className="size-4" />
                )}
                {t('qr')}
              </Button>
              <Button
                variant="outline"
                onClick={() => setMode(mode === 'code' ? null : 'code')}
                disabled={busy !== null}
                className="sm:flex-1"
              >
                <Hash className="size-4" />
                {t('code')}
              </Button>
            </div>
          )}

          {mode === 'code' && !polling && (
            <div className="motion-enter flex flex-col gap-2 sm:flex-row">
              <Input
                inputMode="tel"
                autoComplete="tel"
                placeholder={t('phonePlaceholder')}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                aria-label={t('phoneLabel')}
              />
              <Button onClick={() => start('code')} disabled={busy !== null} className="shrink-0">
                {busy === 'connect' ? <Loader2 className="size-4 animate-spin" /> : null}
                {t('codeGo')}
              </Button>
            </div>
          )}

          {polling && (
            <div className="motion-enter flex flex-col items-center gap-3 border-t border-border pt-3">
              {mode === 'code' ? (
                state.paircode ? (
                  <p className="font-mono text-2xl tracking-[0.3em] text-foreground">{state.paircode}</p>
                ) : (
                  <Loader2 className="size-6 animate-spin text-muted-foreground" />
                )
              ) : state.qrcode ? (
                <Image
                  src={state.qrcode}
                  alt={t('qr')}
                  width={220}
                  height={220}
                  unoptimized
                  className="rounded-lg bg-white p-2"
                />
              ) : (
                <div className="flex size-[220px] items-center justify-center rounded-lg border border-dashed border-border">
                  <Loader2 className="size-6 animate-spin text-muted-foreground" />
                </div>
              )}
              <p className="text-center text-xs text-muted-foreground">
                {mode === 'code' ? t('codeSteps') : t('qrSteps')}
              </p>
              <Button variant="ghost" size="sm" onClick={() => { setPolling(false); setMode(null); }}>
                {t('cancel')}
              </Button>
            </div>
          )}
        </div>
      )}

      {state && !connected && !canManage && !unavailable && (
        <p className="text-xs text-muted-foreground">{t('adminOnly')}</p>
      )}

      {children}
    </div>
  );
}
