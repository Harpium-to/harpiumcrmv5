"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Download, Lightbulb, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DisplayHeading } from "@/components/ui/display-heading";
import { MetricCard } from "@/components/dashboard/metric-card";
import { Skeleton } from "@/components/dashboard/skeleton";
import { CategoryBars } from "@/components/reports/category-bars";
import { DayBars } from "@/components/reports/day-bars";
import { ReportCard } from "@/components/reports/report-card";
import { formatBrl, formatUsd, modelLabel, monthLabel, type CostReport } from "@/lib/custos/tipos";

// ============================================================
// Relatórios › Custos (lote B, B3). Owner and admin only: the route
// and the database both check again. Everything in reais; AI is
// measured in dollars and converted with the Banco Central's PTAX.
// ============================================================

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

function viewerZone(): string {
  return typeof Intl === "undefined"
    ? "America/Sao_Paulo"
    : Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function dayMonth(day: string): string {
  const [, m, d] = day.split("-");
  return `${d}/${m}`;
}

export function CostsPanel() {
  const [month, setMonth] = useState<string | null>(null);
  const [report, setReport] = useState<CostReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const query = useMemo(() => {
    const search = new URLSearchParams({ tz: viewerZone() });
    if (month) search.set("mes", month);
    return search.toString();
  }, [month]);

  const load = useCallback(async () => {
    setReport(null);
    setError(null);
    try {
      const res = await fetch(`/api/custos?${query}`);
      const data = (await res.json().catch(() => ({}))) as { report?: CostReport; error?: string };
      if (!res.ok || !data.report) throw new Error(data.error ?? "Não foi possível carregar os custos.");
      setReport(data.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível carregar os custos.");
    }
  }, [query]);

  useEffect(() => {
    void load();
  }, [load]);

  async function exportCsv() {
    if (downloading) return;
    setDownloading(true);
    try {
      const res = await fetch(`/api/custos/export?${query}`);
      if (!res.ok) throw new Error("Não foi possível exportar.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `custos-${report?.month ?? "mes"}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não foi possível exportar.");
    } finally {
      setDownloading(false);
    }
  }

  const shown = report?.month ?? month;

  return (
    <div className="space-y-8">
      <DisplayHeading title="Custos" subtitle={shown ? `de ${monthLabel(shown)}` : undefined}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Mês anterior"
              disabled={!shown}
              onClick={() => shown && setMonth(shiftMonth(shown, -1))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Próximo mês"
              disabled={!shown || report?.isCurrentMonth}
              onClick={() => shown && setMonth(shiftMonth(shown, 1))}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={!report || downloading}>
            {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Exportar CSV
          </Button>
        </div>
      </DisplayHeading>

      {error ? (
        <div className="rounded-xl border border-border p-6 text-sm text-muted-foreground">
          {error}{" "}
          <button className="underline" onClick={() => void load()}>
            Tentar de novo
          </button>
        </div>
      ) : !report ? (
        <div className="space-y-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-56 w-full" />
        </div>
      ) : (
        <CostsBody report={report} query={query} onSaved={load} />
      )}
    </div>
  );
}

function CostsBody({ report, query, onSaved }: { report: CostReport; query: string; onSaved: () => void }) {
  const { totals, ai, whatsapp, fx } = report;
  const prev = totals.previousBrl;
  // No up/down arrow: the card's colours read "down" as bad, and the
  // current month is still partial, so a plain comparison says more.
  const versus = prev !== null ? `mês anterior: ${formatBrl(prev)}` : undefined;
  const usdRow = (usd: number) => (fx ? usd * fx.usdBrl : 0);

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
        <MetricCard title="Total do mês" value={totals.brl} format={formatBrl} subtitle={versus} />
        <MetricCard title="IA" value={totals.aiBrl} format={formatBrl} subtitle={`${formatUsd(ai.usd)} · ${ai.calls.toLocaleString("pt-BR")} chamadas`} />
        <MetricCard
          title="WhatsApp"
          value={totals.whatsappBrl}
          format={formatBrl}
          subtitle={
            whatsapp.provider === "meta"
              ? `${whatsapp.volume.toLocaleString("pt-BR")} mensagens no relatório da Meta`
              : whatsapp.unofficialVolume !== null
                ? `${whatsapp.unofficialVolume.toLocaleString("pt-BR")} mensagens pelo QR code`
                : undefined
          }
        />
        {report.isCurrentMonth ? (
          <MetricCard title="Projeção do mês" value={totals.projectionBrl ?? 0} format={formatBrl} subtitle="neste ritmo, até o fim do mês" />
        ) : (
          <MetricCard title="Mês anterior" value={prev ?? 0} format={formatBrl} />
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        A IA é uma estimativa: tokens × preço público de cada modelo. A fatura oficial é a da OpenAI ou da Anthropic.{" "}
        {fx
          ? `Dólar a ${formatBrl(fx.usdBrl)} (PTAX do Banco Central de ${dayMonth(fx.day)}).`
          : "Sem cotação do dólar ainda: os valores em dólar não entram nos totais em reais."}
        {totals.fixedBrl > 0 ? ` Inclui ${formatBrl(totals.fixedBrl)} de custo fixo do QR code.` : ""}
      </p>

      <BudgetCard report={report} onSaved={onSaved} />

      {report.tips.length > 0 && (
        <div className="rounded-xl border border-border bg-card/50 p-4">
          <p className="mb-2 flex items-center gap-2 text-sm font-medium text-foreground">
            <Lightbulb className="h-4 w-4 text-primary" /> Onde dá para economizar
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {report.tips.map((tip) => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>
        </div>
      )}

      <ReportCard title="Por dia" hint="IA e WhatsApp, em reais" query={query}>
        <DayBars
          data={report.daily.map((d) => ({ day: d.day, a: d.aiBrl, b: d.whatsappBrl }))}
          labelA="IA"
          labelB="WhatsApp"
          format={formatBrl}
        />
      </ReportCard>

      <div className="grid gap-6 lg:grid-cols-2">
        <ReportCard title="IA por função" hint="De onde vem o gasto de IA" query={query}>
          <CategoryBars
            rows={ai.bySource.map((s) => ({ key: s.source, label: s.label, count: s.calls, value: usdRow(s.usd) }))}
            formatValue={formatBrl}
          />
        </ReportCard>
        <ReportCard title="IA por modelo" hint="Entre parênteses, as chamadas" query={query}>
          <CategoryBars
            rows={ai.byModel.map((m) => ({
              key: `${m.provider}:${m.model}`,
              label: modelLabel(m),
              count: m.calls,
              value: usdRow(m.usd),
            }))}
            formatValue={formatBrl}
          />
        </ReportCard>
        <ReportCard title="IA por agente" query={query}>
          {ai.byAgent.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum agente usou IA neste mês.</p>
          ) : (
            <CategoryBars
              rows={ai.byAgent.map((a) => ({ key: a.agentId, label: a.name, count: a.calls, value: usdRow(a.usd) }))}
              formatValue={formatBrl}
            />
          )}
        </ReportCard>
        <ReportCard title="Custo por conversa atendida pela IA" query={query}>
          <p className="text-3xl font-semibold tabular-nums text-foreground">{formatBrl(ai.costPerConversationBrl)}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {ai.conversationsServed.toLocaleString("pt-BR")}{" "}
            {ai.conversationsServed === 1 ? "conversa respondida" : "conversas respondidas"} pela IA ou por agentes neste
            mês.
          </p>
        </ReportCard>
      </div>

      <WhatsappSection report={report} query={query} />
    </div>
  );
}

function WhatsappSection({ report, query }: { report: CostReport; query: string }) {
  const { whatsapp } = report;
  if (whatsapp.provider !== "meta" && whatsapp.byCategory.length === 0) {
    return (
      <ReportCard title="WhatsApp" query={query}>
        <p className="text-sm text-muted-foreground">
          {whatsapp.provider === null
            ? "O WhatsApp não está conectado."
            : `O QR code não cobra por mensagem. ${
                whatsapp.unofficialVolume !== null
                  ? `${whatsapp.unofficialVolume.toLocaleString("pt-BR")} mensagens enviadas neste mês.`
                  : ""
              } Se você paga um valor fixo por mês, informe no orçamento acima.`}
        </p>
      </ReportCard>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        {whatsapp.fetchError
          ? `Não foi possível ler o relatório de custos da Meta: ${whatsapp.fetchError}`
          : whatsapp.fetchedAt
            ? `Valor do relatório de custos da Meta, lido em ${new Date(whatsapp.fetchedAt).toLocaleString("pt-BR")}. A divisão por origem é proporcional: a Meta não informa o valor de cada mensagem.`
            : "O relatório de custos da Meta é lido uma vez por dia; o primeiro ainda não chegou."}
        {whatsapp.estimated ? " Parte do valor é estimada pela tabela de preços (a Meta não devolveu o valor dessa conta)." : ""}
      </p>
      <div className="grid gap-6 lg:grid-cols-2">
        <ReportCard title="WhatsApp por categoria" hint="Entre parênteses, as mensagens" query={query}>
          <CategoryBars
            rows={whatsapp.byCategory.map((c) => ({ key: c.category, label: c.label, count: c.volume, value: c.brl }))}
            formatValue={formatBrl}
          />
        </ReportCard>
        <ReportCard title="WhatsApp por origem" hint="Entre parênteses, as mensagens cobradas" query={query}>
          {whatsapp.byOrigin.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum aviso de cobrança guardado neste mês.</p>
          ) : (
            <CategoryBars
              rows={whatsapp.byOrigin.map((o) => ({ key: o.origin, label: o.label, count: o.billable, value: o.brl }))}
              formatValue={formatBrl}
            />
          )}
        </ReportCard>
      </div>
      {whatsapp.topBroadcasts.length > 0 && (
        <ReportCard title="Disparos mais caros" query={query}>
          <ul className="divide-y divide-border text-sm">
            {whatsapp.topBroadcasts.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-3 py-2">
                <Link href={`/broadcasts/${b.id}`} className="min-w-0 truncate text-foreground hover:underline">
                  {b.name}
                </Link>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {formatBrl(b.brl)} <span className="text-xs opacity-60">({b.billable.toLocaleString("pt-BR")})</span>
                </span>
              </li>
            ))}
          </ul>
        </ReportCard>
      )}
    </div>
  );
}

function BudgetCard({ report, onSaved }: { report: CostReport; onSaved: () => void }) {
  const { budget, totals } = report;
  const [value, setValue] = useState(budget.brl !== null ? String(budget.brl) : "");
  const [fixed, setFixed] = useState(budget.uazapiMonthlyBrl !== null ? String(budget.uazapiMonthlyBrl) : "");
  const [saving, setSaving] = useState(false);
  const pct = budget.usedPct;
  const showFixed = report.whatsapp.provider !== "meta" || budget.uazapiMonthlyBrl !== null;

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/custos/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ budget_brl: value.trim() || null, uazapi_monthly_brl: fixed.trim() || null }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Não foi possível salvar.");
      toast.success("Salvo.");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não foi possível salvar.");
    } finally {
      setSaving(false);
    }
  }

  const bar = pct === null ? 0 : Math.min(100, pct);
  const tone = pct === null ? "var(--viz-series-1)" : pct >= 100 ? "var(--viz-neg)" : pct >= 80 ? "var(--viz-series-2)" : "var(--viz-series-1)";

  return (
    <div className="rounded-xl border border-border bg-card/50 p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium text-foreground">Orçamento do mês</p>
        <p className="text-sm tabular-nums text-muted-foreground">
          {budget.brl !== null ? `${formatBrl(totals.brl)} de ${formatBrl(budget.brl)} (${pct?.toLocaleString("pt-BR")}%)` : "Sem orçamento definido"}
        </p>
      </div>
      {budget.brl !== null && (
        <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--viz-grid)" }}>
          <div className="h-full rounded-full" style={{ width: `${bar}%`, background: tone }} />
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted-foreground">
          Orçamento (R$)
          <Input
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="ex.: 500"
            className="mt-1 w-36"
          />
        </label>
        {showFixed && (
          <label className="text-xs text-muted-foreground">
            Custo fixo do QR code (R$/mês)
            <Input
              inputMode="decimal"
              value={fixed}
              onChange={(e) => setFixed(e.target.value)}
              placeholder="opcional"
              className="mt-1 w-44"
            />
          </label>
        )}
        <Button size="sm" onClick={save} disabled={saving}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          Salvar
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Você recebe um aviso em 80% e outro em 100%, na notificação e no Radar. Nada é pausado.
      </p>
    </div>
  );
}
