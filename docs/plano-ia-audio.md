# Plano: a IA entende e responde áudio

Pedido de 2026-12-04. Status: **aprovado em 2026-12-04 com as recomendações (a); Fases 1 a 4 prontas, fora do ar.**

O que ficou decidido na implementação:

- Decisão 2: a frase "não consegui ouvir seu áudio, pode escrever?" é escrita pela própria IA, no tom e na língua do agente, a partir de uma regra no prompt. Não precisou da migration 096.
- Um áudio sem fala ("(áudio sem fala)") conta como áudio que não deu para ouvir.
- Nos CRMs sem chave da OpenAI (os que usam o Claude), a IA passa a pedir para a pessoa escrever quando chega um áudio, em vez de ficar calada.

## O que foi pedido

Quando o cliente manda um **áudio** no WhatsApp, a IA (resposta automática e agentes) entende o que ele disse e responde, como faz com texto.

## Como está hoje

Conferido no código que está no ar (main em 9913de8).

| Parte | Hoje |
|---|---|
| Áudio chega (API oficial e UAZAPI) | Fica guardado como áudio, **sem texto**. |
| Resposta da IA | Só é chamada quando a mensagem tem texto (`inboundText.trim()` no webhook da Meta, `m.text.trim()` no da UAZAPI). Áudio sozinho: **a IA fica calada**. |
| O que a IA lê da conversa | `buildConversationContext` lê só texto, modelo e botões (`READABLE_TYPES`). **Áudio e foto ficam de fora**, mesmo os já transcritos. Vale para a resposta automática, os agentes, o rascunho e a sugestão de negócio. O Contexto do contato vê só "[áudio]". |
| Transcrição (C7, 095) | Botão "Transcrever" e opção automática em Agentes › Ajustes. O texto vai para `messages.transcript`. A automática roda **no agendador, minutos depois**. Precisa de chave da OpenAI (a da IA, se o provedor for OpenAI, ou a de busca semântica). |
| Regra de chegada (rodízio, setor) | Roda **dentro do mesmo `if`** da IA. Um primeiro contato só por áudio ou foto **não é distribuído**: fica esperando alguém pegar. Só importa para CRMs fora da "fila geral". |
| Fluxos e automações | Recebem o texto da mensagem. De um áudio, recebem texto vazio: palavra-chave nunca bate. |
| Foto com legenda | **Bug achado agora:** a legenda aciona a IA, mas a IA lê a conversa sem a foto. Ela responde à mensagem de texto **anterior**, não à legenda. |

Os CRMs que usam o Claude, como o que conferimos hoje, não têm chave da OpenAI. O Claude não transcreve áudio, então a chave da OpenAI é obrigatória para essa função.

## Fases

### Fase 1 — A IA lê áudio transcrito e foto com legenda

Sem migration. Pequena.

- `buildConversationContext` passa a ler também áudio, foto, vídeo e documento:
  - **áudio transcrito** entra como o cliente falou: `[áudio] quero marcar para sexta`;
  - **áudio ainda sem texto** entra como `[áudio]`, para a IA saber que existe;
  - **foto, vídeo ou documento com legenda** entra com a legenda: `[foto] quanto custa esse?`;
  - **sem legenda** entra só a marca: `[foto]`.
- O prompt ganha uma linha: "`[áudio]` é o que o cliente falou num áudio; responda como se ele tivesse escrito, sem comentar a transcrição".
- O Contexto do contato passa a ler a transcrição em vez de só "[áudio]".
- Isso conserta o bug da foto com legenda e vale para tudo que lê a conversa: resposta automática, agentes, rascunho, sugestão de negócio e Contexto.

### Fase 2 — Áudio transcrito na hora e respondido

Sem migration. Média.

- Quando chega um áudio, nos dois caminhos (API oficial e UAZAPI), o CRM transcreve **na hora**, antes de fluxos, automações e IA, se:
  - o CRM tem chave da OpenAI; **e**
  - a IA ou algum agente atende esse canal, **ou** a "Transcrever automaticamente" está ligada.
- O texto do áudio vira o texto da mensagem para o resto do caminho:
  - a **IA** responde e o agente é escolhido pelas palavras-chave do que foi falado;
  - as **automações** de "mensagem recebida" e "palavra-chave" disparam;
  - os **fluxos** que esperam uma resposta recebem o texto (ver decisão 3);
  - o evento `message.received` da API pública leva o texto, com `transcribed: true`.
- Tempo:
  - um áudio de WhatsApp costuma levar de 2 a 6 segundos para virar texto;
  - o limite é 20 segundos, dentro dos 60 s que o webhook já tem;
  - o "Envia em 5 s" da resposta continua igual.
