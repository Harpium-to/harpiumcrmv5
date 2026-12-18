// ============================================================
// Why an agent run ended without a reply, in words. The run keeps a
// code ("handed_off"); the screens showed it raw. One list here, for
// the agents' live feed and the Painel's "Operação em tempo real".
// ============================================================

export const MOTIVO_LABEL: Record<string, string> = {
  // the agent decided
  nada_a_responder: 'Nada a responder',
  passou_para_agente: 'Passou para outro agente',
  passou_para_pessoa: 'Passou para a equipe',
  reagiu: 'Reagiu com 👍',
  encerrou: 'Encerrou a conversa',
  reagiu_e_encerrou: 'Reagiu com 👍 e encerrou',
  // the conversation was not the agent's
  handed_off: 'IA desligada nesta conversa',
  human_assigned: 'Conversa com alguém da equipe',
  automation_owns_message: 'Uma automação responde esta mensagem',
  pinned_by_operator: 'Outro agente foi escolhido para a conversa',
  never_unattended: 'Este contato só é atendido pela equipe',
  // limits and pauses
  ia_desligada: 'IA desligada no CRM',
  ia_pausada: 'IA pausada',
  limite: 'Limite de uso atingido',
  rate_limited: 'Muitas mensagens seguidas; esperou',
  reply_cap_reached: 'Chegou ao limite de respostas da conversa',
  reply_loop_detected: 'Parou para não repetir a mesma resposta',
  autonomy_below_threshold: 'Precisava de aprovação para agir',
  tool_not_granted: 'Sem permissão para essa ação',
  // a newer message took over
  nova_mensagem: 'Chegou mensagem nova; respondeu a ela',
  replaced_by_newer_message: 'Chegou mensagem nova; respondeu a ela',
  interrompido: 'Interrompido',
  interrupted: 'Interrompido',
  claim_slot_failed: 'Outra resposta já estava saindo',
}

/** Skips that only say "this conversation is someone else's": routine,
 *  one per customer message, and not worth a line on the Painel. */
export const MOTIVOS_DE_ROTINA = new Set(['handed_off', 'human_assigned', 'automation_owns_message', 'never_unattended'])

export function motivoLabel(reason: string | null | undefined): string | null {
  if (!reason) return null
  return MOTIVO_LABEL[reason] ?? null
}
