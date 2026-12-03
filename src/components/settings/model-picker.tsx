'use client';

import { useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';

import { OptionSelect, type Option } from '@/components/agenda/option-select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { knownModel, mergeModelOptions, type ModelOption } from '@/lib/ai/models';
import type { AiProvider } from '@/lib/ai/types';

const OTHER = '__outro__';
const INHERIT = '__igual__';

interface ModelPickerProps {
  id?: string;
  provider: AiProvider;
  /** The model id; '' means "same as the CRM's" when `inheritLabel` is set. */
  value: string;
  onChange: (model: string) => void;
  disabled?: boolean;
  /** A key typed in the form and not saved yet, to list its models. */
  typedKey?: string;
  /** Offer "Igual ao da IA (…)" as the first choice, mapped to ''. */
  inheritLabel?: string;
  /** Hide "Atualizar lista" (people who cannot change settings). */
  canRefresh?: boolean;
}

/**
 * The model, chosen from a list: the current models first (the
 * recommended one marked), then whatever the CRM's key listed after
 * "Atualizar lista", then "Outro…" to type any name.
 */
export function ModelPicker({
  id,
  provider,
  value,
  onChange,
  disabled,
  typedKey,
  inheritLabel,
  canRefresh = true,
}: ModelPickerProps) {
  const [fromKey, setFromKey] = useState<{ provider: AiProvider; models: ModelOption[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [typing, setTyping] = useState(false);

  const listed = fromKey?.provider === provider ? fromKey.models : [];
  const models = mergeModelOptions(provider, listed, value);
  const known = value ? knownModel(provider, value) : null;
  const selected = typing ? OTHER : !value && inheritLabel ? INHERIT : known ? known.id : value;

  const options: Option[] = [
    ...(inheritLabel ? [{ value: INHERIT, label: inheritLabel }] : []),
    ...models.map((m) => ({
      value: m.id,
      label: `${m.label}${m.recommended ? ' · recomendado' : ''}${m.hint ? ` — ${m.hint}` : ''}`,
    })),
    { value: OTHER, label: 'Outro… (digitar o nome)' },
  ];

  const refresh = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, ...(typedKey?.trim() ? { api_key: typedKey.trim() } : {}) }),
      });
      const body = (await res.json().catch(() => null)) as { models?: ModelOption[]; error?: string } | null;
      if (!res.ok || !body?.models) {
        toast.error(body?.error ?? 'Não consegui buscar os modelos.');
        return;
      }
      setFromKey({ provider, models: body.models });
      toast.success(
        body.models.length === 0
          ? 'A chave não listou nenhum modelo de conversa.'
          : `${body.models.length} modelos disponíveis nesta chave.`,
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <OptionSelect
          value={selected}
          options={options}
          ariaLabel="Modelo"
          disabled={disabled}
          className="flex-1"
          contentClassName="w-auto min-w-(--anchor-width) max-w-[min(36rem,var(--available-width))]"
          onChange={(next) => {
            if (next === OTHER) {
              setTyping(true);
              return;
            }
            setTyping(false);
            onChange(next === INHERIT ? '' : next);
          }}
        />
        {canRefresh ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refresh()}
            disabled={disabled || loading}
            title="Buscar os modelos que esta chave pode usar"
          >
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            Atualizar lista
          </Button>
        ) : null}
      </div>
      {typing ? (
        <Input
          id={id}
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={provider === 'anthropic' ? 'ex.: claude-haiku-5-5' : 'ex.: gpt-5.4-mini'}
          disabled={disabled}
        />
      ) : null}
    </div>
  );
}
