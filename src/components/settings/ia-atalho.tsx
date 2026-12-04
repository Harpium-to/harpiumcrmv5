'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, CircleAlert, Loader2 } from 'lucide-react';

import { buttonVariants } from '@/components/ui/button';
import { SettingsPanelHead } from './settings-panel-head';

interface AiStatus {
  configured: boolean;
  has_key?: boolean;
  has_embeddings_key?: boolean;
  provider?: string;
  model?: string;
  is_active?: boolean;
}

const PROVIDER: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic (Claude)' };

/**
 * "IA: chave e modelo" (C8): the key and the model live in Agentes ›
 * Ajustes; here is where an admin looks for them first. Shows what is
 * set and takes them there.
 */
export function IaAtalho() {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/ai/config', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body: AiStatus) => {
        if (alive) setStatus(body);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const rows: { label: string; value: string; ok: boolean }[] = status
    ? [
        {
          label: 'Provedor e modelo',
          value: status.configured
            ? `${PROVIDER[status.provider ?? ''] ?? status.provider ?? '—'} · ${status.model || 'sem modelo'}`
            : 'Ainda não configurado',
          ok: status.configured,
        },
        {
          label: 'Chave da IA',
          value: status.has_key ? 'Salva' : 'Falta a chave',
          ok: !!status.has_key,
        },
        {
          label: 'IA do CRM',
          value: status.is_active ? 'Ligada' : 'Desligada',
          ok: !!status.is_active,
        },
      ]
    : [];

  return (
    <section>
      <SettingsPanelHead
        title="IA: chave e modelo"
        description="A chave, o modelo, o tom das respostas e o áudio em texto ficam em Agentes › Ajustes. Aqui você confere como está e vai direto para lá."
        action={
          <Link href="/agents?tab=setup" className={buttonVariants({ size: 'sm' })}>
            Abrir Agentes › Ajustes
            <ArrowRight className="size-3.5" />
          </Link>
        }
      />
      <div className="mt-4 rounded-xl border border-border bg-card">
        {failed ? (
          <p className="p-4 text-sm text-muted-foreground">Não consegui ler a configuração da IA agora.</p>
        ) : !status ? (
          <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Carregando…
          </p>
        ) : (
          <dl className="divide-y divide-border">
            {rows.map((r) => (
              <div key={r.label} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <dt className="text-muted-foreground">{r.label}</dt>
                <dd className="flex items-center gap-1.5 font-medium text-foreground">
                  {r.ok ? (
                    <CheckCircle2 className="size-4 text-emerald-500" aria-hidden />
                  ) : (
                    <CircleAlert className="size-4 text-amber-500" aria-hidden />
                  )}
                  {r.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  );
}
