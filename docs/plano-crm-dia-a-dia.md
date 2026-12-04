# Plano: CRM mais simples no dia a dia, automações por conversa e aba de Custos

Escrito em 3/12/2026. **Aprovado em 3/12/2026, inteiro, com as propostas das 11 decisões.**

**Andamento:**
- Lote A (A1 a A5) feito em 3/12/2026, na branch `feat/automacoes-faceis`, com a migration 093.
- Lote B (B1 a B3) feito em 4/12/2026, na branch `feat/custos` (parte da do lote A), com a migration 094.
- Lote C (C1 a C8) feito em 4/12/2026, na branch `feat/dia-a-dia` (parte da do lote B), com a migration 095.
- **No ar desde 4/12/2026:** as migrations 091 a 095 foram aplicadas em produção, em ordem, e os PRs #69, #68 e #67 entraram no #66, que foi para a main num deploy só.
- Falta, à mão: assinar o campo `template_category_update` no webhook do app da Meta e preencher os preços do WhatsApp por categoria em /agencia/custos. A transcrição automática começa desligada em todos os CRMs.

## O que foi pedido

1. Uma revisão do CRM e uma lista do que mudar para ele ficar mais usável no dia a dia, mais simples, mais eficiente e mais inteligente.
2. Automações fáceis de fazer: o CRM identificar automações que valem a pena, e a pessoa falar o que quer para ele criar (follow-up, por exemplo).
3. Uma aba de custos, para acompanhar o gasto com IA e com a API oficial do WhatsApp.
4. Fazer o plano inteiro agora. A implementação começa depois, se você autorizar.

## Como a revisão foi feita

- Pelo código, na versão que já inclui o PR #66 (foto, vagas, áudio, etiquetas e atalhos).
- Os pontos marcados com **(conferido)** eu abri no código e confirmei. Os outros vieram do levantamento e são conferidos de novo na hora de implementar.
- **Não vi as telas com dados reais:** o navegador que eu uso não está logado no CRM.

## A lista, em ordem de prioridade

Tamanho: P é coisa de um dia, M de alguns dias, G de uma a duas semanas.

| # | Item | O que resolve | Tamanho | Banco |
|---|---|---|---|---|
| **A1** | Consertos nas automações | Modelo de follow-up que dispara errado e gatilhos que nunca rodam | P | não |
| **A2** | Follow-up de verdade | "Cliente não respondeu há X" vira gatilho, com parada automática quando ele responde | M | sim |
| **A3** | "Descreva o que você quer" | Criar automação falando, direto na tela de Automações | M | não |
| **A4** | Sugestões de automação | O CRM nota trabalho repetido e propõe a automação pronta | M | sim |
| **A5** | Funil e agenda nas automações | Gatilhos de etapa do funil e de agenda; ações de mover negócio, criar tarefa e avisar a equipe | M | não |
| **B1** | Custo de IA medido | Cada chamada de IA passa a ter valor em dinheiro e a dizer de onde veio | M | sim |
| **B2** | Custo do WhatsApp oficial | Valor real cobrado pela Meta, por dia e por categoria | M | sim |
| **B3** | Tela Custos, visão da agência e orçamento | Um lugar só para ver, comparar e ser avisado | M | sim |
| **C1** | "Meu dia" e tarefas | Cada pessoa abre o CRM e vê o que precisa fazer hoje | G | sim |
| **C2** | Caixa de entrada mais ágil | Adiar, marcar como não lida, agendar mensagem, nota interna, atalhos | G | sim |
| **C3** | Avisos | Som e notificação quando chega mensagem; contador de não lidas na aba | P | não |
| **C4** | Busca global e botão "Novo" | Achar qualquer contato, conversa ou negócio com ⌘K | M | não |
| **C5** | Funil | Dias parado no cartão, próxima tarefa, motivo de perda, filtros | M | sim |
| **C6** | Contatos | Ações em massa, filtros, segmentos salvos, juntar duplicados | M | não |
| **C7** | Mais inteligente | Áudio recebido vira texto; próxima ação sugerida na conversa | M | sim |
| **C8** | Polimento e desempenho | Textos em inglês, listas que carregam tudo de uma vez, Configurações por papel | M | não |

Ordem proposta: lote A (automações), depois lote B (custos), depois lote C começando por C3, C1 e C2.

