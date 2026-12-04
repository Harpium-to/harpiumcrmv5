# Notas técnicas do plano "CRM dia a dia"

Apoio de `docs/plano-crm-dia-a-dia.md`. Levantamento do código feito em 3/12/2026, na branch `feat/foto-agenda` (commit ae53c77). Os números de linha são daquele commit: conferir antes de editar.

## Lote A — Automações

### Modelo de dados

- `automations` (006, mais `account_id` em 017): `trigger_type`, `trigger_config` JSONB, `is_active` (padrão false), `execution_count`.
- `automation_steps`: árvore por `parent_step_id` + `branch` ('yes'|'no') + `position`. Conversão em `src/lib/automations/steps-tree.ts` (`insertSteps`, `replaceSteps`, `loadStepsTree`).
- `automation_logs`: uma linha por execução, com `steps_executed` JSONB e status `success|partial|failed`. Execução parada numa espera fica `partial`.
- `automation_pending_executions`: fila das esperas (`run_at`, `next_step_position`, `context`). Só a service role usa.
- Tipos em `src/types/index.ts:676-710` (gatilhos e passos) e `:861-879`.

### Gatilhos e quem dispara

| id | Dispara de |
|---|---|
| `new_message_received`, `first_inbound_message`, `keyword_match`, `interactive_reply`, `new_contact_created` | `src/app/api/whatsapp/webhook/route.ts:~851` e `src/lib/channels/inbound-dispatch.ts:~89` |
| `conversation_assigned` | `src/lib/atendimento/transferir.ts:~230` |
| `lead_received` | `src/lib/leads/events.ts:~101` |
| `manual` (sequência) | só `startSequence` em `src/lib/api/v1/sequences.ts:149` (extensão e Harpi) |
| `tag_added` | **ninguém** (só a rota genérica `src/app/api/automations/engine/route.ts`) |
| `time_based` | **ninguém**; a Harpi recusa (`tools/automacoes.ts:145`) |

- Rótulos: `messages/pt.json` em `Automations.builder.triggers` e `src/lib/automations/trigger-meta.ts`.

### Passos

- `send_message`, `send_buttons`, `send_list`, `send_template` (só API oficial: `src/lib/automations/meta-send.ts:114-120`).
- `add_tag`, `remove_tag`, `assign_conversation`, `update_contact_field`, `create_deal`.
- `wait`, `condition`, `send_webhook`, `close_conversation`, `agent_handoff`.
- Condições: `tag_presence`, `contact_field`, `message_content`, `time_of_day`, `business_hours` (`engine.ts:837-885`; horário da empresa em `src/lib/automations/time-conditions.ts`).
- Não existem: mover negócio, criar tarefa, avisar membro, enviar mídia.

### Motor

- `src/lib/automations/engine.ts`: `runAutomationsForTrigger` (:75), `executeStepsFrom` (:326), `resumePendingExecution` (:151), `runStep` (:440-776).
- Espera: grava em `automation_pending_executions` e para (:361-387).
- Cron: `GET /api/automations/cron`, com `x-cron-secret`. Drena 50 pendentes por rodada, `maxDuration` 60s. A mesma rodada faz lembretes de tarefa, mensagens agendadas, agenda, Google, quiz, respostas pendentes da IA, SLA, Radar, agentes e rotinas da Harpi.
- Parar se respondeu: `customerRepliedSinceStart` (:222-256), só para `manual` com `trigger_config.stop_on_reply`.
- Descadastro: conferido no retorno de espera só para `manual` e `lead_received` (:189-197). Helpers em `src/lib/contacts/opt-out.ts`.
- Janela de 24h: não conferida. A lógica existe em `outsideServiceWindow` (`src/lib/agents/limites.ts:47`) e em `src/lib/agenda/messages.ts:13-17`.
- IA em silêncio: `src/lib/ai/auto-reply.ts:~472` pula quando há automação ativa de `new_message_received` ou `keyword_match`.
- Limites de sequência: 100 inícios por conta em 24h, uma por contato, 1 minuto entre mensagens (`sequences.ts:30`, `validate.ts:58`).

