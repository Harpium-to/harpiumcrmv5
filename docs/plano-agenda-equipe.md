# Plano: agenda da equipe, arrastar para remarcar, recorrência e duração padrão

Data: 3 de dezembro de 2026. Status: **plano aprovado inteiro; Fases 0 a 5 prontas** no branch `feat/agenda-equipe` (fora do ar). Falta aplicar a migration 089 no banco de produção e fazer o merge (um deploy só).

Pedido: ver a agenda de vários profissionais juntos (como a folha impressa do estúdio, com o nome e o título), arrastar como no Google Agenda para marcar e remarcar, avisar o cliente quando remarcar (automático ou semiautomático), repetir horários, escolher a duração padrão (30, 40, 50 min) e corrigir o contraste do modo claro e os nomes quebrados nas Configurações.

## A referência: a folha do estúdio

A folha da quinta, 3 de dezembro, é uma grade: **uma coluna por profissional** (Matheus, Ricardo, Luis, Cosme de manhã; Matheus, Gabriel, André, Wanderson à tarde), **uma linha a cada 30 minutos** (05:00 às 11:00 e 16:00 às 19:00). Cada célula tem o **nome do cliente e um código** (73C, 111B, 25B…). Cinza escuro é horário sem atendimento. Rosa e amarelo marcam tipos de horário. Encaixes são escritos à mão na margem.

## O que já existe

| Pedido | Hoje no CRM | O que falta |
|---|---|---|
| Ver todos juntos | A visão **Dia** já põe uma coluna por agenda | Ninguém acha (o padrão é Semana, de uma agenda só). Uma linha de 30 min tem 28 px: só cabe o nome, o título some. Não dá para escolher quem aparece nem imprimir |
| Nome + título | O título aparece só em horários de 40 min ou mais | Mostrar sempre, em duas linhas ou "Nome · título" |
| Arrastar | Clicar num horário vazio abre "Agendar" | Arrastar para marcar um intervalo, mover, mudar de profissional, esticar a duração |
| Avisar ao remarcar | Se a agenda tem "Confirmação" ligada, ao mudar o horário o CRM reenvia a confirmação ("está marcado para…") sozinho | Não diz que foi remarcado, não pergunta antes, não dá para editar o texto na hora |
| Recorrência | Não existe | Tudo |
| Duração padrão | Existe por agenda: engrenagem ⚙ → editar a agenda → **Duração padrão** (10 a 120 min, com 40 e 50) | Difícil de achar. E o mesmo número decide a grade: com 50 min os horários livres ficam 08:00, 08:50, 09:40… |

## Fase 0. Nomes quebrados e contraste do modo claro (pronta)

- **Configurações:** "Settings.sections.atendimento / radar / assistente" agora aparecem como **Atendimento e setores**, **Radar** e **Harpi (assistente)** (português e inglês). O botão de excluir passo das automações mostrava "Automations.builder.delete": agora é **Excluir**. Uma varredura do código não achou outras chaves faltando.
- **Contraste:** a causa era o tema padrão (Areia). A cor de destaque dele é um creme feito para o modo escuro. No modo claro, tudo o que usa essa cor (ícones de Novo contato e Nova automação, "+45 vs ontem", "Ver tudo", "Abrir", item selecionado nas Configurações, botões) ficava creme sobre quase branco: contraste 1,2 para 1. No modo claro o destaque agora vira o marrom café (9 para 1). Âmbar, esmeralda, cobalto e rosa ganharam um tom mais escuro só no modo claro.
- As cores de status claras demais (amarelo, verde, vermelho, azul pálidos, usadas em uns 250 lugares) ganham o tom escuro da mesma cor no modo claro. O modo escuro não mudou.

Conferido no navegador nos dois modos. Sem migration.

## Fase 1. Agenda da equipe (sem migration)

