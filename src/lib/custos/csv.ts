import { toCsv } from '@/lib/reports/csv'
import type { CostReport } from './tipos'

interface Line {
  secao: string
  item: string
  quantidade: number | null
  valorBrl: number | null
  valorUsd: number | null
}

const money = (v: number | null) => (v === null ? null : v.toFixed(2))
const usd = (v: number | null) => (v === null ? null : v.toFixed(6))

/** One table, a section column per block of the screen. */
export function costsCsv(report: CostReport): string {
  const rate = report.fx?.usdBrl ?? null
  const brlOf = (u: number) => (rate ? u * rate : null)
  const lines: Line[] = [
    { secao: 'Total', item: 'Mês', quantidade: null, valorBrl: report.totals.brl, valorUsd: null },
    { secao: 'Total', item: 'IA', quantidade: report.ai.calls, valorBrl: report.totals.aiBrl, valorUsd: report.ai.usd },
    { secao: 'Total', item: 'WhatsApp', quantidade: report.whatsapp.volume, valorBrl: report.totals.whatsappBrl, valorUsd: null },
    ...(report.totals.fixedBrl > 0
      ? [{ secao: 'Total', item: 'Custo fixo (QR code)', quantidade: null, valorBrl: report.totals.fixedBrl, valorUsd: null }]
      : []),
    ...report.daily.map((d) => ({
      secao: 'Por dia',
      item: d.day,
      quantidade: null,
      valorBrl: Math.round((d.aiBrl + d.whatsappBrl) * 100) / 100,
      valorUsd: null,
    })),
    ...report.ai.bySource.map((s) => ({ secao: 'IA por função', item: s.label, quantidade: s.calls, valorBrl: brlOf(s.usd), valorUsd: s.usd })),
    ...report.ai.byModel.map((m) => ({ secao: 'IA por modelo', item: m.model, quantidade: m.calls, valorBrl: brlOf(m.usd), valorUsd: m.usd })),
    ...report.ai.byAgent.map((a) => ({ secao: 'IA por agente', item: a.name, quantidade: a.calls, valorBrl: brlOf(a.usd), valorUsd: a.usd })),
    ...report.whatsapp.byCategory.map((c) => ({ secao: 'WhatsApp por categoria', item: c.label, quantidade: c.volume, valorBrl: c.brl, valorUsd: null })),
    ...report.whatsapp.byOrigin.map((o) => ({ secao: 'WhatsApp por origem', item: o.label, quantidade: o.billable, valorBrl: o.brl, valorUsd: null })),
    ...report.whatsapp.topBroadcasts.map((b) => ({ secao: 'Disparos mais caros', item: b.name, quantidade: b.billable, valorBrl: b.brl, valorUsd: null })),
  ]
  return toCsv(lines, [
    { header: 'Seção', value: (l) => l.secao },
    { header: 'Item', value: (l) => l.item },
    { header: 'Quantidade', value: (l) => l.quantidade },
    { header: 'Valor (R$)', value: (l) => money(l.valorBrl) },
    { header: 'Valor (US$)', value: (l) => usd(l.valorUsd) },
  ])
}
