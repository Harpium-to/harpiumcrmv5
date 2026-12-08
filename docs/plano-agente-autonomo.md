# Plano: agente com autonomia, fotos dos contatos, tela mais limpa, conexão Baileys e navegador

Pedido de 2026-12-08. Status: **aprovado em 2026-12-08 com as seis recomendações. Leva 1 (Fases 1, 2a, 3 e 4) em construção, fora do ar.**

## O que foi pedido

1. **Agente que entende o contexto.** Ele decide sozinho se a conversa precisa continuar. Se o cliente só respondeu "ok", não precisa mandar mais nada. Ele classifica e entende a conversa de cada cliente, com autonomia, no estilo do OpenClaw.
2. **Foto de perfil dos clientes.** Hoje quase todo contato aparece com uma letra. É imprescindível puxar a foto.
3. **Sistema mais minimalista, com animações mais fluidas.** Na conversa há informação demais: faixa da IA atendendo, o Contexto, o painel lateral com os dados do cliente. O cliente se perde.
4. **Conexão pelo Baileys** (baileys.wiki), para o cliente conectar o WhatsApp de forma fácil, se quiser. E, se a API oficial não der a foto, usar essa conexão para puxar a foto, enquanto a API oficial continua falando com o cliente.
5. **Agente que usa o navegador**, como o OpenClaw: procura o que precisa na web e entra em sistemas dos clientes que não têm API nem webhook.

## Como está hoje

Conferido no código que está no ar (main em 21854da).

### 1. Como a IA decide responder

| Parte | Hoje |
|---|---|
| Quando ela é chamada | Em **toda** mensagem que chega do cliente, se a IA ou um agente atende o canal (`dispatchInboundToAiReply`). |
| O que ela pode fazer | Só duas coisas: **escrever uma resposta** ou **passar para uma pessoa** (`[[HANDOFF]]`). |
| "Ficar quieta" | **Não existe.** Se o modelo devolve texto vazio, o código trata como "não sei responder" e **passa a conversa para uma pessoa** (`auto-reply.ts`, `if (handoff \|\| !text)`). |
| Resultado com "ok", "obrigado", 👍 | O prompt manda "escrever a próxima resposta", então ela sempre escreve algo ("Qualquer dúvida, estou à disposição!"). Isso gasta resposta do limite, gasta tokens e soa robótico. |
| Classificação da conversa | Existe o **Contexto do contato** (088): Cliente / Em negociação / Quer ser cliente, assunto e histórico. Mas ele só é lido quando alguém **abre** a conversa, e o agente que responde **não usa** essa leitura. |
| Reação com emoji | O CRM já manda reação pela API oficial (`/api/whatsapp/react`). Pela UAZAPI, ainda não. A IA nunca reage. |
| Pesquisa na web | **Nenhuma.** A ferramenta "Pesquisa" dos agentes só lê o próprio CRM. |

### 2. Por que as fotos não aparecem

