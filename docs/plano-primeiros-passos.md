# Plano: Primeiros passos, o CRM que se configura junto com o cliente

Data: 3 de dezembro de 2026. Status: **Fases 1 a 5 no ar** desde 3 de dezembro de 2026 (PR #60 com a 083; PR #61 com a 084 e a 085; PR #62 com a 086, junto com as fotos dos contatos e a 087; todas aplicadas). O que resta está em "Depois (fora deste plano)".

## O pedido

- Quando o cliente entra pela primeira vez, o próprio sistema pede as configurações que ele precisa para funcionar: as informações principais, a conexão e o que mais for necessário.
- O cliente pode recusar e deixar para depois.
- Tem que ser fácil de entender. O objetivo maior é o CRM ser simples e usual, sem dificuldade para mexer.

## Minha opinião

- **Hoje o cliente cai num painel cheio de zeros.** Ele aceita o convite e vai direto para o Painel, sem conversa, sem lista e sem WhatsApp conectado. A única orientação é um texto em Ajuda › Primeiros passos, que ele precisa achar sozinho.
- **Proponho três peças, e não um formulário comprido:**
  1. **Boas-vindas:** cinco perguntas de tocar, uns dois minutos, só na primeira entrada.
  2. **Pré-configuração:** com as respostas, o sistema monta o CRM (funil, respostas rápidas, mensagens automáticas, horário) e mostra o que montou.
  3. **Lista de primeiros passos:** fica no Painel até o CRM estar pronto, com um botão por passo.
- **A lista se marca sozinha, olhando o CRM de verdade.** Se a agência já conectou o WhatsApp na implantação, o passo aparece feito. O cliente nunca marca nada à mão e a lista nunca mente.
- **O sistema pergunta o mínimo e confirma o resto.** A agência já informou nome e segmento ao criar o CRM. O cliente só confere.
- **Nada trava.** Todo passo tem "Deixar para depois", e a lista pode ser ocultada e reaberta pela Ajuda.
- **O passo a passo não depende de IA.** O Harpi só funciona depois que o CRM tem uma chave de IA, e o cliente novo não tem. Então as boas-vindas são telas comuns. O Harpi entra depois, como ajuda extra.
- **Atendente não é dono.** Quem entra como atendente não configura o CRM. Ele recebe uma boas-vindas curta, só dele (perfil, receber conversas, onde fica cada coisa).
- **A agência acompanha.** No painel da agência, cada CRM em implantação mostra em que passo está. Isso melhora o alerta "em implantação há X dias", que hoje não diz onde o cliente parou.

## O que encontrei pelo caminho

São pontos que atrapalham o cliente novo hoje e que este plano resolve ou precisa contornar.

| Achado | Efeito para o cliente | O que o plano faz |
|---|---|---|
| Todo CRM nasce com a moeda em **dólar (USD)** | Valores dos negócios aparecem em dólar até alguém mudar em Configurações › Negócios e moeda | CRM novo nasce em Real, e as boas-vindas confirmam (Fase 1) |
| **Nome da empresa não tem tela** para o cliente | Só a agência consegue corrigir o nome | As boas-vindas deixam conferir e corrigir (Fase 2) |
| **Horário de atendimento não existe na conta** | A automação "Fora do horário" vem fixa em 18h às 9h; cada agenda tem o seu horário | Pergunta uma vez e usa na automação, na agenda e no contexto da IA (Fase 2) |
| **A IA exige chave própria** (OpenAI ou Anthropic) | É o passo mais difícil para um leigo | Fica como passo opcional, com "Pedir para a agência" (Fase 5). Chave da Harpium para todos é outra decisão |
| **Automação de mensagem recebida cala a IA** | Ligar "Boas-vindas" ou "Fora do horário" faz o agente de IA parar de responder | A pré-configuração avisa e não liga as duas coisas juntas |
| **O funil padrão só nasce** quando alguém abre Funis ou chega a primeira mensagem | Painel e relatórios vazios no primeiro dia | A pré-configuração cria o funil na hora |
| Ajuda › Primeiros passos **cita a Evolution**, que está parada | Orientação desatualizada | O texto passa a ser a própria lista (Fase 1) |
| Configurações › Visão geral **conta só o que a própria pessoa criou** (modelos e etiquetas) | Números errados para quem não criou | Fora deste plano. Aviso aqui para corrigir à parte |

## O que já existe e será reaproveitado

| Peça | Onde está | Para que serve aqui |
|---|---|---|
| Status "Em implantação" do CRM e segmento | `accounts.status`, `accounts.niche` (migration 050) | Saber que o CRM é novo e qual pré-configuração sugerir |
| Modelos por segmento | `agencia_apply_template` (053, 067, 078). Prontos: clínica médica, academia, serviços | O mesmo motor aplica a pré-configuração: funis, etiquetas, campos, respostas rápidas, automações desligadas, agendas e setores. Nunca sobrescreve o que já existe |
| Conexão do WhatsApp por QR code | `UazapiQrPanel` | Já funciona fora das Configurações. Entra direto no passo |
| Escolha do caminho do WhatsApp | `PathChooser` | Mesma escolha, com texto mais simples |
| Link de conexão do WhatsApp | `ConnectLinkPanel`, `whatsapp_connect_links` (081) | "Mandar o link para quem está com o celular" |
| WhatsApp oficial (Meta) | `WhatsAppSettings` | Precisa de um ajuste pequeno para funcionar fora das Configurações |
| Convite de equipe | `InviteMemberDialog`, `/api/account/invitations` | Convidar sem sair do passo |
| Editor de etapas do funil | `PipelineSettings` | Conferir e ajustar as etapas |
| Modelos de automação | `src/lib/automations/templates.ts` | Boas-vindas, Fora do horário, Qualificação e Lembrete de retorno, criadas desligadas |
| Agenda e Google Agenda | `CalendarsDialog`, `GoogleCard` | Passo opcional de agenda |
| Regra "canal conectado" da nota de saúde | migration 052, `src/lib/agencia/health.ts` | A lista usa a mesma regra, para agência e cliente verem a mesma coisa |
| Regra "IA pronta para responder" | `src/lib/ai/autoreply-status.ts` | Marcar o passo da IA |
| Ajuda do sistema | `src/lib/help/topics.ts`, tela `/ajuda` | Reabrir a lista e explicar cada passo |
| Harpi | `openHarpi`, selo de atenção (`src/lib/assistente/attention.ts`) | Fase 5: "faltam 2 passos" e "o que falta configurar?" |

## Como fica para quem usa

### 1. Boas-vindas (dono, na primeira entrada)

Tela cheia, uma pergunta por vez, com barra de progresso e "Pular" em todas. No topo, sempre: "Configurar depois".

| Pergunta | Como responde | O que o sistema faz com a resposta |
|---|---|---|
| **Confira sua empresa** | Nome e segmento já preenchidos pela agência. Moeda em Real e fuso detectado | Corrige o nome, grava moeda e fuso |
| **Quando vocês atendem?** | Dias da semana e horário, com "segunda a sexta, 8h às 18h" já sugerido | Ajusta a mensagem "Fora do horário" e o horário da agenda |
| **Quem atende?** | "Só eu" ou "Eu e uma equipe" (quantas pessoas) | Mostra ou esconde os passos de equipe e de setores |
| **De onde chegam seus clientes?** | Marcar: WhatsApp direto, Instagram, formulário do site, anúncios da Meta, quiz | Mostra só os passos das origens marcadas |
| **O que o CRM pode fazer sozinho?** | Marcar: mensagem de boas-vindas, aviso fora do horário, lembrete de retorno, agendar horários, IA respondendo primeiro | Cria as automações desligadas e mostra os passos de agenda e de IA |

Depois das perguntas, uma tela de resumo: **"Montei seu CRM assim"**.

- Mostra o que foi montado: as etapas do funil, as respostas rápidas, as mensagens automáticas prontas para ligar e o horário.
- Se a agência já aplicou um modelo na implantação, a tela mostra o que a agência deixou pronto, em vez de montar de novo.
- Um aviso curto de privacidade: "A agência vê: Métricas", com o link para mudar.
- Um botão: "Começar". Tudo pode ser alterado depois.

### 2. Lista de primeiros passos

- Um cartão no topo do Painel: **"Seu CRM está 2 de 5 pronto"**, com os passos em ordem.
- Um selo pequeno na barra de cima, visível em todas as telas, que abre a lista.
- Cada passo tem uma frase de "para que serve", o tempo estimado e um botão.
- Passo feito fica marcado sozinho. Passo pulado vai para "Deixei para depois".
- Quando os essenciais terminam, o cartão comemora e some. A lista continua em Ajuda › Primeiros passos.

| Passo | Como o sistema sabe que está feito | Aparece para |
|---|---|---|
| **Essenciais** | | |
| Conferir os dados da empresa | Boas-vindas respondidas | Dono e administrador |
| Conectar o WhatsApp | Canal conectado (mesma regra da nota de saúde) | Dono e administrador |
| Conferir o funil | Existe funil e alguém confirmou ou editou as etapas | Dono e administrador |
| Convidar a equipe | Mais de um membro, ou convite enviado | Só se respondeu "equipe" |
| Fazer um teste | Chegou a primeira mensagem de um cliente | Todos |
| **Recomendados, conforme as respostas** | | |
| Ligar as mensagens automáticas | Pelo menos uma automação ligada | Dono e administrador |
| Receber leads do site, da Meta ou do quiz | Um lead recebido, ou uma origem ligada | Dono e administrador |
| Organizar a agenda | Agenda ativa com horários. Google Agenda é opcional | Dono e administrador |
| Colocar a IA para responder | Mesma regra de "IA pronta" que já existe | Dono e administrador |
| Cadastrar respostas rápidas | Pelo menos uma resposta rápida | Todos |
| Criar setores | Pelo menos um setor | Só com 3 ou mais pessoas |

### 3. Fazer sem sair do passo a passo

- **WhatsApp:** o QR code aparece dentro do passo. No caminho oficial, se o Facebook da empresa é de outra pessoa, "Mandar o link de conexão" (o link só existe no caminho oficial; o QR code precisa do celular por perto).
- **Equipe:** escolher o papel e gerar o link de convite ali mesmo (o CRM convida por link, não por e-mail).
- **Funil:** as etapas sugeridas aparecem com "Está bom assim" ou "Ajustar".
- **Teste:** a tela pede para mandar uma mensagem de outro celular e espera. Quando a mensagem chega, avisa "Chegou!" e abre a conversa na Caixa de entrada. É o momento em que o cliente vê o CRM funcionando.

### 4. Boas-vindas do atendente

- Só para quem entra como atendente ou leitor, uma vez por pessoa e por CRM (quem trabalha em dois CRMs vê em cada um). Abre sozinha na primeira visita, em `/boas-vindas/equipe`; "Pular" no alto.
- Quem já era da equipe quando isto entrar no ar não é parado por ela; quem entrar depois vê, mesmo num CRM antigo. A agência, dentro do CRM do cliente, não vê.
- Três telas curtas: seu nome e foto (salvos ali mesmo), "Receber conversas" (ligado, e já dá para pausar), e onde fica cada coisa (Caixa de entrada, Leads, Funis).
- Para o leitor, a segunda tela explica o que o acesso dele permite e a quem pedir para atender.
- Oferece a Extensão do Chrome no fim (para quem atende). "Ir para a Caixa de entrada" termina; o leitor vai para o Painel.
- Dá para rever em Ajuda › Primeiros passos.

### 5. Telas vazias que ensinam

- Caixa de entrada sem conversas e sem canal: "Conecte o WhatsApp para as conversas aparecerem aqui", com o botão para quem pode conectar e "peça ao proprietário ou a um administrador" para os outros. Com o canal ligado e nenhuma conversa: as conversas chegam sozinhas, e "Nova conversa" fala primeiro. Uma busca ou um filtro sem resultado continua só com "Nenhuma conversa encontrada".
- Leads sem nenhum lead: de onde os leads chegam e "Conectar uma origem", que leva às origens no alto da página.
- Funis, Agenda e Contatos já tinham uma frase e uma ação quando vazios; Contatos ganhou a frase "quem mandar mensagem no WhatsApp aparece aqui sozinho".

### 6. Para a agência

- No painel da agência, cada CRM em implantação mostra "3 de 5 passos" e o passo em que parou.
- O alerta "em implantação há X dias" passa a dizer onde parou.
- Botão **"Pedir ajuda da agência"** em qualquer passo. A agência recebe o pedido no painel.
- Quando os essenciais terminam, a agência recebe a sugestão de mudar o CRM para "Ativo", com um clique.
- A agência vê só o andamento (números), o que cabe no nível "Métricas". O conteúdo continua protegido pelo consentimento.

## Modelo de dados

| Fase | Migration (número a confirmar) | O que cria |
|---|---|---|
| 1 | `083_primeiros_passos.sql` | Tabela `account_setup`, uma linha por CRM: passos pulados, lista oculta, data em que os essenciais terminaram. Função que devolve, numa chamada, os sinais de cada passo. Moeda padrão dos CRMs novos passa a ser Real |
| 2 | `084_boas_vindas.sql` | Em `account_setup`: respostas das perguntas, horário de atendimento e fuso. Função para o dono aplicar a pré-configuração no próprio CRM (hoje só a agência aplica modelo) |
| 4 | `085_boas_vindas_pessoa.sql` | Em `account_members`: quando a pessoa viu as boas-vindas (`welcomed_at`) e se já era da equipe antes delas (`welcome_exempt`). Função para a pessoa marcar a própria linha |
| 5 | `086_primeiros_passos_agencia.sql` | Tabela `setup_help_requests` (um pedido aberto por passo, a agência marca como resolvido). Função para o dono ou administrador pedir ajuda. `agencia_setup_progress()`, só no servidor: os mesmos sinais da lista para todos os CRMs, em números |

A produção está em 001 a 087. Cada migration é aplicada à mão no Supabase, como hoje, antes do merge.

## Fases

### Fase 1. A lista de primeiros passos (tamanho: médio)

- A regra de cada passo, numa função pura e testada, lendo o CRM de verdade.
- O cartão no Painel e o selo na barra de cima.
- Cada botão leva para a tela que já existe hoje.
- "Deixar para depois" e "Ocultar", com reabrir pela Ajuda.
- Ajuda › Primeiros passos passa a mostrar a lista viva.
- CRM novo nasce em Real.
- **Pronto quando:**
  - um CRM recém-criado mostra 0 de 5 e os botões abrem a tela certa;
  - conectar o WhatsApp marca o passo sem ninguém clicar em "feito";
  - atendente e leitor não veem passos de administrador;
  - um CRM antigo, com tudo feito, não mostra o cartão.

### Fase 2. Boas-vindas e pré-configuração (tamanho: grande)

- As cinco perguntas em tela cheia, na primeira entrada do dono.
- Horário de atendimento e fuso da empresa.
- A pré-configuração por segmento, usando o motor dos modelos.
- A tela "Montei seu CRM assim".
- **Pronto quando:**
  - um dono novo termina em menos de três minutos;
  - "Configurar depois" leva direto ao Painel e as perguntas viram um item da lista;
  - nada que a agência ou o cliente já criou é alterado ou duplicado;
  - as automações nascem desligadas, e o aviso da IA aparece quando as duas coisas foram escolhidas.

### Fase 3. Fazer sem sair do passo a passo (tamanho: médio)

- QR code e link de conexão dentro do passo do WhatsApp. Ajuste do WhatsApp oficial para funcionar fora das Configurações.
- Convite de equipe e conferência do funil dentro da lista.
- O teste da primeira mensagem, com o aviso "Chegou!".
- **Pronto quando:** um dono sai de "CRM vazio" para "primeira conversa na Caixa de entrada" sem abrir o menu.

### Fase 4. Atendente e telas vazias (tamanho: médio)

- Boas-vindas de três telas para atendente e leitor.
- Telas vazias com uma frase e uma ação em Caixa de entrada, Leads, Funil, Agenda e Contatos.
- **Pronto quando:** um atendente novo sabe onde responder uma conversa sem perguntar a ninguém.

### Fase 5. Agência e Harpi (tamanho: médio)

- Andamento por CRM no painel da agência, e o alerta dizendo onde parou.
- "Pedir ajuda da agência" e a sugestão de ativar o CRM.
- No Harpi: selo "faltam N passos" e a pergunta "o que falta configurar?".
- **Pronto quando:** a agência sabe, sem entrar no CRM, qual cliente travou e em qual passo.
- **O que foi feito:**
  - na lista do CRM, cada passo pendente tem "Pedir ajuda da agência" para o dono e os administradores (não para atendente, leitor, nem para a agência em modo suporte). Depois do pedido, o passo mostra "Pedido enviado à agência";
  - no painel da agência: seções "Pedidos de ajuda" (com "Resolvido") e "Prontos para ativar" (com "Mudar para Ativo", para super admin ou o gestor do CRM); na tabela, "Passos: 2 de 4 · parou em Conectar o WhatsApp"; o alerta "Em implantação há X dias" diz onde parou, e o pedido de ajuda vira o primeiro alerta;
  - na página de cada CRM da agência, o cartão "Primeiros passos" com os essenciais e os recomendados;
  - a API da plataforma (Agency OS) traz o mesmo andamento em `GET /crms` (docs/api-plataforma.md);
  - no Harpi: o selo "Faltam N passos para o CRM ficar pronto" (só enquanto o Painel mostra a lista), a sugestão "O que falta configurar no CRM?" e a ferramenta que responde com a lista.
  - Antes da 086 tudo isso some sem erro: o painel mostra o que mostrava, e o botão de ajuda não aparece.

### Depois (fora deste plano)

- Pré-configuração própria para os segmentos que ainda não têm modelo: odontologia e estética, imobiliária, educação, advocacia e varejo.
- IA sem o cliente precisar de chave (chave da Harpium, com limite por CRM).
- Menu que cresce aos poucos: esconder Fluxos, Disparos e Ferramentas até o básico estar pronto.
- Vídeo curto em cada passo.
- As três seções de Configurações que ainda mostram texto cru (Atendimento, Radar e Harpi). Você adiou em 25/11, mas pesa na primeira impressão.

## Decisões para você

1. **Quem vê as boas-vindas.** Recomendo só CRMs novos. Os que já existem veem apenas o cartão, e só se faltar algum essencial. A alternativa é mostrar as perguntas para todos uma vez.
2. **Segmento.** Hoje só a agência define. Recomendo o cliente poder conferir e trocar nas boas-vindas, porque é o segmento que escolhe a pré-configuração.
3. **Segmentos sem modelo.** Recomendo começar usando o modelo "Serviços" para eles e criar os próprios depois. A alternativa é eu rascunhar os cinco modelos agora, para você revisar.
4. **Passo da IA.** Recomendo deixar opcional, com "Pedir para a agência". A alternativa, chave da Harpium para todos, é uma decisão de custo e merece plano próprio.
5. **Virar "Ativo".** Recomendo o sistema sugerir e a agência confirmar com um clique. A alternativa é mudar sozinho quando os essenciais terminam.
6. **Moeda.** Recomendo CRM novo nascer em Real. Para os atuais que estiverem em dólar, eu só listo quais são e você decide.
7. **Nome.** Recomendo "Primeiros passos", que já é o nome do tópico na Ajuda.

## Limites e cuidados

- Nada é obrigatório e nada bloqueia o uso do CRM.
- A pré-configuração só acrescenta. Ela não altera nem apaga o que já existe, a mesma regra dos modelos da agência.
- Automações nascem desligadas. Ligar é sempre um clique do cliente.
- A agência continua sem poder escolher o caminho do QR code pelo cliente, como já é hoje.
- As respostas das boas-vindas são dados da empresa, não de pessoas.
- Os textos novos entram em `messages/pt.json` e `messages/en.json` desde o começo, para não repetir o problema das seções com texto cru.
- Antes de escrever código, leio o guia desta versão do Next em `node_modules/next/dist/docs`, como manda o `AGENTS.md`.
- Uma fase por PR. Migration aplicada à mão antes do merge. Deploy só com o seu OK, juntando o que der para gastar menos créditos do Netlify.
- O código novo nasce de `main`, num branch próprio (`feat/primeiros-passos`). A pasta principal está em `feat/leads-universal`, 88 commits atrás de `main`.
