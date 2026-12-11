'use client';

import { useEffect, useState } from 'react';
import { Captions, ExternalLink, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface Estado {
  available: boolean;
  has_key: boolean;
  key_provider?: 'openai' | 'groq' | null;
  has_groq_key?: boolean;
  groq_available?: boolean;
  auto: boolean;
}

/**
 * "Áudio em texto" (C7, migration 095): every received audio has a
 * "Transcrever" button; here the CRM can make it happen by itself. Where
 * the AI answers, it already happens on arrival (lib/ai/audio-na-
 * chegada.ts). Uses the CRM's OpenAI key; the cost shows in Custos.
 */
export function TranscricaoCard({ canEdit, keyVersion }: { canEdit: boolean; keyVersion?: unknown }) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [saving, setSaving] = useState(false);
  const [groqKey, setGroqKey] = useState('');
  const [savingGroq, setSavingGroq] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    void fetch('/api/ai/transcricao', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<Estado>) : null))
      .then((e) => {
        if (alive) setEstado(e);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [keyVersion, reload]);

  if (!estado?.available) return null;

  const toggle = async (auto: boolean) => {
    setSaving(true);
    try {
      const res = await fetch('/api/ai/transcricao', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto }),
      });
      const json = (await res.json().catch(() => ({}))) as { auto?: boolean; error?: string };
      if (!res.ok) {
        toast.error(json.error ?? 'Não consegui salvar.');
        return;
      }
      setEstado((prev) => (prev ? { ...prev, auto: Boolean(json.auto) } : prev));
      toast.success(json.auto ? 'Áudios recebidos viram texto sozinhos' : 'Transcrição automática desligada');
    } finally {
      setSaving(false);
    }
  };

  const saveGroq = async (value: string | null) => {
    setSavingGroq(true);
    try {
      const res = await fetch('/api/ai/transcricao', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groq_api_key: value }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(json.error ?? 'Não consegui salvar a chave.');
        return;
      }
      setGroqKey('');
      setReload((n) => n + 1);
      toast.success(value ? 'Chave da Groq salva: os áudios já podem virar texto' : 'Chave da Groq removida');
    } finally {
      setSavingGroq(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Captions className="h-4 w-4 text-primary" />
          Áudio em texto
        </CardTitle>
        <CardDescription>
          Quando a IA ou um agente atende o canal, o áudio do cliente vira texto assim que chega, e a IA
          responde ao que ele falou. Nos outros, cada áudio tem o botão &quot;Transcrever&quot; na conversa. O
          texto fica salvo para a equipe ler e para a busca achar. Usa a chave da OpenAI do CRM (o custo
          aparece em Relatórios › Custos) ou, sem ela, a da Groq, que é grátis.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm">
            Transcrever todos os áudios recebidos automaticamente
            <span className="block text-xs text-muted-foreground">
              Também nas conversas sem IA, assim que chegam. Áudios com mais de 25 MB ficam de fora.
            </span>
          </span>
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : (
            <Switch
              checked={estado.auto}
              onCheckedChange={(v) => void toggle(v)}
              disabled={!canEdit || (!estado.has_key && !estado.auto)}
              aria-label="Transcrever todos os áudios automaticamente"
            />
          )}
        </label>
        {!estado.has_key ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            Falta uma chave: a da OpenAI (a da IA, se o provedor for OpenAI, ou a &quot;Chave da OpenAI (busca
            semântica e áudio em texto)&quot;, acima) ou a da Groq, grátis, aqui embaixo. Sem nenhuma, a IA
            responde a um áudio pedindo para a pessoa escrever.
          </p>
        ) : estado.key_provider === 'groq' ? (
          <p className="text-xs text-muted-foreground">Os áudios viram texto pela Groq, sem custo.</p>
        ) : null}

        {estado.groq_available ? (
          <div className="space-y-2 rounded-lg border border-border/60 p-3">
            <p className="text-sm font-medium">
              Chave da Groq <span className="font-normal text-muted-foreground">(grátis, só para áudio)</span>
            </p>
            <p className="text-xs text-muted-foreground">
              Para quem não tem chave da OpenAI. Crie uma conta grátis na Groq, gere uma chave em API Keys e
              cole aqui. Se o CRM tiver chave da OpenAI, ela continua sendo usada primeiro.{' '}
              <a
                href="https://console.groq.com/keys"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-primary underline-offset-2 hover:underline"
              >
                Abrir a Groq <ExternalLink className="size-3" />
              </a>
            </p>
            {estado.has_groq_key ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-emerald-600 dark:text-emerald-400">Chave da Groq salva.</span>
                {canEdit ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={savingGroq}
                    onClick={() => void saveGroq(null)}
                  >
                    Remover
                  </Button>
                ) : null}
              </div>
            ) : canEdit ? (
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (groqKey.trim()) void saveGroq(groqKey.trim());
                }}
              >
                <Input
                  type="password"
                  autoComplete="off"
                  placeholder="gsk_..."
                  value={groqKey}
                  onChange={(e) => setGroqKey(e.target.value)}
                  aria-label="Chave da Groq"
                />
                <Button type="submit" size="sm" disabled={savingGroq || !groqKey.trim()}>
                  {savingGroq ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Salvar'}
                </Button>
              </form>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