---

## Lote A — Automações

### Como está hoje

- **A Harpi já cria automação por conversa.** Você descreve, ela monta, mostra um cartão para confirmar e a automação nasce desligada. Só que isso fica no bot do canto: a tela de Automações não oferece esse caminho.
- **O modelo "Lembrete de retorno" dispara errado (conferido).** Ele promete "manda um lembrete se o contato não respondeu em 24 horas", mas manda 24 horas depois de toda mensagem recebida, mesmo que o cliente já tenha voltado a falar ou que alguém já tenha atendido. É o modelo que o Primeiros passos cria nos CRMs novos (desligado).
- **Não existe o gatilho "cliente não respondeu há X".** Também não existe a condição "respondeu ou não". Hoje esse tipo de acompanhamento só existe nas rondas dos agentes de IA.
- **"Parar se o cliente responder" só vale para sequências disparadas à mão (conferido).** E uma sequência só começa pela extensão do Chrome ou pela Harpi. Nenhuma tela do CRM inicia uma.
- **Dois gatilhos aparecem na lista e nunca disparam (conferido):** "Etiqueta adicionada" e "Baseado em tempo".
- **Automação que responde a toda mensagem cala a IA (conferido).** Com uma automação ativa de "Nova mensagem" ou "Palavra-chave", a resposta automática da IA fica em silêncio. O modelo de lembrete atual usa esse gatilho.
- **Fora da janela de 24 horas da API oficial, a mensagem da automação simplesmente falha.** A automação não troca para um modelo aprovado.
- **Descadastro:** só é conferido em sequências e em "Lead recebido". Nos outros gatilhos, a mensagem sai mesmo para quem pediu para não receber.
- **Faltam peças de funil e agenda:** não há gatilho de etapa do funil nem de agenda, e não há ação de mover negócio, criar tarefa ou avisar alguém.
- **Montar um follow-up de 3 mensagens hoje leva uns 15 a 18 cliques**, mais uns 8 campos preenchidos.

### A1 — Consertos (sem banco)

1. **"Lembrete de retorno" sai da lista de modelos** até o A2 trazer o gatilho certo. Quem já tem uma automação criada por ele vê um aviso na tela, com o botão "Trocar pelo follow-up novo" (depois do A2).
2. **"Etiqueta adicionada" passa a disparar** em todos os lugares onde uma etiqueta entra: conversa, painel do contato, Contatos, Harpi, agentes, API e a ação "Adicionar etiqueta" de outra automação (com trava contra laço).
3. **"Baseado em tempo" some da lista** enquanto não funciona. No A5 ele volta como gatilhos claros.
4. **Descadastro vale para todo envio** de automação, em qualquer gatilho.
5. **Janela de 24 horas:** a ação "Enviar mensagem" ganha "Fora da janela de 24h, usar o modelo…". Sem modelo escolhido, a automação pula o envio e registra o motivo, em vez de falhar calada.

### A2 — Follow-up de verdade

1. **Gatilho novo: "Cliente sem responder".**
   - Dispara quando a última mensagem da conversa é nossa e o cliente está em silêncio há X horas ou dias.
   - Filtros: só conversas abertas, etiqueta, etapa do funil.
   - Dispara uma vez por silêncio. Se o cliente responde e some de novo, conta de novo.
   - Não cala a IA, porque não é uma resposta a mensagem.
2. **"Parar se o cliente responder" em qualquer automação que tenha espera**, ligado por padrão no follow-up.
3. **Condição nova: "Cliente respondeu?"**, para dar caminhos diferentes depois de uma espera.
4. **Horário de envio:** "só no horário de atendimento". Mensagem que cairia às 23h espera a empresa abrir.
5. **Limite por contato:** no máximo 1 mensagem automática por dia e 3 por semana, somando automações e agentes de IA. É o limite que os agentes já seguem, e evita que os dois cobrem o mesmo cliente.
6. **Iniciar sequência pelo CRM:** botão "Iniciar sequência" na conversa e em Contatos (para vários de uma vez), com "Parar" à vista.
7. **Receitas prontas**, já com a lógica certa:
   - follow-up em 3 toques (1, 3 e 7 dias);
   - orçamento enviado sem resposta;
   - lead novo sem primeiro contato;
   - faltou ao horário marcado (depende do A5);
   - pós-venda (depende do A5).

