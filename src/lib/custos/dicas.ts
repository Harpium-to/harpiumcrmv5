import { categoryLabel } from './fontes'
import type { CostReport } from './tipos'

// ============================================================
// Saving tips (B3), worked out from the month's numbers. Each one
// names something the person can act on; none is shown when its
// number is too small to matter.
// ============================================================

export interface TipInput {
  report: Omit<CostReport, 'tips'>
  /** The biggest (who, model) pair of the AI spend; `who` reads after
   *  "vem" ("do agente Fê", "da função Harpi"). */
  topAiPair: { who: string; model: string; usd: number } | null
  /** Templates Meta moved this month. */
  reclassified: { name: string; from: string; to: string }[]
  /** Charged utility messages this month. */
  utilityBillable: number
  /** Models with calls and no price. */
  unpricedModels: string[]
}

const pct = (part: number, whole: number) => Math.round((part / whole) * 100)

export function buildTips(input: TipInput): string[] {
  const tips: string[] = []
  const { report } = input

  const ai = report.ai.usd
  if (input.topAiPair && ai >= 1 && input.topAiPair.usd / ai >= 0.5) {
    tips.push(
      `${pct(input.topAiPair.usd, ai)}% do custo de IA vem ${input.topAiPair.who} no modelo ${input.topAiPair.model}. ` +
        'Um modelo mais leve nessa função costuma custar bem menos.',
    )
  }

  for (const t of input.reclassified.slice(0, 3)) {
    tips.push(
      `A Meta mudou o modelo "${t.name}" de ${categoryLabel(t.from)} para ${categoryLabel(t.to)}. ` +
        (t.to.toLowerCase() === 'marketing'
          ? 'Cada envio dele passou a custar mais; vale revisar o texto e pedir a categoria Utilidade.'
          : 'O preço de cada envio mudou.'),
    )
  }

  if (input.utilityBillable >= 20) {
    tips.push(
      `${input.utilityBillable.toLocaleString('pt-BR')} mensagens de Utilidade foram cobradas. ` +
        'Utilidade enviada com a conversa aberta (até 24h depois da última mensagem do cliente) é grátis.',
    )
  }

  const marketing = report.whatsapp.byCategory.find((c) => c.category === 'marketing')
  if (marketing && report.whatsapp.brl > 0 && marketing.brl / report.whatsapp.brl >= 0.8 && report.whatsapp.brl >= 50) {
    tips.push(
      `${pct(marketing.brl, report.whatsapp.brl)}% do WhatsApp foi Marketing. ` +
        'Disparos para quem respondeu nos últimos dias, ou com a conversa aberta, saem mais em conta.',
    )
  }

  if (input.unpricedModels.length > 0) {
    tips.push(
      `${input.unpricedModels.join(', ')} ${input.unpricedModels.length === 1 ? 'está' : 'estão'} sem preço cadastrado: ` +
        'essas chamadas aparecem só com os tokens. A agência cadastra o preço.',
    )
  }

  return tips
}