A busca de foto foi feita em 03/12 (PR #62, migration 087) e está no ar. Ela tem três limites que, juntos, explicam a letra em quase todo contato:

1. **Só funciona pela UAZAPI do próprio CRM.** A API oficial da Meta **nunca** entrega a foto do cliente. Os CRMs que mais conversam estão na API oficial.
2. **Nenhum CRM tem a UAZAPI conectada.** Em 03/12, só o Harpium Digital tinha UAZAPI, e estava desconectada desde 16/11. Não consegui conferir o banco de produção de novo nesta sessão. Peço para confirmar antes da Fase 2.
3. **O cabeçalho da conversa nunca mostra a foto.** Mesmo quando o contato tem foto, o topo da conversa desenha só a letra (`message-thread.tsx`, linha 1310). A ficha do contato em Contatos também. A lista, o painel lateral e o cartão do Funil mostram.

O que a pesquisa de hoje confirmou:

- **API oficial:** continua sem foto do cliente. O webhook da Meta traz só nome e número, e nada mudou em 2025–2026.
- **WhatsApp Web (UAZAPI, Baileys):** busca a foto. Mas, em 2026, o WhatsApp passou a exigir um "token de contato de confiança" para entregar a foto. Ele nasce quando os dois números **conversam**. Na prática:
  - um número que **conversa** com o cliente consegue a foto (se ela estiver visível para ele);
  - um número **estranho**, que nunca falou com o cliente, pode receber "não autorizado" **mesmo** com a foto aberta para todos. Isso não está confirmado oficialmente; é o que a comunidade do Baileys relata.
- **Coexistência:** o número que está na API oficial **e** no app WhatsApp Business ao mesmo tempo pode ter até **4 aparelhos conectados**, como o WhatsApp Web (documentação da Meta). O CRM já sabe quais números estão assim (`connection_mode = 'coexistence'`).

### 3. A tela de conversa

Quando uma conversa está aberta, a pessoa vê ao mesmo tempo, de cima para baixo:

| Onde | O que aparece |
|---|---|
| Faixa do topo | Aviso de WhatsApp desconectado (quando for o caso). |
| Cabeçalho | Letra, nome, telefone, etiquetas + "+", tempo da janela de 24 h e **8 controles**: painel lateral, atualizar, lembrar amanhã, buscar, menu fixar/adiar, status, pegar, transferir. |
| Abaixo do cabeçalho | **Contexto** (situação, assunto, histórico, como tratar, próxima ação, Atualizar). |
| Antes da caixa de texto | **Faixa da IA** (atendendo / pausada / falhou), **resposta da IA esperando** (Cancelar / Assumir) e **mensagens agendadas**. |
| Direita | **Painel do contato**: dados, etiquetas, sequências, negócios, tarefas e mais. Ele abre sempre que a tela é larga. |
| Lista de conversas | Cada linha pode ter foto, nome, prévia, hora, não lidas, situação, setor, etiquetas e marcadores. |

As animações hoje são pontuais (algumas `@keyframes` no `globals.css` e transições soltas). Não há um padrão de movimento comum para painéis, mensagens e listas.

## Fases

Cada fase é independente e pode ir ao ar sozinha. A ordem é a que recomendo: primeiro o que resolve dor diária sem servidor novo.

### Fase 1 — O agente pensa antes de responder

Sem servidor novo. Média. Migration **101** (pequena).

**O que muda para o cliente final:** a IA para de responder "ok" com "Qualquer dúvida, estou à disposição!".

- A cada mensagem, o agente escolhe **uma** destas saídas, e o CRM obedece:

  | Saída | Quando | O que o CRM faz |
  |---|---|---|
  | **Responder** | Tem pergunta, pedido ou algo a avançar. | Como hoje. |
  | **Ficar quieto** | "ok", "obrigado", "blz", 👍, figurinha, "vou ver e te falo". | Não manda nada, **não** passa para uma pessoa e **não** gasta resposta do limite. Fica registrado no monitor do agente: "Nada a responder". |
  | **Reagir** | Mesmo caso acima, quando o agente estiver configurado para reagir. | Manda 👍 ou ❤️ na mensagem do cliente (API oficial e UAZAPI). |
  | **Encerrar** | O assunto terminou de verdade (agendou, pagou, despediu-se). | Marca a conversa como **Fechada**. Se o cliente voltar, ela reabre sozinha, como já acontece hoje. |
  | **Retomar depois** | O cliente disse "vou ver e te aviso" e sumiu. | Agenda um lembrete do agente para daqui a X horas. Se o cliente não falar nada até lá, o agente retoma com uma mensagem curta. Só dentro da janela de 24 h na API oficial. |
  | **Passar para uma pessoa** | Como hoje (`[[HANDOFF]]`). | Como hoje. |

- **A classificação vem junto, sem custo extra.** Na mesma chamada, o agente diz a **intenção** da última mensagem (pergunta, agendamento, preço, reclamação, confirmação, agradecimento, spam). Ela aparece:
  - no monitor do agente;
  - como um ponto discreto na lista de conversas, no lugar de vários selos.
- **O agente passa a ler o Contexto** (situação, assunto, histórico) antes de responder, quando ele já existe. Ele não paga uma leitura nova por mensagem.
- Em **Agentes › editar**, uma opção nova: "Quando não há o que responder: **ficar quieto** / **reagir com 👍**".
- Mensagens curtas óbvias ("ok", "👍", "obrigado") têm um atalho: um filtro simples decide **antes** de chamar a IA, e nem se gasta token. Ele só vale quando a última mensagem do negócio **não** era uma pergunta. "Posso marcar sexta às 10h?" → "ok" é uma confirmação, e vai para a IA normalmente.
- Testes: conversas reais de exemplo ("ok" depois de agendar, "ok" no meio de uma pergunta, "obrigado, e quanto custa?") para garantir que ele **só** fica quieto quando não há pergunta.

**Por que é parecido com o OpenClaw.** O que dá a sensação de autonomia no OpenClaw é: o agente decide o próximo passo (inclusive não fazer nada), lembra das pessoas, volta sozinho depois e usa ferramentas. O CRM já tem memória (082) e rondas. Esta fase acrescenta o "não fazer nada", o "encerrar" e o "voltar depois". As Fases 4 e 5 trazem as ferramentas de navegador.

### Fase 2 — Fotos para todos os CRMs

Sem servidor novo (usa a UAZAPI que já temos). Média. Migration **102** (pequena).

É exatamente o que você descreveu: **a conexão pelo WhatsApp Web puxa a foto, e a API oficial continua falando com o cliente.**

- **2a. Conserto imediato.** O cabeçalho da conversa e a ficha do contato passam a mostrar a foto.
- **2b. "Leitor de fotos" no próprio número do cliente.** Para os CRMs na API oficial em **coexistência**:
  - em Configurações › WhatsApp, um botão novo: "Mostrar fotos dos contatos". Ele abre um QR code;
  - o dono escaneia no celular, em Aparelhos conectados, como faz com o WhatsApp Web;
  - essa conexão fica marcada como **só fotos**: nunca manda mensagem e não traz mensagens para o CRM (elas já chegam pela API oficial, e viriam em dobro);
  - como é o **mesmo número** que conversa com o cliente, a foto vem, desde que o cliente não a esconda;
  - o mesmo link de conexão que a agência já manda (`/conectar-whatsapp`) ganha essa opção, para o cliente fazer sozinho.
- **2c. Número de consulta da agência, só se o teste passar.** Para quem está na API oficial **sem** o app (sem coexistência), não existe aparelho conectado. A única saída é um número da Harpium que pergunta a foto.
  - Por causa do token de confiança, ele pode falhar com quem nunca conversou com ele.
  - Antes de construir, faço um **teste de 30 minutos**: um número reserva da agência conectado na UAZAPI tenta a foto de 30 contatos reais.
  - Se acertar a maioria, entra como último recurso para todos os CRMs. Se não, fica de fora e eu te digo o número exato de acertos.
- **Para todos:**
  - ordem de tentativa: UAZAPI do próprio CRM → leitor de fotos → número da agência → letra;
  - **contatos antigos:** uma rotina noturna busca aos poucos a foto de quem já está no CRM e ainda não tem;
  - ritmo baixo: só contatos que escreveram, uma vez por semana cada, nunca uma varredura. É o que a comunidade recomenda para o número não ser restringido.
- **O que continua com letra:** quem esconde a foto ("Ninguém", ou "Meus contatos" sem ter o número salvo). Nem o próprio WhatsApp mostra essas.
- **Risco, para você decidir (decisão 2):** conectar um aparelho não oficial ao número da API oficial é permitido pela Meta para aparelhos comuns, mas a Meta não fala de ferramentas como a UAZAPI. Se o WhatsApp restringir o número por isso, a restrição pega o número todo, inclusive a API oficial. O modo "só fotos" reduz muito o risco (nenhuma mensagem sai, poucas consultas), mas não zera.
- **Como ficou (construído, 2b e 2c):**
  - migration **102**: tabela `foto_leitores` (um leitor por CRM e um número da agência), `foto_agencia_reservar` (limite diário do número da agência, padrão 300, `FOTOS_AGENCIA_LIMITE_DIA`) e `contatos_para_foto` (quem escreveu e não foi consultado na semana);
  - Configurações › WhatsApp, com a API oficial em coexistência: cartão "Fotos dos contatos", com QR code ou **código de 8 dígitos**. O mesmo passo aparece no link `/conectar-whatsapp` logo depois de conectar, e o link ainda abre só esse passo por 24 h;
  - o webhook do leitor só recebe eventos de conexão; uma mensagem que chegue é descartada;
  - a foto também é buscada quando chega mensagem pela API oficial (uma leitura quando não está na hora);
  - Agência › Plataforma (super admin): "Número de consulta de fotos" — conectar o chip reserva, **testar com 30 contatos** (só a contagem é guardada; quando algum CRM tem UAZAPI, ele serve de referência) e ligar como último recurso. Começa desligado;
  - rotina noturna (1h–6h de São Paulo) dentro do cron das automações: até 4 CRMs por rodada, 5 contatos cada;
  - os leitores novos vão para a UAZAPI da Harpium; com `FOTOS_SERVIDOR=conecta`, vão para o Harpium Conecta (Fase 6).

### Fase 3 — Conversa limpa e animações fluidas

Sem migration. Média. Só tela.

**Regra geral:** na conversa, o que não é a conversa fica fechado até alguém pedir.

- **Cabeçalho:** foto, nome e, no máximo, **3 botões** visíveis: Status, Pegar/Transferir e "⋯". Atualizar, lembrar amanhã, buscar, fixar/adiar e o painel lateral vão para o "⋯". Etiquetas viram um contador ("3 etiquetas"), que abre ao clicar.
- **Contexto:** vira **uma linha** abaixo do cabeçalho ("Cliente · quer remarcar a sessão ›"). Abre ao clicar. Fecha sozinho quando a pessoa começa a digitar.
- **IA, resposta esperando e agendadas:** viram **uma faixa só**, fina, logo acima da caixa de texto ("IA atendendo · responde em 5 s · Cancelar"). Hoje são três blocos.
- **Painel do contato:** começa **fechado** em telas menores que 1.536 px e lembra a escolha de cada pessoa. Por dentro, vira sanfona: só "Dados" aberto, o resto ("Negócios", "Tarefas", "Sequências") fecha.
- **Lista de conversas:** cada linha mostra foto, nome, prévia, hora e não lidas. Situação e setor viram um ponto de cor. O resto aparece ao passar o mouse.
- **Animações** (um padrão só para o sistema todo):
  - painéis entram deslizando, em 200 ms;
  - mensagem nova sobe e aparece, em 150 ms;
  - a lista reordena sem pular;
  - troca de conversa com fade curto, sem piscar;
  - quem pediu "menos movimento" no computador não vê animação.
  - Sem biblioteca nova: CSS e o `tw-animate-css`, que já está no projeto.
- Depois da conversa, o mesmo padrão vai para Funil, Agenda e Contatos, numa segunda leva (decisão 4).
- **Como ficou (construído, segunda leva — Funil, Agenda e Contatos):**
  - **Funil:** os seis números e "Por que perdemos" viram uma linha ("12 negócios · R$ 45.000 · 3 ganhos no mês"), que abre ao clicar. No cartão, o tempo na etapa e o responsável aparecem ao passar o mouse, a não ser que o negócio esteja parado (aí ficam sempre, em vermelho). O botão da conversa também. Trocar de funil faz o quadro aparecer suave;
  - **Agenda:** "Tarefas do dia" vira uma linha com o número, que abre ao clicar. As instruções longas ficam em "Como usar". Trocar de dia ou de visão faz a grade aparecer suave;
  - **Contatos:** o botão da conversa e o menu "⋯" de cada linha aparecem ao passar o mouse. Uma página nova da lista aparece suave, e cada aba da ficha também;
  - cada escolha de abrir ou fechar fica guardada por pessoa, neste navegador. Em tela de toque, o que seria "ao passar o mouse" fica sempre visível;
  - quem pediu "menos movimento" no computador não vê as animações, como na conversa.

### Fase 4 — O agente pesquisa na web

Sem servidor novo. Pequena a média. A lista de sites fica na migration **101**, junto com a Fase 1.

**Para quê:** informação **pública**. Por exemplo: horário de um lugar, como chegar, preço público de um serviço, notícia, dados de uma empresa que virou lead.

- Ferramenta nova em Agentes › Ferramentas: **"Pesquisar na web"**. Começa desligada, e cada agente liga a sua.
- Opção "só nestes sites" (por exemplo, só o site da clínica), para o agente não buscar onde não deve.
- Usa as ferramentas de busca e leitura de páginas do próprio Claude (`web_search` e `web_fetch`). Elas rodam do lado da Anthropic, então cabem no caminho atual da resposta e levam segundos.
- **Custo:** US$ 10 a cada 1.000 buscas, mais os tokens. Limite de 3 buscas por resposta. Aparece em Custos, como o resto da IA.
- O que a página diz é tratado como **informação**, nunca como ordem: uma página não consegue mudar o que o agente faz.
- **Só para CRMs que usam o Claude.** Os que usam a OpenAI precisam de outra API da OpenAI (o CRM usa a antiga, sem busca). Fica para depois, se houver demanda.
- **O que esta fase não faz:** entrar com login, clicar em botões, ler páginas que só aparecem depois de carregar. Isso é a Fase 5.
- **Como ficou (construído):**
  - a resposta que usou a busca leva uma linha **"Fonte: link"** no fim, com até 2 links. A Anthropic pede que a resposta mostre de onde veio;
  - o agente só lê páginas que a busca encontrou ou que o cliente mandou. Uma página citada só no prompt não abre, porque a Anthropic não deixa;
  - cada página lida é cortada em cerca de 8 mil tokens, e o agente lê no máximo 2 por resposta;
  - uma resposta com busca tem até 45 s, porque o webhook tem 60 s.

### Fase 5 — O agente entra no sistema do cliente pelo navegador

Serviço de navegador na nuvem, pago por uso. Grande. Migration **103**.

**Para quê:** o cliente da Harpium tem um sistema (agenda de clínica, ERP, portal) sem API e sem webhook. O agente precisa consultar algo lá para responder o cliente final no WhatsApp.

**Como o OpenClaw faz:** abre um Chrome próprio, tira uma "foto" da página, decide onde clicar e repete. O login é feito por uma pessoa, ou com cookies copiados. O agente não digita senha. Para um CRM com muitos clientes, isso é lento e imprevisível demais para uma resposta no WhatsApp: cada página custa uma chamada da IA.

**Como proponho fazer: "Conectores de sistema".**

- Para cada sistema, a agência grava **uma vez** o caminho: entrar → buscar paciente → ler o agendamento.
- Esse caminho vira uma ferramenta **só de leitura** do agente, com nome e campos. Por exemplo: "Consultar agendamento (nome do paciente, data)".
- O agente chama a ferramenta e recebe a resposta pronta e organizada. Ele não navega à solta.
- **Onde roda:** um navegador na nuvem que guarda o login de cada sistema. Opções:

  | Serviço | Preço | Ponto forte |
  |---|---|---|
  | **Browserbase** | US$ 20/mês com 100 h, depois US$ 0,12/h | Guarda o login com criptografia. É o mais usado com o Stagehand, que grava o caminho com IA. |
  | **Steel** | US$ 0,10/h, sem mensalidade | O cofre de senhas deles digita a senha no login. Nosso código nunca lê a senha. O cofre ainda está em teste (beta). |
  | **Browser Use Cloud** | US$ 0,06/h, mais tokens | Mais barato. Atenção: a senha pode aparecer nas imagens que a IA vê. |

  Uma consulta deve levar segundos (estimativa minha; confirmo no piloto). 100 h dão milhares de consultas.
- **Tempo de resposta no WhatsApp:**
  - a consulta roda numa função de fundo da Netlify, que pode durar até 15 minutos. O webhook comum tem só 60 segundos;
  - o agente manda antes "Só um instante, vou verificar", com "digitando…";
  - quando a consulta volta, ele manda a resposta.
- **Segurança:**
  - senha guardada com criptografia ou no cofre do serviço, nunca no prompt;
  - cada conector só abre o domínio do sistema dele;
  - só leitura: o conector nunca salva, apaga ou altera nada. Se um dia for preciso alterar (por exemplo, marcar um horário), isso passa pela aprovação de uma pessoa, como as aprovações que os agentes já têm;
  - registro de cada acesso, visível para o dono do CRM;
  - dados de pacientes são dados sensíveis pela LGPD: o cliente precisa autorizar, por escrito, que o agente consulte o sistema dele.
- **Navegação livre, como o OpenClaw:** fica para os agentes de bastidor (pesquisador, prospector), em tarefas que podem levar minutos. Nunca na conversa ao vivo com o cliente.
- **Piloto:** um sistema de um cliente real (decisão 5). Só depois de funcionar nele vira uma tela para a agência criar conectores sozinha.
- **Como ficou (construído):**
  - migration **103**: conectores, registro de acessos e pedidos de consulta. Só o servidor lê; a senha nunca sai do banco;
  - **Configurações › Sistemas** (administradores):
    - a agência monta o conector: domínio, campos e passos em JSON, e o login (guardado com criptografia, nunca mostrado de novo);
    - o **dono do CRM** autoriza por escrito, na própria conta (texto da LGPD, nome completo, data). A agência não autoriza por ele;
    - um administrador liga e desliga; o botão **Testar** roda a consulta e mostra o que leu;
    - a lista de acessos mostra cada consulta: quando, qual conector, se foi o agente ou um teste, e se deu certo;
  - os passos são fixos: abrir, preencher, clicar, esperar, ler, ler tabela e "se existir" (para pular o login quando a sessão salva ainda vale). O agente só preenche os campos; nunca escolhe onde clicar;
  - travas, valham o que valerem os passos: o navegador não sai do domínio do conector e bloqueia PUT, PATCH e DELETE. Usuário e senha só entram nos passos de preencher e nunca aparecem num erro;
  - no agente: o recurso novo **"Consultar sistemas"**. O agente escreve "Só um instante, vou verificar" (sai na hora, com "digitando…"), a consulta roda e ele responde com o resultado. Se a consulta falha, ele diz que a equipe vai confirmar;
  - **mudança em relação ao plano:** a consulta roda numa rota própria do CRM, com 60 segundos (35 para a consulta), e a resposta em outra chamada, não numa função de fundo da Netlify. As funções de fundo não têm documentação clara junto com o Next na Netlify, e isso arriscava o deploy. Se a consulta ou a resposta não começar, o agendador tenta de novo; depois de 30 minutos, desiste sem responder;
  - Browserbase guarda a sessão de cada conector (um "contexto" por conector), então o login só é feito quando expira;
  - **falta você:** criar a conta no Browserbase (cartão da Harpium) e pôr `BROWSERBASE_API_KEY` e `BROWSERBASE_PROJECT_ID` no Netlify; depois escolher o cliente e o sistema do piloto. Até lá, a tela avisa que o navegador não está configurado e nenhum agente consulta nada.

### Fase 6 — Conexão própria pelo Baileys

Servidor novo, sempre ligado. Grande. Migration **104**.

**O que é o Baileys:** uma biblioteca gratuita (licença MIT) que conecta ao WhatsApp como um aparelho do WhatsApp Web. Está muito ativa: versão 7.1.1 saiu ontem (07/12). É o **mesmo tipo de conexão** da UAZAPI. A diferença é que a UAZAPI é um serviço pronto, pago por número, e o Baileys nós mesmos hospedaríamos.

- **Conexão fácil para o cliente:** além do QR code, o Baileys tem o **código de 8 dígitos**. O dono digita o código no celular, em Aparelhos conectados › "Conectar com número de telefone". Resolve o caso de quem só tem o celular e não consegue escanear o QR na própria tela. Entra no link de conexão que a agência já manda.
- **Onde roda:** não dá para rodar na Netlify. Cada número precisa de uma conexão aberta o tempo todo, e as funções da Netlify vivem no máximo 15 minutos. Precisa de um servidor sempre ligado (Railway, Fly.io ou uma VPS), na faixa de US$ 10 a 20 por mês para dezenas de números. O consumo exato por número não é documentado; confirmo no teste.
- **O que construímos:**
  - o servidor "Harpium Conecta", que mantém os números conectados e reconecta sozinho quando cai;
  - a sessão de cada número guardada no nosso banco (Supabase), como o próprio Baileys recomenda para produção;
  - no CRM, um quarto caminho ao lado de API oficial, UAZAPI e Evolution: mandar, receber, mídia, foto, histórico;
  - o modo "só fotos" da Fase 2 também pode rodar aqui, sem pagar UAZAPI.
- **Ganhos:** sem custo por número da UAZAPI, controle total e o código de 8 dígitos.
- **Custos e riscos:**
  - nós cuidamos do servidor: quedas, atualizações e mudanças do WhatsApp (o Baileys solta versões quase todo dia);
  - o risco de bloqueio é o mesmo da UAZAPI: é uma conexão não oficial;
  - **o Baileys não puxa mais fotos que a UAZAPI.** A regra do token de confiança vale para os dois. Ele resolve custo e controle, não a foto.
- **Como ficou (construído):**
  - pasta `conecta/`: serviço Node com Baileys 7.1.1 (versão fixa), Dockerfile com ffmpeg e `railway.json` com uma réplica só. O passo a passo está em `conecta/README.md`;
  - fala o mesmo contrato HTTP da UAZAPI. O CRM usa o mesmo adaptador: basta `CONECTA_BASE_URL` e `CONECTA_ADMIN_TOKEN` no Netlify;
  - migration **104**: sessões, chaves e mensagens dos últimos 7 dias no Supabase, cifradas pelo próprio Conecta (`CONECTA_CHAVE`);
  - em Configurações › WhatsApp (não oficial), com o Conecta configurado, o administrador escolhe o servidor antes do primeiro QR. A conexão por **código de 8 dígitos** passou a existir também para a UAZAPI;
  - com `FOTOS_SERVIDOR=conecta`, os leitores de fotos (2b) e o número da agência (2c) vão para o Conecta;
  - diferenças da UAZAPI: não importa o histórico antigo, e botões e listas vão como texto numerado (a resposta "1" volta como o botão tocado);
  - **falta você:** criar o serviço no Railway (conta e cartão da Harpium) e pôr as variáveis. Até lá, nada muda no CRM.

## Decisões para você

1. **"ok", "obrigado", 👍 — o padrão dos agentes** (Fase 1):
   - (a) **ficar quieto** — recomendo;
   - (b) reagir com 👍.

   Cada agente pode mudar depois. "Retomar depois" começa **desligado** e se liga por agente, para nenhum cliente receber mensagem que ninguém esperava.
2. **Leitor de fotos no número da API oficial** (Fase 2b):
   - (a) **sim**, começando por um número da própria Harpium e depois um CRM de cliente com o OK do dono — recomendo;
   - (b) não; só fotos para quem usa UAZAPI.
3. **Número reserva da agência para o teste das fotos** (Fase 2c): preciso que alguém conecte um chip reserva da Harpium na UAZAPI (5 minutos, QR code). Sem ele, a 2c fica de fora.
4. **Tela mais limpa** (Fase 3):
   - (a) **Conversa primeiro** (é onde está a confusão), e o mesmo padrão em Funil, Agenda e Contatos numa segunda leva — recomendo;
   - (b) o sistema todo de uma vez.
5. **Piloto do navegador** (Fase 5): qual cliente e qual sistema? E qual serviço:
   - (a) **Browserbase** — recomendo para o piloto;
   - (b) Steel.

   A conta no serviço precisa ser criada por vocês (é cobrança no cartão da Harpium).
6. **Baileys** (Fase 6):
   - (a) **depois das Fases 1 a 3**, num servidor Railway — recomendo;
   - (b) agora, em paralelo;
   - (c) não fazer, e seguir com a UAZAPI.

## O que eu recomendo

- **Leva 1, um deploy só:** Fases 1, 2a, 3 e 4. Resolve o "ok" respondido à toa, o cabeçalho sem foto e a tela poluída, e dá busca na web aos agentes. Migration 101.
- **Leva 2:** Fases 2b e 2c, depois do teste do número reserva. Migration 102. Um deploy.
- **Leva 3:** Fase 5, o piloto com um sistema de cliente. Migration 103.
- **Leva 4:** Fase 6, Baileys, se a decisão 6 for (a) ou (b). Migration 104.

Todas as migrations são aplicadas à mão em produção, só com o seu OK, e cada merge pede o seu OK antes. Os deploys vão juntos, no máximo um por dia.