### A3 — "Descreva o que você quer", na tela de Automações

1. **Uma caixa no topo de Automações:** "O que você quer automatizar?", com exemplos clicáveis.
   - Exemplo: "Se o cliente não responder o orçamento em 2 dias, manda um lembrete. Depois de mais 3 dias, manda outro e avisa o vendedor."
2. **O CRM mostra o que entendeu em português**, não em caixinhas: "Quando… Depois… Para se…". Usa o mesmo motor da Harpi, que já valida etiquetas, funis e modelos.
3. **Pergunta o que falta em vez de adivinhar:** qual etiqueta, qual etapa, qual modelo aprovado (na API oficial).
4. **Ajustar falando:** "muda o segundo para 5 dias", "tira o emoji".
5. **Testar antes de ligar:**
   - "Simular" escolhe um contato e mostra a linha do tempo do que sairia e quando;
   - "Enviar teste para o meu número".
6. **Sempre nasce desligada**, com "Abrir no editor" para quem quiser mexer nos detalhes.
7. **No editor:** um resumo em português no topo de cada automação e o botão "Mudar com palavras".
8. **Resultado de cada automação:** quantas começaram, quantas mensagens saíram, quantos clientes responderam depois, quantas pararam porque o cliente respondeu, e as falhas.
9. **Sem chave de IA configurada**, a caixa mostra as receitas prontas no lugar.

### A4 — Sugestões: o CRM identifica automações

1. **Uma vez por semana o CRM procura padrões** nos últimos 30 dias. É uma consulta ao banco, sem custo de IA.
2. **O que ele procura:**
   - muitos clientes que ficaram sem responder depois da nossa última mensagem, sem follow-up ligado;
   - a mesma mensagem digitada à mão muitas vezes (vira sugestão de resposta rápida);
   - a mesma primeira resposta para quem chega (vira boas-vindas);
   - mensagens fora do horário que só são respondidas no dia seguinte;
   - leads que demoram a receber o primeiro contato;
   - negócios que ficam parados na mesma etapa;
   - faltas na agenda sem remarcação;
   - venda fechada sem nenhum contato depois.
3. **Cada achado vira um cartão com número e proposta.**
   - Exemplo: "23 clientes ficaram sem resposta depois do orçamento neste mês. Quer um follow-up automático?"
   - Botões: "Ver como ficaria" (abre a automação pronta, desligada), "Agora não" e "Não sugerir mais".
   - Quando faz sentido, o cartão oferece os dois jeitos: mensagens fixas (automação) ou a IA escrevendo cada uma (agente).
4. **Onde aparece:** no topo de Automações, no aviso da Harpi e no resumo semanal do Radar. No máximo 2 sugestões novas por semana, para não virar ruído.
5. **Depois de aceita:** o cartão vira resultado. Exemplo: "Esse follow-up trouxe 7 respostas em 30 dias."

### A5 — Funil e agenda nas automações

1. **Gatilhos novos:**
   - negócio entrou na etapa X;
   - negócio parado há N dias numa etapa;
   - negócio ganho ou perdido;
   - horário marcado;
   - cliente faltou;
   - atendimento concluído;
   - N dias depois de uma data (da venda, ou de um campo do contato, como aniversário).
2. **Ações novas:** mover negócio de etapa, criar tarefa para alguém, avisar uma pessoa da equipe.

---

## Lote B — Custos

### Como está hoje

- **IA:**
  - o CRM guarda os tokens e o modelo de cada chamada, mas nenhum valor em dinheiro, e não existe tabela de preços;
  - cinco funções diferentes são gravadas com o mesmo rótulo ("rascunho"), então não dá para saber quanto custou cada uma;
  - a base de conhecimento, o teste de agente e a fábrica de agentes não registram uso;
  - a única tela é um cartão de tokens em Agentes › Configuração, só para admin.
- **"Custo por agente" em Relatórios mostra sempre zero (conferido).** O campo existe, mas nada o preenche.
- **Quem paga a IA:** a chave de IA é de cada cliente. Não há chave da plataforma.
- **WhatsApp oficial:**
  - a Meta manda, no aviso de entrega de cada mensagem, se ela foi cobrada e em qual categoria. O CRM descarta essa parte (conferido);
  - o CRM também nunca consulta o relatório de custos da Meta;
  - a categoria de cada modelo (Marketing, Utilidade, Autenticação) já está salva;
  - quando a Meta reclassifica um modelo, o que muda o preço, o CRM não avisa.
