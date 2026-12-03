# Plano: IA com respostas mais naturais, agentes por etiqueta e etiquetas à mão

Pedido de 2026-12-03. Aprovado no mesmo dia. Status: **no ar desde 2026-12-03** (PR #65, junto com a agenda da equipe; migrations 089 e 090 aplicadas em produção antes do merge).

## O que foi pedido

1. Em Configurações › IA (Provedor e chave), escolher o modelo **numa lista com os mais recentes** em vez de digitar o nome.
2. Entender por que existe um **número máximo de respostas da IA**.
3. Quando a resposta for longa, **dividir em várias mensagens**, uma depois da outra.
4. **Esperar alguns segundos** (5, 10…) antes de responder, para a conversa parecer mais real.
5. Criar um agente que **só responde contatos com certa etiqueta** (por exemplo, "Cliente").
6. Na conversa, **ver o agente escrevendo**: a mensagem aparece, espera uns 5 segundos e dá para **cancelar** antes de sair.
7. O Contexto do contato **sugere uma etiqueta** entre as que já existem.
8. **Etiquetas fáceis de pôr**, ao lado do nome da pessoa na conversa.

## Como está hoje

| Parte | Hoje |
|---|---|
| Modelo | Campo de texto livre. Padrão Anthropic: `claude-haiku-4-5-20251001`; padrão OpenAI: `gpt-5.4-mini`. O formulário de agente também tem um campo de modelo, opcional. |
| Limite de respostas | `ai_configs.auto_reply_max_per_conversation` e `agents.max_replies_per_conversation`, de 1 a 20 (padrão 3). Quando chega no limite, a conversa passa para uma pessoa. O contador só volta a zero quando alguém religa a IA na conversa ou quando a conversa recomeça. |
| Outras travas de gasto | 30 respostas automáticas por minuto por CRM e teto diário de tokens por agente (082, padrão 300 mil). |
| Envio | O webhook gera a resposta e manda **uma mensagem só, na hora** (`sendChannelText`). Não há espera, divisão em partes nem "digitando…". |
| Quem o agente atende | Canal + palavras-chave + prioridade + agente "padrão". Não há filtro por etiqueta. |
| Na conversa | Um aviso já mostra, em tempo real, o que o agente fez por último (`agent_runs`, inclusive "pensando"). |
| Etiquetas | `tags` + `contact_tags`. Na conversa, ficam só no painel lateral do contato. |
| Contexto (088) | A IA lê a conversa e devolve situação, assunto, histórico e como tratar. Não sugere etiqueta. |

## Por que existe o limite de respostas

Foi criado (029) como freio de segurança. Duas situações reais:

- **Robô conversando com robô:** se o contato também tem resposta automática, os dois podem trocar mensagens sem parar, gastando a chave de API do cliente.
- **Cliente que não para de mandar mensagem:** cada resposta custa tokens.

O problema é que, do jeito que está, um cliente que volta semanas depois pode ficar sem resposta da IA, porque o contador não zerou. Para um agente de suporte, que atende quem já é cliente, 3 respostas é pouco.

**Proposta:**
- O limite vira opcional, com a opção **"Sem limite"**.
- Entra uma **trava anti-loop** no lugar: se a IA mandar muitas respostas em poucos minutos na mesma conversa (por exemplo, 8 em 5 minutos), ela pausa naquela conversa e chama uma pessoa. Isso pega o robô-com-robô sem atrapalhar uma conversa normal.
- As travas por minuto e o teto diário de tokens continuam valendo.

## Fases

### Fase 1 — Modelo numa lista

- Na tela de IA e no formulário do agente, o campo vira uma lista:
  - **Anthropic:**
    - Claude Haiku 5.5 — recomendado: rápido e o mais barato, US$ 0,10 / 0,50 por milhão de tokens, 10× mais barato que o Haiku 4.5 de hoje;
    - Claude Sonnet 5.5 — equilíbrio;
    - Claude Opus 5.5 — o mais capaz;
    - e, mais abaixo, os anteriores (Haiku 4.5, Sonnet 4.6).
  - **OpenAI:** o modelo padrão atual, mais o que a chave do cliente listar.
  - **"Outro…"** continua permitindo digitar qualquer nome.
- Um botão **"Atualizar lista"** busca na própria API, com a chave salva (`GET /v1/models` da Anthropic e da OpenAI), os modelos que aquela chave pode usar. Da OpenAI, entram só os modelos de conversa.
- Ajuste técnico necessário: os modelos 5.5 da Anthropic "pensam" antes de responder por padrão. Hoje a chamada reserva só 1024 tokens para a resposta inteira, então o raciocínio poderia comer a resposta. Para esses modelos, a chamada passa a pedir raciocínio curto (`effort: low`) e a reservar mais espaço. Vale para o atendimento, o rascunho, o Contexto e o Harpi.
- **Sem migration.**

### Fase 2 — Limite de respostas opcional e trava anti-loop

- Na tela de IA e no agente, a opção vira "Até N respostas por conversa" ou **"Sem limite"**.
- A trava anti-loop descrita acima é fixa e vale sempre, com ou sem limite.
- **Migration 090:** o limite aceita "sem limite" (NULL).

### Fase 3 — Respostas mais humanas (por agente e na IA única)

Três ajustes novos, cada um ligado ou desligado:

- **Dividir respostas longas:**
  - A IA passa a escrever em mensagens curtas, separadas por linha em branco, e o CRM manda cada parte como uma mensagem.
  - No máximo 4 partes; partes muito curtas são juntadas.
  - Entre uma parte e outra, uma pausa proporcional ao tamanho do texto (como alguém digitando).
- **Esperar antes de responder:** 0, 5, 10, 15 ou 30 segundos.
  - Se o cliente mandar outra mensagem durante a espera, a resposta é refeita com tudo o que ele disse. Isso resolve o caso comum de quem manda três mensagens picadas e recebe três respostas.
- **"Digitando…" no WhatsApp do cliente** durante a espera e entre as partes:
  - UAZAPI: tem presença "digitando".
  - API oficial: tem o indicador de digitação, mas ele também marca a mensagem do cliente como lida (dois tiques azuis).

Como funciona por baixo:
- A resposta pronta fica guardada como **"para enviar às HH:MM:SS"**, e o envio acontece depois da espera.
- Se a função do servidor for interrompida antes, o agendador que já roda (cron-job.org) envia o que ficou para trás, com alguns minutos de atraso, só nesse caso.

**Migration 090:** os ajustes do agente e da IA única, mais a fila das respostas que aguardam envio.

### Fase 4 — Ver o agente escrevendo e cancelar

Na conversa, abaixo da última mensagem:
- Enquanto a IA pensa: **"Agente Vendas está escrevendo…"**.
- Com a resposta pronta: o texto aparece com **"Envia em 5 s"** e os botões:
  - **Cancelar:** a mensagem não sai e a IA continua ligada na conversa;
  - **Assumir:** a mensagem não sai, a IA pausa nesta conversa e ela fica com você.
- Esse tempo para cancelar é o mesmo "Esperar antes de responder" da Fase 3. Se a espera estiver em 0, a conversa mostra só o "escrevendo…", sem janela para cancelar.
- Quem cancelou e quando fica registrado no monitor do agente.

### Fase 5 — Quem o agente atende (etiquetas)

- No formulário do agente, novo campo **"Atende"**:
  - Todos (como hoje);
  - Só contatos com estas etiquetas (por exemplo, "Cliente");
  - Todos, menos contatos com estas etiquetas.
- A escolha do agente passa a olhar as etiquetas antes das palavras-chave. Uma conversa já presa a um agente também troca de agente se o contato deixar de ter a etiqueta.
- Se nenhum agente aceitar o contato, vale a regra de chegada que já existe: vai para uma pessoa ou setor.
- **Migration 090:** etiquetas do agente.

### Fase 6 — Etiquetas fáceis e sugestão do Contexto

- **Ao lado do nome**, no topo da conversa:
  - as etiquetas do contato aparecem como chips;
  - um botão **"+"** abre uma busca para escolher uma etiqueta ou criar uma nova;
  - o "x" no chip tira a etiqueta.
- **Contexto (088):** ao ler a conversa, a IA também escolhe, **só entre as etiquetas que já existem no CRM**, a que mais combina. O cartão de Contexto mostra "Sugestão: Cliente" com **[Aplicar]**. Ela nunca inventa etiqueta nova.
- **Contexto mais atual:** hoje ele só relê a conversa quando o cliente volta depois de 6 horas calado. Por isso uma resposta de botão como "Já sou cliente", dada minutos depois do "Oi", continua aparecendo como "Primeiro contato". Ele passa a reler também quando chega uma resposta de botão ou 3 mensagens novas do cliente, no máximo uma vez a cada 10 minutos por conversa, para não gastar a chave à toa.
- **Editar o contato pela conversa:** hoje o painel da direita só mostra os dados. Ele ganha um botão **"Editar"** (lápis ao lado do nome) que abre o mesmo formulário da tela de Contatos: nome, telefone, e-mail, empresa, campos personalizados e etiquetas. Quem não tem um nome salvo aparece só com o número, como no print; o lápis resolve isso na hora.
- **Selo "23h restantes":** ganha uma explicação ao passar o mouse: "Janela de 24h do WhatsApp oficial: dá para responder livremente até HH:MM. Depois disso, só com um modelo aprovado pela Meta."
- Sem migration. Se precisar guardar a sugestão, ela vai na mesma 090.

## Decisões para você

1. **Limite de respostas:** proposta: os agentes novos já começam em "Sem limite" (com a trava anti-loop), e os que existem ficam com o número de hoje até alguém mudar. Ou prefere passar todos para "Sem limite"?
2. **"Digitando…" na API oficial** marca a mensagem do cliente como lida (tiques azuis). Liga mesmo assim? Proposta: sim, porque quem recebe resposta em segundos espera ver lida.
3. **Cancelar:** os dois botões (Cancelar e Assumir) servem?
4. **Sugestão de etiqueta:** só sugerir, com um clique para aplicar (proposta), ou aplicar sozinha? Aplicar sozinha muda qual agente atende, por isso a proposta é só sugerir.
5. **Modelo padrão:** trocar o padrão de novos CRMs de Haiku 4.5 para **Haiku 5.5** (mais barato e mais novo)? Os CRMs que já têm modelo salvo não mudam.

## Entrega

- Tudo num PR, com **uma migration (090)**, aplicada em produção antes do merge, e **um deploy só**.
- Ordem de trabalho: Fase 1 → 2 → 3 → 4 → 5 → 6. As Fases 3 e 4 dependem uma da outra; as outras são independentes.
- O PR #64 (agenda da equipe, migration 089) segue separado e precisa entrar antes, por causa da numeração.

## Como ficou

Decisões aprovadas: agentes novos começam "Sem limite" e os que existem ficam com o número que têm; "digitando…" ligado também na API oficial; os dois botões, Cancelar e Assumir; a etiqueta do Contexto é só sugestão, com Aplicar; Haiku 5.5 é o padrão dos CRMs novos.

- **Modelo numa lista** (Configurações › IA e formulário do agente):
  - os modelos atuais primeiro, com o recomendado marcado e o preço por milhão de tokens;
  - "Atualizar lista" busca os modelos que a chave do CRM enxerga;
  - "Outro…" deixa digitar qualquer nome;
  - no agente, a primeira opção é "Igual ao da IA (…)".
- **Limite de respostas:** "Sem limite" ou "Até N" (1 a 20). Sempre vale a trava anti-loop: 8 respostas em 3 minutos na mesma conversa e a IA para. Resposta cancelada ou trocada por outra não conta.
- **Jeito de responder** (na IA única e em cada agente):
  - dividir respostas longas em até 4 mensagens;
  - esperar antes de responder: na hora, 5, 10, 15 ou 30 segundos;
  - mostrar "digitando…" no WhatsApp do cliente (UAZAPI e API oficial).
  - Agentes novos já vêm com dividir ligado, 5 segundos e "digitando…". A IA única e os agentes que já existem ficam como estavam até alguém mudar.
- **Na conversa:**
  - "Vendas está escrevendo…" enquanto a IA pensa;
  - depois, a resposta aparece tracejada, com "envia em N s" e os botões **Cancelar** (não sai e a IA continua ligada) e **Assumir** (não sai, a IA pausa e a conversa passa para quem clicou).
  - Se o cliente manda outra mensagem durante a espera, a resposta antiga é trocada e a IA responde tudo de uma vez.
  - Se alguém da equipe responde ou pega a conversa durante a espera, a resposta da IA não sai.
  - Resposta que marca horário sai sem esperar, para nenhum horário ficar preso.
  - Se o servidor cair no meio da espera, a rotina de automações envia a resposta que ficou para trás, ou marca como falha se passou de 5 minutos.
- **Quem o agente atende:** todos os contatos; só contatos com estas etiquetas; ou todos menos contatos com estas etiquetas. As etiquetas decidem antes das palavras-chave.
- **Etiquetas ao lado do nome**, no topo da conversa: chips com "x", "+N" quando passa de 3, e "+" para buscar ou criar. Criar etiqueta nova é só para quem administra o CRM.
- **Contexto:**
  - sugere uma etiqueta que já existe no CRM, com **Aplicar**; não sugere a que o contato já tem;
  - relê a conversa também depois de uma resposta de botão ou de 3 mensagens novas do cliente, no máximo uma vez a cada 10 minutos.
- **Editar o contato** pelo lápis no painel da direita: o mesmo formulário da tela de Contatos. Ao salvar, a conversa já mostra o nome novo.
- **Selo da janela de 24h:** ao passar o mouse, diz até quando dá para responder livremente.
- **Migration 090:**
  - limites aceitam "sem limite" e a função `claim_ai_reply` com a trava anti-loop;
  - o jeito de responder em `ai_configs` e `agents`;
  - a tabela `ai_pending_replies`, que só o servidor escreve e a equipe do CRM lê em tempo real;
  - quem o agente atende, em `agents`;
  - a etiqueta sugerida, em `conversation_contexts`.
- **Antes da 090 no ar,** o código novo funciona como hoje: sem espera, sem cartão na conversa e com os limites de antes.
