// ============================================================
// Where an AI call came from (migration 094, ai_usage_log.source),
// and the words the Custos screen uses for each. Client-safe.
// ============================================================

export const AI_SOURCES = [
  'auto_reply',
  'agent',
  'harpi',
  'draft',
  'context',
  'deal_suggestion',
  'reports',
  'radar',
  'automation',
  'knowledge',
  'playground',
  'factory',
  'transcription',
] as const

export type AiSource = (typeof AI_SOURCES)[number]

export const AI_SOURCE_LABEL: Record<AiSource, string> = {
  auto_reply: 'Resposta automática',
  agent: 'Agentes',
  harpi: 'Harpi',
  draft: 'Rascunho na conversa',
  context: 'Contexto do contato',
  deal_suggestion: 'Sugestão de negócio',
  reports: 'Analista dos relatórios',
  radar: 'Resumo do Radar',
  automation: 'Criar automação',
  knowledge: 'Base de conhecimento',
  playground: 'Teste de agente',
  factory: 'Fábrica de agentes',
  transcription: 'Áudio em texto',
}

export function isAiSource(v: unknown): v is AiSource {
  return typeof v === 'string' && (AI_SOURCES as readonly string[]).includes(v)
}

export function aiSourceLabel(v: string): string {
  return isAiSource(v) ? AI_SOURCE_LABEL[v] : v
}

/**
 * The old `mode` column (033) still has a CHECK of four values; each
 * source maps onto the closest one, so the 033 readers keep working.
 */
export function modeOfSource(source: AiSource): 'auto_reply' | 'draft' | 'assistant' | 'context' {
  if (source === 'auto_reply' || source === 'agent') return 'auto_reply'
  if (source === 'harpi') return 'assistant'
  if (source === 'context') return 'context'
  return 'draft'
}

/** Who sent a WhatsApp message (whatsapp_send_origins / _billing). */
export const SEND_ORIGINS = ['disparo', 'automacao', 'agenda', 'agente', 'manual', 'api', 'aviso', 'outro'] as const
export type SendOrigin = (typeof SEND_ORIGINS)[number]

export const SEND_ORIGIN_LABEL: Record<SendOrigin, string> = {
  disparo: 'Disparos',
  automacao: 'Automações',
  agenda: 'Agenda',
  agente: 'IA e agentes',
  manual: 'Equipe',
  api: 'API',
  // Notices to the team (098).
  aviso: 'Avisos da equipe',
  outro: 'Outros',
}

export function sendOriginLabel(v: string): string {
  return (SEND_ORIGINS as readonly string[]).includes(v) ? SEND_ORIGIN_LABEL[v as SendOrigin] : v
}

/** Meta's pricing categories, in the words of the screen. */
export function categoryLabel(category: string): string {
  const c = category.toLowerCase()
  if (c === 'marketing') return 'Marketing'
  if (c === 'marketing_lite') return 'Marketing (lite)'
  if (c === 'utility') return 'Utilidade'
  if (c === 'authentication' || c === 'authentication_international') return 'Autenticação'
  if (c === 'service') return 'Atendimento'
  if (c === 'referral_conversion') return 'Conversa de anúncio'
  return category
}