- **Agência:** não vê nenhum número de custo dos CRMs.
- **UAZAPI (QR code):** não tem custo por mensagem.

### B1 — Custo de IA medido

1. **Cada chamada grava o valor em dólar na hora**, com o preço do dia. Mudar o preço depois não altera o histórico.
2. **Tabela de preços por modelo**, que a agência edita numa tela. Modelo sem preço cadastrado aparece como "sem preço", só com os tokens.
3. **Cada chamada diz de onde veio:**
   - resposta automática;
   - agente (e qual agente);
   - Harpi;
   - rascunho na conversa;
   - contexto do contato;
   - sugestão de negócio;
   - analista dos relatórios;
   - resumo do Radar;
   - criação de automação;
   - base de conhecimento.
4. **Passa a registrar o que hoje não registra,** e separa os tokens de cache, que custam menos.
5. **"Custo por agente" em Relatórios passa a mostrar o valor certo.**
6. **Aviso na tela:** o valor é uma estimativa (tokens × preço público). A fatura oficial é a da OpenAI ou da Anthropic.

### B2 — Custo do WhatsApp oficial

1. **Valor real, direto da Meta.** Uma vez por dia o CRM busca o relatório de custos da conta: volume e valor por dia, por categoria e por país.
2. **O aviso de entrega passa a ser guardado:** cobrada ou grátis, e a categoria. Com isso dá para dizer de onde veio cada cobrança: disparo, automação, agenda, agente, envio manual ou API.
   - O total do dia é o da Meta. A divisão por origem é proporcional, porque a Meta não informa o valor mensagem a mensagem.
3. **Estimativa antes de disparar:** "320 pessoas × Marketing ≈ R$ X", com base no custo médio recente daquela categoria.
4. **Aviso de reclassificação:** "A Meta mudou o modelo X para Marketing. Cada envio passa a custar mais."
5. **Quando a Meta não devolve o valor** (contas que usam a linha de crédito de um parceiro), o CRM calcula volume × tabela de preços por categoria, que a agência edita.
6. **UAZAPI:** mostra só o volume, com um campo opcional de custo fixo mensal.

### B3 — Tela Custos, visão da agência e orçamento

1. **Tela "Custos"**, para dono e admin:
   - mês atual, mês anterior e projeção até o fim do mês;
   - gráfico por dia, IA e WhatsApp empilhados;
   - IA por função, por modelo e por agente;
   - WhatsApp por categoria e por origem;
   - os disparos mais caros;
   - custo por conversa atendida pela IA;
   - exportar CSV.
2. **Em reais:** os preços vêm em dólar e a tela converte.
3. **Orçamento do mês:** você define um valor e recebe aviso em 80% e em 100%, na notificação e no Radar.
4. **Dicas de economia**, calculadas pelos números:
   - "70% do custo de IA vem do agente X no modelo Y";
   - "esse modelo foi reclassificado";
   - "mensagem de utilidade dentro da janela de 24h é grátis".
5. **Agência:** uma página com todos os CRMs lado a lado (IA, WhatsApp e total do mês), e os mesmos números na API da plataforma, para o Agency OS.

---

## Lote C — Dia a dia

### C1 — "Meu dia" e tarefas

- **Hoje:**
  - o Painel é igual para todos e mostra números da empresa, não o que a pessoa tem para fazer;
  - tarefa só existe dentro da ficha do contato: não há lista geral, não dá para escolher o responsável, e ela não aparece na conversa, no negócio nem na agenda.
- **Proposta:**
  - **"Meu dia"** como tela inicial de quem atende ou vende: conversas esperando por mim, tarefas de hoje e atrasadas, horários de hoje, negócios parados e follow-ups sugeridos;
  - **Tarefas** com lista geral (hoje, atrasadas, próximas) e responsável;
  - tarefa ligada a contato, negócio ou conversa, visível no painel da conversa, no cartão do negócio e na agenda;
  - "Lembrar amanhã" em um clique, de dentro da conversa.

### C2 — Caixa de entrada mais ágil