### Modelos prontos

- `src/lib/automations/templates.ts`: `welcome_message`, `out_of_office`, `lead_qualifier`, `follow_up_reminder` (o que dispara errado: `new_message_received` + espera de 1 dia + mensagem).
- Presets do Primeiros passos: `src/lib/setup/welcome.ts:178-262` (`followUpAutomation` reusa o modelo). Criados sempre desligados em `src/lib/setup/welcome-store.ts:207`.
- Pacotes de nicho da agência: migration 053 e `src/app/agencia/modelos/*`.

### Editor

- `src/components/automations/automation-builder.tsx` (2061 linhas): lista vertical de cartões, "+" abre o menu dos 14 passos, setas para reordenar.
- Páginas: `src/app/(dashboard)/automations/page.tsx` (lista e "Modelos de início rápido"), `/new` (aceita `?template=`), `/[id]/edit`, `/[id]/logs`.
- API: `src/app/api/automations/route.ts` (valida só quando `is_active`), `[id]/route.ts`, `[id]/duplicate`.

### Harpi (criar por conversa)

- `src/lib/assistente/tools/automacoes.ts`:
  - `criar_automacao` (:301), com `buildDraft` (:139) resolvendo nomes de etiqueta e validando;
  - `editar_automacao` (:392), `ligar_desligar_automacao` (:508), `iniciar_sequencia` (:579), `agendar_mensagem` (:626).
- Texto legível: `describeTrigger`, `describeSteps`, `stepsSendToCustomer` em `tools/descrever.ts`.
- Guia no prompt: `src/lib/assistente/prompt.ts:56-87`. A linha :85 diz que não existe "respondeu ou não" e a :50 que `time_based` não roda. Atualizar junto com A2 e A5.
- Padrão de confirmação: `prepare` → cartão `Preview` → `execute` → `undo` (`types.ts:25-93`, `policy.ts:39`, `actions.ts`).
- Exemplo de "frase vira configuração": `draftAgent` em `src/lib/agents/factory.ts:199`.
- Chamadas de IA: `toolChat` (`src/lib/ai/tool-chat.ts:75`) e `generateReply` (`src/lib/ai/generate.ts:25`), com a chave de `ai_configs` (`loadAiConfig`, `src/lib/ai/config.ts:39`).

### O que já faz follow-up (para não duplicar)

- Rondas dos agentes: `src/lib/agents/rondas*.ts` e `rondas-catalogo.ts` (`conversas_sem_resposta`, `lead_sem_contato`, `orcamento_parado`, `cliente_sumido`, `reuniao_sem_confirmacao`, `falta_na_agenda`, `pos_venda`).
- Limite proativo: `PROACTIVE_LIMITS` (1 por dia, 3 por semana) e a tabela `agent_proactive_sends` (082).
- Mensagem agendada: 064, `src/lib/scheduled/messages.ts`, com `only_if_no_reply`.
- Radar: `radar_cooling_leads()` (080) e `src/lib/radar/painel.ts`.

### Onde uma sugestão pode aparecer

- Aviso da Harpi: `src/lib/assistente/attention.ts`.
- Radar: `radar_alerts` e o resumo semanal (`src/lib/radar/resumo.ts`).
- Notificações: `NotificationType` em `src/types/index.ts:411-430` (o CHECK do banco cresce a cada migration, a última em 080).
- Não existe hoje nenhuma tabela ou detecção de sugestão.

## Lote B — Custos

### IA

