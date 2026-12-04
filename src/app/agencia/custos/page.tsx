'use client';

// ============================================================
// /agencia/custos — every CRM's month side by side (IA, WhatsApp,
// total, budget), and the two price tables the CRMs' costs are
// measured with. Reading: manager+. Editing prices: super admin.
// ============================================================

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowLeft, ChevronLeft, ChevronRight, Loader2, Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { AgencyCostRow } from '@/lib/custos/agencia';
import { formatBrl, monthLabel } from '@/lib/custos/tipos';

interface AiPrice {
  provider: 'openai' | 'anthropic';
  model: string;
  input_usd: number | string;
  output_usd: number | string;
  cache_read_usd: number | string | null;
  cache_write_usd: number | string | null;
  long_context_tokens: number | string | null;
  long_input_usd: number | string | null;
  long_output_usd: number | string | null;
}

interface WaPrice {
  country: string;
  category: string;
  price: number | string;
  currency: 'USD' | 'BRL';
}

interface Payload {
  month: string;
  fx: { day: string; usdBrl: number } | null;
  rows: AgencyCostRow[];
  canEditPrices: boolean;
  prices: { ai: AiPrice[]; whatsapp: WaPrice[] };
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

/** A price as typed: up to six decimals, never rounded to cents. */
function priceText(v: number | string | null): string {
  if (v === null || v === '') return '—';
  return Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}

const WA_CATEGORY: Record<string, string> = {
  marketing: 'Marketing',
  utility: 'Utilidade',
  authentication: 'Autenticação',
  service: 'Atendimento',
};

export default function AgenciaCustosPage() {
  const [month, setMonth] = useState<string | null>(null);
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/agencia/custos${month ? `?mes=${month}` : ''}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? 'Não foi possível carregar.');
      setData(body as Payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar.');
    }
  }, [month]);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = data?.month ?? month;
  const totals = (data?.rows ?? []).reduce(
    (acc, r) => ({ ai: acc.ai + r.aiBrl, wa: acc.wa + r.whatsappBrl, total: acc.total + r.totalBrl }),
    { ai: 0, wa: 0, total: 0 },
  );

  return (
    <div className="mx-auto max-w-6xl space-y-8 px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/agencia" className="mb-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-3 w-3" /> Agência
          </Link>
          <h1 className="text-2xl font-semibold">Custos dos CRMs</h1>
          <p className="text-sm text-muted-foreground">{shown ? monthLabel(shown) : '…'}</p>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Mês anterior" disabled={!shown} onClick={() => shown && setMonth(shiftMonth(shown, -1))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Próximo mês" disabled={!shown} onClick={() => shown && setMonth(shiftMonth(shown, 1))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {error ? (
        <p className="rounded-xl border border-border p-6 text-sm text-muted-foreground">{error}</p>
      ) : !data ? (
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            IA medida por tokens × preço público (a fatura oficial é a do provedor de cada CRM).{' '}
            {data.fx
              ? `Dólar a ${formatBrl(data.fx.usdBrl)} (PTAX de ${data.fx.day.split('-').reverse().join('/')}).`
              : 'Sem cotação do dólar: a IA não entra nos totais em reais.'}
          </p>

          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">CRM</th>
                  <th className="px-3 py-2 text-right font-medium">IA</th>
                  <th className="px-3 py-2 text-right font-medium">WhatsApp</th>
                  <th className="px-3 py-2 text-right font-medium">Total</th>
                  <th className="px-3 py-2 text-right font-medium">Orçamento</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.rows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">
                      Nenhum custo registrado neste mês.
                    </td>
                  </tr>
                ) : (
                  data.rows.map((r) => (
                    <tr key={r.accountId}>
                      <td className="px-3 py-2">
                        <Link href={`/agencia/${r.accountId}`} className="hover:underline">
                          {r.name}
                        </Link>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {formatBrl(r.aiBrl)}
                        <span className="ml-1 text-xs text-muted-foreground">
                          ({r.aiCalls.toLocaleString('pt-BR')}
                          {r.aiUnpricedCalls > 0 ? `, ${r.aiUnpricedCalls} sem preço` : ''})
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {formatBrl(r.whatsappBrl)}
                        <span className="ml-1 text-xs text-muted-foreground">
                          ({r.whatsappVolume.toLocaleString('pt-BR')}
                          {r.whatsappEstimated ? ', estimado' : ''})
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-medium tabular-nums">{formatBrl(r.totalBrl)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {r.budgetBrl === null ? '—' : `${r.budgetPct?.toLocaleString('pt-BR')}% de ${formatBrl(r.budgetBrl)}`}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {data.rows.length > 0 && (
                <tfoot className="border-t border-border text-sm font-medium">
                  <tr>
                    <td className="px-3 py-2">Todos</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatBrl(totals.ai)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatBrl(totals.wa)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatBrl(totals.total)}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          <AiPrices prices={data.prices.ai} canEdit={data.canEditPrices} onSaved={load} />
          <WhatsappPrices prices={data.prices.whatsapp} canEdit={data.canEditPrices} onSaved={load} />
        </>
      )}
    </div>
  );
}

async function send(method: 'PUT' | 'DELETE', body: Record<string, unknown> | null, query = ''): Promise<boolean> {
  const res = await fetch(`/api/agencia/custos/precos${query}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    toast.error(data?.error ?? 'Não foi possível salvar.');
    return false;
  }
  return true;
}

const EMPTY_AI = {
  provider: 'anthropic',
  model: '',
  input_usd: '',
  output_usd: '',
  cache_read_usd: '',
  cache_write_usd: '',
  long_context_tokens: '',
  long_input_usd: '',
  long_output_usd: '',
};

function AiPrices({ prices, canEdit, onSaved }: { prices: AiPrice[]; canEdit: boolean; onSaved: () => void }) {
  const [form, setForm] = useState<Record<string, string>>(EMPTY_AI);
  const [saving, setSaving] = useState(false);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save() {
    setSaving(true);
    if (await send('PUT', { kind: 'ia', ...form })) {
      toast.success('Preço salvo. Vale para as próximas chamadas.');
      setForm(EMPTY_AI);
      onSaved();
    }
    setSaving(false);
  }

  const cell = priceText;

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">Preços da IA</h2>
        <p className="text-sm text-muted-foreground">
          Dólares por milhão de tokens. Cada chamada é calculada com o preço do dia em que aconteceu.
        </p>
      </div>
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Modelo</th>
              <th className="px-3 py-2 text-right font-medium">Entrada</th>
              <th className="px-3 py-2 text-right font-medium">Saída</th>
              <th className="px-3 py-2 text-right font-medium">Cache (leitura / escrita)</th>
              <th className="px-3 py-2 text-right font-medium">Contexto longo</th>
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {prices.map((p) => (
              <tr key={`${p.provider}:${p.model}`}>
                <td className="px-3 py-2">
                  {p.model} <span className="text-xs text-muted-foreground">{p.provider === 'anthropic' ? 'Anthropic' : 'OpenAI'}</span>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{cell(p.input_usd)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{cell(p.output_usd)}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {cell(p.cache_read_usd)} / {cell(p.cache_write_usd)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                  {p.long_context_tokens
                    ? `> ${Number(p.long_context_tokens).toLocaleString('pt-BR')}: ${cell(p.long_input_usd)} / ${cell(p.long_output_usd)}`
                    : '—'}
                </td>
                {canEdit && (
                  <td className="px-2 py-2 text-right">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Editar ${p.model}`}
                      onClick={() =>
                        setForm(
                          Object.fromEntries(
                            Object.entries({ ...EMPTY_AI, ...p }).map(([k, v]) => [k, v === null ? '' : String(v)]),
                          ),
                        )
                      }
                    >
                      ✎
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Apagar ${p.model}`}
                      onClick={async () => {
                        if (!confirm(`Apagar o preço de ${p.model}? As próximas chamadas ficam "sem preço".`)) return;
                        if (await send('DELETE', null, `?kind=ia&provider=${p.provider}&model=${encodeURIComponent(p.model)}`)) onSaved();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
          <label className="flex flex-col">
            Provedor
            <select value={form.provider} onChange={set('provider')} className="mt-1 block h-9 rounded-md border border-border bg-background px-2 text-sm">
              <option value="anthropic">Anthropic</option>
              <option value="openai">OpenAI</option>
            </select>
          </label>
          {(
            [
              ['model', 'Modelo', 'w-48'],
              ['input_usd', 'Entrada', 'w-20'],
              ['output_usd', 'Saída', 'w-20'],
              ['cache_read_usd', 'Cache leitura', 'w-24'],
              ['cache_write_usd', 'Cache escrita', 'w-24'],
              ['long_context_tokens', 'Longo acima de (tokens)', 'w-36'],
              ['long_input_usd', 'Longo entrada', 'w-24'],
              ['long_output_usd', 'Longo saída', 'w-24'],
            ] as const
          ).map(([k, label, width]) => (
            <label key={k} className="flex flex-col">
              {label}
              <Input value={form[k] ?? ''} onChange={set(k)} className={`mt-1 ${width}`} />
            </label>
          ))}
          <Button size="sm" onClick={save} disabled={saving || !form.model}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Salvar preço
          </Button>
        </div>
      )}
    </section>
  );
}

function WhatsappPrices({ prices, canEdit, onSaved }: { prices: WaPrice[]; canEdit: boolean; onSaved: () => void }) {
  const [form, setForm] = useState({ country: 'BR', category: 'marketing', price: '', currency: 'USD' });
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    if (await send('PUT', { kind: 'whatsapp', ...form })) {
      toast.success('Preço salvo.');
      setForm((f) => ({ ...f, price: '' }));
      onSaved();
    }
    setSaving(false);
  }

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">Preços do WhatsApp por categoria</h2>
        <p className="text-sm text-muted-foreground">
          Preço por mensagem cobrada. Usado só quando a Meta não devolve o valor (contas na linha de crédito de um
          parceiro) e na estimativa antes de um disparo de quem ainda não tem histórico. Confira na tabela da Meta.
        </p>
      </div>
      {prices.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhum preço cadastrado.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border text-sm">
          {prices.map((p) => (
            <li key={`${p.country}:${p.category}`} className="flex items-center justify-between gap-3 px-3 py-2">
              <span>
                {p.country} · {WA_CATEGORY[p.category] ?? p.category}
              </span>
              <span className="flex items-center gap-2 tabular-nums">
                {p.currency === 'BRL' ? 'R$' : 'US$'} {priceText(p.price)}
                {canEdit && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Apagar"
                    onClick={async () => {
                      if (await send('DELETE', null, `?kind=whatsapp&country=${p.country}&category=${p.category}`)) onSaved();
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <div className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
          <label className="flex flex-col">
            País
            <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} className="mt-1 w-16" />
          </label>
          <label className="flex flex-col">
            Categoria
            <select
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              className="mt-1 block h-9 rounded-md border border-border bg-background px-2 text-sm"
            >
              {Object.entries(WA_CATEGORY).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col">
            Preço por mensagem
            <Input value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className="mt-1 w-28" />
          </label>
          <label className="flex flex-col">
            Moeda
            <select
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value })}
              className="mt-1 block h-9 rounded-md border border-border bg-background px-2 text-sm"
            >
              <option value="USD">US$</option>
              <option value="BRL">R$</option>
            </select>
          </label>
          <Button size="sm" onClick={save} disabled={saving || !form.price}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Salvar preço
          </Button>
        </div>
      )}
    </section>
  );
}