- **Hoje falta:**
  - adiar conversa, marcar como não lida, fixar;
  - agendar mensagem pela caixa (só pela extensão ou pela Harpi);
  - nota interna na conversa e menção a colega;
  - atalhos para andar entre conversas, pegar e fechar;
  - arrastar ou colar arquivo, e emojis;
  - busca dentro de uma conversa, e filtro por canal.
- **Proposta:** fazer nessa ordem, que é a de uso mais frequente.

### C3 — Avisos

- **Hoje:** não há som nem notificação do navegador. O número na aba conta só quem espera atendente, não as mensagens não lidas.
- **Proposta:** notificação do navegador e som para mensagem nova e conversa atribuída, com liga e desliga por pessoa, e contador de não lidas na aba.

### C4 — Busca global e botão "Novo"

- **Hoje:** não há busca geral. As "ações rápidas" do Painel são só links para as listas, e aparecem até para quem não pode usar.
- **Proposta:**
  - ⌘K (Ctrl+K no Windows) busca contatos, conversas e negócios, e executa ações ("nova tarefa", "marcar horário", "ir para…");
  - botão "Novo" no topo, em qualquer tela: contato, negócio, tarefa, horário.

### C5 — Funil

- **Hoje:**
  - o cartão não mostra há quantos dias o negócio está na etapa nem a próxima tarefa;
  - não há motivo de perda nem filtros;
  - o total da coluna soma também os ganhos e os perdidos (conferido).
- **Proposta:**
  - "há N dias" no cartão, com destaque quando passa do limite da etapa;
  - próxima tarefa no cartão;
  - motivo de perda ao marcar perdido, com relatório;
  - filtros por responsável e etiqueta;
  - abrir a conversa direto do cartão;
  - total da coluna só com os negócios abertos.

### C6 — Contatos

- **Hoje:** a seleção em massa só exclui. Só há filtro por etiqueta. Não há segmentos salvos, tela para juntar duplicados, linha do tempo nem link para a conversa.
- **Proposta:**
  - em massa: etiquetar, exportar a seleção, iniciar sequência;
  - filtros por origem, temperatura, responsável e "sem conversa há X dias", com segmentos salvos;
  - juntar duplicados;
  - linha do tempo do contato (mensagens, negócios, horários, tarefas);
  - botão "Abrir conversa".

### C7 — Mais inteligente

- **Áudio recebido vira texto**, para ler em vez de ouvir e para a busca achar. O custo aparece na tela Custos.
- **Próxima ação sugerida** no cartão de contexto da conversa, com botões que já fazem: "Marcar horário", "Criar negócio", "Agendar follow-up para amanhã".
- **Sugestão de resposta rápida** para o texto que a equipe digita sempre igual (vem do A4).

### C8 — Polimento e desempenho

- **Textos em inglês:** o status da conversa aparece como "open", "pending" e "closed" em alguns pontos, e os modelos do WhatsApp nascem com idioma en_US em vez de pt_BR.
- **Configurações:** todo mundo vê as 17 abas. A proposta é o atendente ver só as dele. A chave e o modelo de IA ficam em Agentes; passam a ter um atalho em Configurações.
- **Listas que carregam tudo de uma vez (conferido):** a caixa de entrada busca todas as conversas, e a conversa busca todas as mensagens.
  - Risco: o Supabase corta as respostas em 1.000 linhas por padrão. Numa conversa com mais de 1.000 mensagens, sumiriam as mais recentes, porque a ordem é da mais antiga para a mais nova. A conferir no banco real.
  - Proposta: carregar por partes, as mais recentes primeiro.
- **Harpi:** ela não sabe que a pessoa está na tela do Radar.

---

## Banco

