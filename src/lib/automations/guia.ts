import { CONTACT_VARIABLES } from './variables'
import { SEQUENCE_MIN_GAP_MINUTES } from './validate'

// ============================================================
// How an automation is written down, for a model. One text for Harpi
// (criar_automacao / editar_automacao) and for "Descreva o que você
// quer" on the Automações screen (A3), so both build the same things.
// The model format: trigger { tipo, config }, steps [{ tipo, config }],
// a condition with "sim" and "nao".
// ============================================================

export const AUTOMATION_GUIDE = `Gatilho = { "tipo": ..., "config": {...} }:
- lead_received — lead chegou (quiz, Meta, site, Google, Zapier). config: { "origens": ["nome do quiz ou da origem"], "etiquetas": ["…"], "rota": "…" } — tudo opcional; vazio = qualquer lead. A origem de um quiz é o NOME do quiz.
- first_inbound_message — primeira mensagem do contato. config: {}
- new_message_received — qualquer mensagem recebida. config: {}
- keyword_match — config: { "keywords": ["preço","valor"], "match_type": "contains" | "exact" }
- new_contact_created — contato novo. config: {}
- conversation_assigned — conversa atribuída. config: {}
- conversation_closed — atendimento concluído (conversa fechada). config: {}
- tag_added — config: { "etiqueta": "Nome da etiqueta" } (ou "tag_id")
- interactive_reply — cliente tocou num botão/lista. config: { "reply_ids": ["id-do-botao"] }
- customer_silent — FOLLOW-UP: a última mensagem da conversa é nossa e o cliente está em silêncio há um tempo. config: { "amount": 2, "unit": "hours" | "days", "only_open": true, "etiquetas": ["Nome"] (opcional), "stage_ids": ["<id da etapa>"] (opcional: só quem tem negócio aberto nessas etapas) }. Mínimo 1 hora, máximo 90 dias. Dispara uma vez por silêncio e para sozinho se o cliente responder.
- deal_stage_entered — negócio entrou numa etapa: { "pipeline_id": "<id>", "stage_id": "<id da etapa>" }
- deal_stuck — negócio parado numa etapa: { "stage_id": "<id da etapa>", "amount": 7, "unit": "hours" | "days" }
- deal_won / deal_lost — negócio ganho / perdido: { "pipeline_id": "<id>" } (opcional; vazio = qualquer funil)
- appointment_booked / appointment_no_show — horário marcado / cliente faltou: { "calendar_id": "<id da agenda>" } (opcional)
- date_reached — alguns dias depois de uma data: { "source": "deal_won", "days": 30 } (depois da venda) ou { "source": "contact_field", "field_id": "<id do campo>", "days": 0, "yearly": true } (aniversário: todo ano no dia)
- manual — SEQUÊNCIA: começa quando alguém inicia num contato (pela conversa, por Contatos, pela extensão ou pelo Harpi). Só mensagens, esperas e ações; sem condições; entre duas mensagens, espere pelo menos ${SEQUENCE_MIN_GAP_MINUTES} minuto.
Opções que valem para qualquer gatilho (no config): "stop_on_reply": true (depois de cada espera, para se o cliente escreveu; já vem ligado em customer_silent) e "send_window": "business_hours" (mensagens só no horário de atendimento; padrão em customer_silent, deal_stuck e date_reached) ou "any".
Não existe gatilho "por horário" (todo dia às X): isso é rotina do Harpi, não automação.

Passos = lista de { "tipo": ..., "config": {...} }; condição tem também "sim": [...] e "nao": [...]:
- send_message — { "text": "Olá {{ contato.primeiro_nome }}, …" }. Opcional: "fallback_template": { "template_name": "nome", "language": "pt_BR" } — na API oficial, fora da janela de 24h, manda esse modelo aprovado; sem ele, o envio é pulado.
- send_template — só API oficial: { "template_name": "nome_do_modelo", "language": "pt_BR" }
- add_tag / remove_tag — { "etiqueta": "Nome" } (add_tag cria a etiqueta se não existir)
- assign_conversation — { "mode": "round_robin" } (rodízio entre quem recebe conversas), { "mode": "specific", "agent_id": "<id da pessoa>" } ou { "mode": "team", "team_id": "<id do setor>" }
- update_contact_field — { "field": "company", "value": "…" }. Só aceita name, email, company ou um campo personalizado como "custom:<id do campo>". Temperatura e etiquetas não: para marcar o lead, use add_tag.
- create_deal — { "pipeline_id": "<id>", "stage_id": "<id da etapa>", "title": "Negócio de {{ contato.nome }}", "value": 0 }
- move_deal — move o negócio do contato (o do gatilho, se houver): { "pipeline_id": "<id>", "stage_id": "<id da etapa>" }
- create_task — { "title": "Ligar para {{ contato.nome }}", "due_in_days": 1, "assignee": "conversation_owner" } ou { …, "assignee": "specific", "user_id": "<id da pessoa>" }
- notify_member — aviso no sino do CRM: { "target": "conversation_owner" | "admins", "text": "…" } ou { "target": "specific", "user_id": "<id da pessoa>", "text": "…" }
- wait — { "amount": 1, "unit": "minutes" | "hours" | "days" }
- condition — { "subject": "customer_replied", "operand": "yes" | "no" } (o cliente escreveu desde que a automação começou; use depois de uma espera) | { "subject": "team_replied", "operand": "no" } (ninguém da equipe respondeu) | { "subject": "tag_presence", "etiqueta": "Nome" } | { "subject": "contact_field", "operand": "temperature", "value": "hot" } | { "subject": "message_content", "value": "texto" } | { "subject": "time_of_day", "operand": "08:00-18:00" } | { "subject": "business_hours", "operand": "closed" } (fora do horário de atendimento; "open" = dentro), com "sim" e "nao".
- send_webhook — { "url": "https://…" } (avise que manda dados para fora)
- close_conversation — {}
- agent_handoff — passa o contato ao agente de IA de uma função: { "role": "sdr", "instruction": "…" }
Variáveis nos textos: ${CONTACT_VARIABLES.map((v) => `{{ ${v} }}`).join(', ')}; em leads, {{ vars.primeiro_nome }} e {{ vars.origem }}; campos personalizados: {{ campo.<chave> }}.
Follow-up ("se não responder em 2 dias, manda outra; depois de mais 3, outra e avisa o vendedor"): gatilho customer_silent com as mensagens separadas por esperas (wait) e, no fim, notify_member. Ele já para quando o cliente responde.
Limites que o CRM aplica sozinho: no máximo 1 mensagem automática por dia e 3 por semana para quem não respondeu (somando os agentes de IA); quem pediu para não receber mensagens não recebe.
No WhatsApp pelo QR code, evite várias mensagens seguidas: espere entre elas. Na API oficial, fora da janela de 24h só passa modelo aprovado (send_template ou o fallback_template).`