- **Três visões:** **Equipe** (o dia, uma coluna por profissional, como a folha), **Semana** e **Lista do dia**. A tela abre em Equipe quando o CRM tem mais de uma agenda.
- **Quem aparece:** chips com a cor de cada profissional para ligar e desligar colunas, e a opção "Só quem atende neste dia" (a tarde da folha tem outra equipe). Fica salvo por pessoa.
- **Semana com vários profissionais:** cada atendimento na cor da sua agenda, lado a lado quando coincidem, como no Google Agenda.
- **Cartão do horário:** **nome** em negrito e **título** embaixo (ex.: "Ana Lúcia" / "25B"). Em horários curtos, "Ana Lúcia · 25B" numa linha. Ícone de status (confirmado, aguardando) continua.
- **Grade mais alta e com zoom:** a altura se ajusta para caber duas linhas num horário de 30 min, com botões − e + (salvos por pessoa). Linhas leves a cada 30 min e mais fortes a cada hora. Nome dos profissionais e coluna das horas ficam fixos ao rolar.
- **Imprimir o dia:** uma folha A4 deitada igual à do estúdio (profissionais nas colunas, horários nas linhas, nome e título), para quem ainda quer o papel na prancheta.

## Fase 2. Arrastar como no Google Agenda (sem migration)

- **Arrastar no vazio** marca um intervalo (de 15 em 15 min) e abre "Agendar" com o início e a duração já preenchidos. Clique simples continua usando a duração padrão.
- **Arrastar um atendimento** muda o horário, o dia (na Semana) ou o profissional (na Equipe). Enquanto arrasta aparece o novo horário.
- **Puxar a borda de baixo** muda a duração.
- Bloqueios também se arrastam. Cancelados e realizados não. Quem só visualiza não arrasta.
- Horário ocupado: o cartão volta e aparece "Horário ocupado: Ana, 10:00 às 10:30". Fora do expediente pode (encaixe), com aviso.
- Ao soltar sem aviso ao cliente: salva na hora com **Desfazer** por alguns segundos.
- No celular: segurar para arrastar.
- O Google Agenda do profissional recebe o novo horário pela sincronização que já existe.

## Fase 3. Avisar o cliente ao remarcar (migration 089)

Nova opção em cada agenda, **"Quando remarcar"**:

- **Não avisar.**
- **Perguntar antes (semiautomático):** ao soltar ou salvar, abre um quadro com a mensagem pronta e editável. Botões **Remarcar e avisar** e **Só remarcar**.
- **Avisar sozinho (automático):** remarca e manda. Aparece "Ana foi avisada no WhatsApp".

Texto padrão, editável na agenda: "Olá, {nome}! Seu horário com {agenda} foi remarcado para {dia}, {data}, às {hora}. Se não puder, é só responder aqui." Variáveis novas: {data_anterior} e {hora_anterior}.

- Substitui o reenvio da confirmação ao mudar o horário: o cliente recebe **uma** mensagem, a de remarcação. O lembrete continua indo antes do novo horário.
- Na API oficial, fora da janela de 24 horas, só vai com modelo aprovado (como a confirmação e o lembrete já fazem). A agenda ganha o campo do modelo de remarcação.
- Banco: `calendars.reschedule_mode`, `reschedule_text`, `reschedule_template`, `reschedule_template_language`; `calendar_events.previous_starts_at` (o gatilho guarda o horário antigo ao mover); `claim_calendar_notifications` passa a escolher o texto de remarcação.

## Fase 4. Recorrência (migration 089, a mesma)

- No "Agendar", **Repetir:** não repete · toda semana · a cada 2 semanas · todo mês · personalizado (dias da semana, ex.: seg, qua e sex). **Termina:** em uma data, depois de N vezes, ou sem data.
- Cada repetição vira um atendimento de verdade, ligado à série. Assim tudo o que já existe vale para cada um: conflito de horário, status, confirmação, lembrete, Google, link público de agendamento, agentes de IA.
- Sem data de fim: o CRM mantém as próximas 12 semanas criadas e completa todo dia.
- Datas ocupadas na criação: "3 das 24 datas já estão ocupadas (12/01, 26/01, 09/02). Criar as outras 21?"
- Mover, editar ou cancelar uma repetição pergunta: **Só este · Este e os próximos · Todos**.
- Mensagens: uma confirmação só, para a série ("toda segunda às 06:00, a partir de 08/12"). Lembrete antes de cada um.
- Banco: tabela `calendar_series` (regra, fim, até onde já criou), `calendar_events.series_id`, função que completa as séries, chamada pelo agendador que já roda.

## Fase 5. Duração padrão mais fácil (migration 089, a mesma)

