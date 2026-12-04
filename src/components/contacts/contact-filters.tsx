'use client';

import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useMembers } from '@/hooks/use-atendimento';
import { useAuth } from '@/hooks/use-auth';
import {
  QUIET_OPTIONS,
  TEMPERATURE_LABEL,
  type ContactFilters,
  type Temperature,
} from '@/lib/contacts/filtros';
import { mentionName } from '@/lib/inbox/notas';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

type Extra = Pick<ContactFilters, 'source' | 'temperature' | 'owner' | 'quietDays'>;

const chip =
  'rounded-full border px-2.5 py-1 text-xs transition-colors disabled:opacity-50';
const on = 'border-primary bg-primary/10 text-primary';
const off = 'border-border text-muted-foreground hover:bg-muted hover:text-foreground';

/**
 * "Filtros" of the Contacts screen (C6): origin, temperature, who
 * answers the conversation and how long it has been quiet. Needs the
 * new search of migration 095.
 */
export function ContactFiltersButton({
  value,
  onChange,
}: {
  value: Extra;
  onChange: (next: Extra) => void;
}) {
  const { user } = useAuth();
  const { members } = useMembers();
  const [sources, setSources] = useState<{ source: string; total: number }[] | null>(null);
  const [customDays, setCustomDays] = useState('');
  const count =
    (value.source !== null ? 1 : 0) +
    (value.temperature !== null ? 1 : 0) +
    (value.owner !== null ? 1 : 0) +
    (value.quietDays !== null ? 1 : 0);

  const loadSources = () => {
    if (sources !== null) return;
    void createClient()
      .rpc('contact_sources')
      .then(({ data, error }) => setSources(error ? [] : ((data ?? []) as { source: string; total: number }[])));
  };

  const set = (patch: Partial<Extra>) => onChange({ ...value, ...patch });
  const toggle = <K extends keyof Extra>(key: K, v: Extra[K]) => set({ [key]: value[key] === v ? null : v } as Partial<Extra>);

  const others = members.filter((m) => m.user_id !== user?.id);

  return (
    <Popover onOpenChange={(o) => o && loadSources()}>
      <PopoverTrigger
        render={<Button variant="outline" className="shrink-0 border-border text-muted-foreground hover:bg-muted" />}
      >
        <SlidersHorizontal className="size-4" />
        Filtros
        {count > 0 ? (
          <span className="ml-1 inline-flex items-center justify-center rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground">
            {count}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-4 p-3">
        <section>
          <h4 className="mb-1.5 text-xs font-medium text-popover-foreground">Origem</h4>
          {sources === null ? (
            <p className="text-xs text-muted-foreground">Carregando…</p>
          ) : (
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {sources.map((s) => (
                <button
                  key={s.source}
                  type="button"
                  onClick={() => toggle('source', s.source)}
                  className={cn(chip, value.source === s.source ? on : off)}
                  title={`${s.total} contato(s)`}
                >
                  {s.source}
                </button>
              ))}
              <button
                type="button"
                onClick={() => toggle('source', '')}
                className={cn(chip, value.source === '' ? on : off)}
              >
                Sem origem
              </button>
            </div>
          )}
        </section>

        <section>
          <h4 className="mb-1.5 text-xs font-medium text-popover-foreground">Temperatura</h4>
          <div className="flex gap-1.5">
            {(Object.keys(TEMPERATURE_LABEL) as Temperature[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => toggle('temperature', t)}
                className={cn(chip, value.temperature === t ? on : off)}
              >
                {TEMPERATURE_LABEL[t]}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h4 className="mb-1.5 text-xs font-medium text-popover-foreground">Quem atende</h4>
          <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
            <button type="button" onClick={() => toggle('owner', 'mine')} className={cn(chip, value.owner === 'mine' ? on : off)}>
              Meus
            </button>
            <button type="button" onClick={() => toggle('owner', 'none')} className={cn(chip, value.owner === 'none' ? on : off)}>
              Sem responsável
            </button>
            {others.map((m) => (
              <button
                key={m.user_id}
                type="button"
                onClick={() => toggle('owner', m.user_id)}
                className={cn(chip, value.owner === m.user_id ? on : off)}
              >
                {mentionName(m) || 'Sem nome'}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h4 className="mb-1.5 text-xs font-medium text-popover-foreground">Sem conversa há</h4>
          <div className="flex flex-wrap items-center gap-1.5">
            {QUIET_OPTIONS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => toggle('quietDays', d)}
                className={cn(chip, value.quietDays === d ? on : off)}
              >
                {d}+ dias
              </button>
            ))}
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={3650}
              value={customDays}
              placeholder="Outro"
              onChange={(e) => setCustomDays(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                const n = Math.round(Number(customDays));
                if (Number.isFinite(n) && n >= 1 && n <= 3650) set({ quietDays: n });
              }}
              onBlur={() => {
                const n = Math.round(Number(customDays));
                if (customDays.trim() && Number.isFinite(n) && n >= 1 && n <= 3650) set({ quietDays: n });
              }}
              aria-label="Outro número de dias sem conversa"
              className="h-7 w-16 rounded-md border border-border bg-card px-2 text-xs text-foreground outline-none focus:border-primary"
            />
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Conta da última mensagem, ou de quando o contato entrou, se nunca houve conversa.
          </p>
        </section>

        {count > 0 ? (
          <div className="flex justify-end border-t border-border pt-2">
            <button
              type="button"
              onClick={() => onChange({ source: null, temperature: null, owner: null, quietDays: null })}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              Limpar estes filtros
            </button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