- Na caixa de entrada, o texto já aparece embaixo do áudio, porque a tela da C7 já faz isso.
- O custo entra em Relatórios › Custos como "Áudio em texto", como já acontece.
- Em Agentes › Ajustes, o campo "chave de busca semântica" passa a se chamar **"Chave da OpenAI (busca semântica e áudio em texto)"**. Hoje não dá para adivinhar que é ali que se põe a chave para áudio.

### Fase 3 — Quando não dá para entender

Sem migration, a não ser na opção da decisão 2 com texto editável.

- Casos:
  - sem chave da OpenAI;
  - áudio acima de 25 MB;
  - a OpenAI falhou ou passou de 20 s;
  - foto ou figurinha sem legenda.
- **Áudio que não deu para entender numa conversa que a IA atende:** ver decisão 2.
- **Regra de chegada para mídia:**
  - um áudio, foto ou figurinha que a IA não vai responder, numa conversa que ninguém pegou, passa pela regra de chegada (rodízio ou setor), como um texto passaria;
  - uma conversa que já está com a IA não é tirada dela por causa de uma figurinha.

### Fase 4 — Falar em vez de digitar para criar automação

Sem migration. Pequena. Pedido do mesmo dia.

- Em Automações, a caixa "O que você quer automatizar?" ganha um **botão de microfone** ao lado de "Montar".
- A pessoa fala, por exemplo: "se o cliente não responder o orçamento em 2 dias, manda um lembrete". O navegador grava, o CRM transcreve com a chave da OpenAI e o texto aparece na caixa.
- A pessoa **confere o texto e clica em Montar**, como hoje. Nada é criado sem ela ver.
- A gravação para sozinha em 2 minutos. O áudio não fica guardado: só o texto, e só na caixa.
- O custo entra em Custos como "Áudio em texto".
- Sem chave da OpenAI, o botão aparece desligado, com a dica de onde pôr a chave.
- O mesmo botão pode ir depois para a Harpi (o assistente) e para o campo de mensagem da conversa. Fica fora desta fase.

## Decisões para você

1. **Quando transcrever na hora?**
   - **(a) Recomendado:** sempre que a IA ou um agente atende aquele canal, e também quando "Transcrever automaticamente" está ligada.
   - (b) Todo áudio de todo CRM que tem chave da OpenAI, mesmo sem IA.
2. **Áudio que não deu para entender, numa conversa com a IA:**
   - **(a) Recomendado:** a IA manda uma frase curta, como "Não consegui ouvir seu áudio. Pode me escrever?", e continua com a conversa. Com texto fixo, não precisa de banco. Com texto editável por CRM, entra a migration 096, que é uma coluna.
   - (b) A conversa passa para a equipe, com aviso.
3. **O texto do áudio vale para fluxos e automações?**
   - **(a) Recomendado:** sim, como se fosse texto. Um fluxo que pergunta "qual seu nome?" aceita a resposta falada.
   - (b) Só para a IA.

## Cuidados

- **Não transcrever duas vezes.** O webhook marca o áudio como "em transcrição" antes de chamar a OpenAI, e o agendador pula o que já foi marcado. Se a chamada cair no meio, o áudio fica sem texto, como já acontece hoje com uma falha.
- **Vários áudios seguidos.** Cada áudio novo cancela a resposta que ainda estava esperando os 5 s, e a resposta sai depois do último lendo todos. Um áudio que ainda estiver sendo transcrito aparece para a IA como `[áudio]`.
- **Tempo limite na OpenAI.** A chamada de hoje não tem limite de tempo. Entra um de 20 s.
- **Custo.**
  - Cerca de US$ 0,003 por minuto, ou R$ 0,02 com o dólar de hoje.
  - Um áudio típico de 20 a 40 s custa menos de R$ 0,01.
  - O custo é da chave do CRM e aparece em Custos.

## Fora deste plano

Cada um pode virar um plano depois:

- **A IA ver fotos.** O Claude e o GPT leem imagens, então a IA entenderia a foto de um produto ou de um comprovante. É mais caro por mensagem.
- **A IA responder com áudio**, com voz gerada.
- **Áudio no Instagram.**
- **Outro serviço de transcrição** que não peça chave da OpenAI.

## Como vou testar

- Testes de unidade:
  - leitura da conversa com áudio transcrito, sem texto, e foto com e sem legenda;
  - escolha de quando transcrever;
  - o texto do áudio chegando à IA, às automações e aos fluxos;
  - a regra de chegada para mídia;
  - a trava contra transcrever duas vezes.
  - a fala na caixa de Automações: gravar, transcrever e preencher, sem criar nada sozinho.
- Os testes atuais do webhook da Meta e da UAZAPI continuam passando.
- Depois de no ar, com o seu OK: mandar um áudio do número da agência para um CRM de teste com chave da OpenAI, e conferir a resposta, o texto embaixo do áudio e o custo em Custos.

## Deploy

As quatro fases saem **num deploy só**, junto com a correção de Custos e os ajustes visuais (menu, barra de cima e Automações), que já estão prontos.