- Separar **Duração do atendimento** (30, 40, 50 min…) de **Horários começam a cada** (15, 30 ou 60 min). Uma agenda de 50 min passa a oferecer 08:00, 09:00, 10:00, e não 08:50, 09:40. Banco: `calendars.start_step_minutes`.
- **Agenda** vira uma seção nas Configurações (ao lado de Atendimento e setores), com as agendas, a duração, os horários e as mensagens. A engrenagem na tela da agenda continua.
- Opcional, se fizer sentido para os clientes: **tipos de atendimento** (Treino 50 min, Avaliação 60 min, Aferir pressão 15 min). Escolher o tipo no "Agendar" preenche o título e a duração.

## Ordem sugerida

1. Fase 0 (pronta) + Fase 1 + Fase 2: uma entrega, sem migration.
2. Fases 3, 4 e 5: uma entrega, com a migration 089 aplicada antes do merge.

Duas idas ao ar no total, por causa dos créditos do Netlify.

## Decisões para você

1. **Duração:** basta separar duração e grade e pôr a Agenda nas Configurações, ou quer também os **tipos de atendimento**?
2. **O código da folha (73C, 25B):** é de cada horário (vai no título) ou é fixo do cliente (ficha, armário, plano)? Se for fixo, o cartão pode mostrar um campo do contato e ninguém precisa digitar a cada vez.
3. **Recorrência:** sua mensagem cortou em "para quando tiver va…". O caso principal é o cliente com horário fixo toda semana?
4. **Remarcar:** qual modo vem ligado nas agendas novas? Sugestão: **Perguntar antes**.

## Como ficou (Fases 1 a 5)

Decisões em aberto seguiram as sugestões: o código (73C) vai no **título**; o caso principal da recorrência é o horário fixo toda semana; agendas novas vêm em **Perguntar antes**; **tipos de atendimento** ficaram de fora.

- **Visões:** Equipe (ou Dia, com uma agenda só), Semana e Lista. Chips por profissional (clique liga e desliga, dois cliques deixa só um, "Mostrar todos"), "Só quem atende no dia" e zoom − / + ficam salvos neste aparelho. Na Equipe, clicar no nome de um profissional abre a semana dele. Na Semana com vários, cada um na sua cor, lado a lado. Imprimir o dia: folha A4 deitada, uma linha a cada 30 min.
- **Arrastar:** no vazio marca o intervalo; no cartão move (outro horário, outro dia, outro profissional); a borda de baixo muda a duração. Horário ocupado volta com "Horário ocupado: Ana, 10:00 às 10:30". No celular, segurar para arrastar.
- **Remarcar e avisar:** por agenda, em "Quando remarcar": Perguntar antes (abre a mensagem pronta para editar, com Avisar no WhatsApp, Não avisar e Desfazer remarcação), Avisar o cliente sozinho, ou Não avisar. Quem já recebeu a confirmação não recebe outra ao remarcar: recebe o aviso de remarcação. Movido minutos depois de marcar (a confirmação ainda não foi), vai só a confirmação do novo horário. Movido duas vezes antes de avisar, o "antes" é o horário que o cliente conhece; desfeito, não há o que avisar. Agendas que já confirmavam começam em "Avisar sozinho", para continuarem avisando como antes.
- **Repetir:** toda semana, a cada 2 semanas, todo mês ou personalizado (dias e intervalo); até uma data, N vezes ou sem fim (12 semanas criadas, o agendador cria as seguintes). Antes de criar, diz quais datas estão ocupadas e pergunta se marca as outras. Mudar, cancelar ou apagar uma repetição pergunta Só este · Este e os próximos · Todos. Só a primeira recebe confirmação ("Esse horário se repete toda segunda às 06:00"); o lembrete vai antes de cada uma.
- **Horários começam:** "Igual à duração" ou a cada 10, 15, 20, 30 min ou hora cheia. Vale para os horários livres da tela, do link público e dos agentes de IA.
- **Configurações › Agenda:** lista as agendas com duração, início dos horários e mensagens, e abre o mesmo formulário.
- **Banco (089):** `calendars.reschedule_mode/_text/_template/_template_language`, `calendars.start_step_minutes`, `calendar_events.previous_starts_at/reschedule_notice_at/reschedule_notice_error/series_id`, tabela `calendar_series`, funções `calendar_series_dates/_create/_apply/_extend` e `claim_calendar_reschedule`; `claim_calendar_notifications` e o gatilho `calendar_events_guard` refeitos. Testes em `supabase/tests/agenda-equipe.test.ts`.
