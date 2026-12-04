'use client';

import { useEffect, useState } from 'react';
import { Captions, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';

interface Estado {
  available: boolean;
  has_key: boolean;
  auto: boolean;
}

/**
 * "Áudio em texto" (C7, migration 095): every received audio has a
 * "Transcrever" button; here the CRM can make it happen by itself. Uses
 * the CRM's OpenAI key, and the cost shows in Relatórios › Custos.
 */
export function TranscricaoCard({ canEdit, keyVersion }: { canEdit: boolean; keyVersion?: unknown }) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [saving, setSaving] = useState(false);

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
  }, [keyVersion]);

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

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Captions className="h-4 w-4 text-primary" />
          Áudio em texto
        </CardTitle>
        <CardDescription>
          Cada áudio recebido tem o botão &quot;Transcrever&quot; na conversa. O texto fica salvo para a equipe
          ler e para a busca achar. Usa a chave da OpenAI do CRM, e o custo aparece em Relatórios › Custos.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm">
            Transcrever todos os áudios recebidos automaticamente
            <span className="block text-xs text-muted-foreground">
              Poucos minutos depois de chegar (no ritmo do agendador). Áudios com mais de 25 MB ficam de fora.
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
            Falta uma chave da OpenAI: a da IA, se o provedor for OpenAI, ou a de busca semântica, acima.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