- Tabela `ai_usage_log` (033): `account_id`, `conversation_id`, `mode`, `provider`, `model`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `created_at`. Sem agente, sem origem, sem custo, sem tokens de cache. SELECT só para admin.
- CHECK de `mode`: `auto_reply`, `draft`, `assistant` (074), `context` (088).
- Quem grava, por `logAiUsage` (`src/lib/ai/usage.ts:31`):

  | Origem | Arquivo | mode gravado |
  |---|---|---|
  | Rascunho na conversa | `src/app/api/ai/draft/route.ts:130` | draft |
  | Sugestão de negócio | `src/app/api/ai/deal-suggestion/route.ts:134` | draft |
  | Analista dos relatórios | `src/app/api/reports/ask/route.ts:81` | draft |
  | Resumo do Radar | `src/lib/radar/resumo.ts:294` | draft |
  | Tarefa de análise do agente | `src/lib/agents/runner.ts:693` | draft |
  | Resposta automática | `src/lib/ai/auto-reply.ts:750` | auto_reply |
  | Agente (mensagem e laço) | `runner.ts:460`, `src/lib/agents/loop.ts:423` | auto_reply |
  | Harpi e rotinas | `src/lib/assistente/loop.ts:134` | assistant |
  | Contexto do contato | `src/app/api/conversations/[id]/contexto/route.ts:116` | context |

- Não gravam uso: playground (`src/app/api/ai/playground/route.ts:113`), fábrica de agentes (`factory.ts:203`), embeddings (`src/lib/ai/embeddings.ts`, usados em `knowledge.ts:55,113` e `src/lib/agents/memory.ts`).
- Cache: a Anthropic soma leitura e criação de cache em `prompt_tokens` (`tool-chat.ts:204-216`). Os `cached_tokens` da OpenAI nunca são lidos (`tool-chat.ts:384`, `providers/openai.ts:63`). Normalização em `providers/shared.ts:22-38`.
- Custo: `agents.cost_usd` e `agent_tasks.cost_usd` (045) só recebem `args.costUsd ?? 0` em `src/lib/agents/tasks.ts:186`. O cartão "Custo por agente" lê isso (`relatorios/page.tsx:510-538`, `src/lib/reports/queries.ts:508-555`, CSV em `export.ts:250`).
- Preços: não há tabela. Só texto nos `hint` de `MODEL_OPTIONS` (`src/lib/ai/models.ts:20-41`). Conferir os preços nas páginas oficiais ao montar a tabela.
- Tela atual: `src/components/agents/ai-usage.tsx`, em `/agents?tab=setup`, com `GET /api/ai/usage`.
- Teto: `agents.daily_token_cap` (082), aplicado em `loop.ts:127-143`, sem tela.

### WhatsApp oficial

- Envio: `src/lib/whatsapp/meta-api.ts` (`sendTemplateMessage` :470), pelo caminho `sendMessageToConversation` (`src/lib/whatsapp/send-message.ts`, modelo em :354, insert em :473).
- Webhook: `src/app/api/whatsapp/webhook/route.ts`. Tipo do status em :86-91 (sem `pricing`), `handleStatusUpdate` em :404-482.
- `messages` não tem `account_id`, provedor, categoria do modelo nem horário de entrega.
- Disparos: gravam `broadcast_recipients` (`whatsapp_message_id`, `sent_at`, `delivered_at`, `read_at`) e contadores em `broadcasts`. Não gravam `messages`. Laço no cliente em `src/hooks/use-broadcast-sending.ts:477`; servidor em `src/lib/whatsapp/broadcast-core.ts:294`.
- Outros que mandam modelo pago: ação `send_template` das automações (`meta-send.ts:168`), confirmação e lembrete da agenda (`src/lib/agenda/messages.ts:183-207`), caixa de entrada e `POST /api/v1/messages`.
- Modelos: `message_templates.category` (`Marketing|Utility|Authentication`). Sincronização em `src/app/api/whatsapp/templates/sync/route.ts:184`. O webhook de modelos (`src/lib/whatsapp/template-webhook.ts`) não trata `template_category_update`.
- Token e conta: `whatsapp_config.access_token` (cifrado, `src/lib/whatsapp/encryption.ts`) e `whatsapp_config.waba_id`. Sem token de plataforma.
- Graph API em v21.0 (`meta-api.ts:12`). Nenhuma chamada a `pricing_analytics`.
- Relatório da Meta: `GET /{waba_id}/pricing_analytics`, com `start`, `end`, `granularity` (HALF_HOUR, DAILY, MONTHLY), `metric_types` (VOLUME, COST) e `dimensions` (PHONE, COUNTRY, PRICING_TYPE, PRICING_CATEGORY, TIER). O custo não vem para contas na linha de crédito de um parceiro.
- No webhook de status, o objeto `pricing` traz `pricing_model` (PMP), `type` (por exemplo `regular`, `free_customer_service`) e `category`. O campo `billable` vai ser descontinuado.