A 091 e a 092 (PR #66) ainda não estão em produção. As deste plano começam na 093, e cada uma entra com a sua fase:

- **A2 a A5 (feito, migration 093):** fila de eventos das automações, gatilhos que olham para trás (cliente sem responder, negócio parado, data chegando) com a marca de "já tratado", limite de mensagens por contato somando automações e agentes, tabela de sugestões e a varredura semanal, resultados de cada automação, aviso "automação" e a origem da etiqueta (`contact_tags.via`).
- **B1 a B3 (feito, migration 094):** colunas novas no registro de uso de IA (origem, agente, cache, valor), tabela de preços da IA e do WhatsApp, cotação do dólar, aviso de cobrança de cada mensagem e de quem a enviou, relatório de custos da Meta por dia, orçamento, categoria anterior do modelo, funções de soma e o aviso "custos".
- **C1, C2, C5, C6, C7 (feito, migration 095):** tarefas ligadas a negócio e conversa, e os follow-ups do "Meu dia"; tempo máximo na etapa e motivo de perda; estado da conversa por pessoa (adiada, fixada, não lida), aviso quando a adiada volta e menção de colega na nota interna; segmentos salvos, a lista de contatos com todos os filtros, as origens em uso, os contatos que parecem a mesma pessoa e o juntar contatos; o texto do áudio, a transcrição automática e o custo dela em Custos.

## Decisões (todas aprovadas como propostas, em 3/12/2026)

1. **Ordem:** A, depois B, depois C.
2. **Follow-up fixo ou com IA:** a sugestão oferece os dois (automação com mensagens fixas, ou agente escrevendo cada uma).
3. **Limite de mensagens automáticas por contato:** 1 por dia e 3 por semana, somando automações e agentes.
4. **Follow-up só no horário de atendimento, por padrão.**
5. **Automações que já usam o "Lembrete de retorno" antigo:** avisar e oferecer a troca, sem mudar sozinho.
6. **Onde fica Custos:** uma aba dentro de Relatórios, porque o menu lateral já está no limite de itens.
7. **Quem vê os custos:** dono e admin do CRM. A agência vê os totais de todos os CRMs sem pedir acesso, como já vê a saúde de cada um.
8. **Dólar:** cotação automática do Banco Central, uma vez por dia.
9. **Ao estourar o orçamento:** só avisar. Não pausa nada sozinho.
10. **Áudio em texto:** botão "Transcrever" em cada áudio, com opção de ligar o automático. Precisa de chave da OpenAI no CRM.
11. **Celular:** o C3 cobre o navegador do computador. App instalável no celular com notificação fica para um plano próprio.

## Entrega

- Um PR por lote, separado do PR #66. Como o #66 ainda não entrou, o lote A parte da branch dele (`feat/foto-agenda`), para não dar conflito nos arquivos da conversa.
- O levantamento técnico que apoia a implementação está em `docs/plano-crm-dia-a-dia-notas-tecnicas.md`.
- Cada migration é aplicada em produção antes do merge do seu PR, sempre com o seu OK.
- Deploy em lote, só quando você pedir.

## Notas para a implementação

- **Motor e gatilhos:** `src/lib/automations/engine.ts`. O cron é `src/app/api/automations/cron/route.ts`. A parada por resposta é `customerRepliedSinceStart`, hoje restrita a `manual`.
- **Criar por conversa:** reusar `buildDraft`, `describeTrigger` e `describeSteps` de `src/lib/assistente/tools/automacoes.ts` e `descrever.ts`. O prompt em `src/lib/assistente/prompt.ts` precisa perder o trecho que diz que não existe "respondeu ou não".
- **Silêncio do cliente:** as rondas dos agentes já fazem consulta parecida (`src/lib/agents/rondas*.ts`), e o limite por contato é `PROACTIVE_LIMITS` em `src/lib/agents/limites.ts`.
- **Modelos e presets:** `src/lib/automations/templates.ts` e `src/lib/setup/welcome.ts`.
- **Uso de IA:** `logAiUsage` em `src/lib/ai/usage.ts`. Os tokens de cache são somados em `src/lib/ai/tool-chat.ts`. `agents.cost_usd` e `agent_tasks.cost_usd` nunca recebem valor.
- **WhatsApp:**
  - o tipo do status no webhook (`src/app/api/whatsapp/webhook/route.ts`) não tem `pricing`;
  - o relatório da Meta é `GET /{waba_id}/pricing_analytics`, com o token e o `waba_id` de `whatsapp_config`;
  - o código usa a Graph API v21.0: conferir a versão mínima desse relatório;
  - os disparos não gravam linha em `messages`, só em `broadcast_recipients`.
- **Agência:** `agencia_platform_usage()` e `docs/api-plataforma.md`.
- **Fontes da Meta:**
  - [pricing_analytics](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/pricing_analytics/);
  - [webhook de status](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status);
  - [preços](https://developers.facebook.com/docs/whatsapp/pricing).