### Onde a tela pode viver

- Relatórios: `src/app/(dashboard)/relatorios/page.tsx`, dados em `src/lib/reports/queries.ts`, exportação em `/api/reports/export`. Gráficos: `recharts` via `src/components/tremor/bar-chart.tsx`, `day-bars.tsx`, `category-bars.tsx`.
- Agência: `agencia_platform_usage()` (052), `src/lib/agencia/health.ts`, `panel.ts`, `totals.ts`. API da plataforma em `docs/api-plataforma.md`.
- Moeda: `src/lib/currency.ts` (`formatCurrency`). Não há cotação do dólar em lugar nenhum.

## Lote C — Dia a dia

- **Menu:** `src/lib/nav.ts:76-94` e `src/components/layout/rail.tsx` (limite de 14 itens no comentário de `rail.tsx:51`).
- **Atalhos globais:** só ⌘J (`src/components/assistente/harpi.tsx:168`) e ⌘/ no compositor.
- **Caixa de entrada:**
  - lista em `src/components/inbox/conversation-list.tsx` (filtros em :131-141; busca só no cliente em :317; carrega tudo em :200);
  - conversa em `message-thread.tsx` (carrega todas as mensagens em :356; `STATUS_OPTIONS` em inglês em :170);
  - tooltip com o status cru em `conversation-list.tsx:806`;
  - contador da aba em `src/hooks/use-waiting-conversations.tsx:209`.
- **Painel do contato:** `src/components/inbox/contact-sidebar.tsx` (sem tarefas nem mensagens agendadas).
- **Tarefas:** `contact_tasks` (060), tela única em `src/components/contacts/contact-tasks.tsx`, lembrete por `emit_task_reminders()`, API `/api/v1/tasks`.
- **Mensagens agendadas:** só listadas em `src/components/contacts/contact-detail-view.tsx:641`.
- **Contatos:** `src/app/(dashboard)/contacts/page.tsx` (25 por página; seleção em massa só exclui, em :528).
- **Funil:** `src/components/pipelines/pipeline-board.tsx` (total da coluna em :109, soma todos), `deal-card.tsx`, `deal-form.tsx:280` (perdido sem motivo); a página carrega todos os negócios (`pipelines/page.tsx:104`).
- **Painel:** `src/app/(dashboard)/dashboard/page.tsx`, com `QuickActions` (só links) em `src/components/dashboard/quick-actions.tsx`.
- **Notificações:** `src/components/layout/notifications-bell.tsx`. Sem Notification API, som, manifest ou service worker.
- **Configurações:** `src/components/settings/settings-sections.ts:30-80` (17 abas; o filtro por papel citado no comentário não existe).
- **Modelos do WhatsApp:** idioma padrão `en_US` em `src/components/settings/template-manager.tsx:83,95,220`.
- **Harpi:** mapa de telas em `src/lib/assistente/page.ts:19-35`, sem `/radar`.
- **Textos fixos em português fora do i18n:** `leads/page.tsx`, `radar-view.tsx`, `transfer-dialog.tsx`, `ai-pending-reply.tsx`, trechos de `message-thread.tsx:1114-1144`.
