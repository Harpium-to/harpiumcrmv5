# Plano: avisar no WhatsApp quando um cliente fica sem resposta

Documento de planejamento. Escrito em 08/12/2026 a partir do `main` do CRM
(`e937c90`), com o grafo do projeto (graphify) para achar as peças.

**Andamento:**

- 08/12/2026: plano escrito, **aguardando aprovação** (decisões no §7).
- 08/12/2026: o dono escolheu que o aviso **sai do WhatsApp que o próprio
  CRM já tem conectado** (§5.4). O número central da Harpium saiu do plano.
- 08/12/2026: entrou a **etiqueta "IA nunca responde"** (§4.7 e §5.7), para
  fornecedor, gestor, funcionário. Ela substitui a lista escondida de
  "números internos". Plano aprovado; Fase 1 começou.
- 08/12/2026: **Fase 1 pronta** no ramo `feat/alerta-sem-resposta`, com a
  migration 096, o selo "Sem resposta há X" e o filtro "Sem resposta" no
  inbox. Fora do ar: a 096 ainda não foi aplicada em produção e não houve
  merge.
- 08/12/2026: **Fase 2 pronta** no ramo `feat/ia-nunca-responde` (em cima
  da Fase 1), com a migration 097. Em Configurações > Etiquetas cada
  etiqueta ganhou a chave "IA nunca responde". O contato com uma etiqueta
  assim não recebe resposta da IA (resposta automática, agentes, rondas),
  não dispara automação nem fluxo (uma sequência que uma pessoa inicia
  continua valendo) e não ganha card no funil na primeira mensagem. Na
  conversa aparece o aviso "A IA não responde este contato". Fora do ar:
  a 097 ainda não foi aplicada em produção e não houve merge.
- 08/12/2026: **Fase 3 pronta** no ramo `feat/whatsapp-avisos-equipe` (em
  cima da Fase 2), com a migration 098. Cada pessoa tem o campo "WhatsApp
  para avisos" em Configurações › Avisos, e o admin edita o de qualquer
  pessoa em Membros da equipe. O botão "Enviar teste" manda um aviso de
  teste pelo WhatsApp do próprio CRM e marca o número como testado. Na API
  oficial, o primeiro teste cria o modelo `aviso_cliente_sem_resposta` e
  manda para a Meta aprovar. O contato do número ganha a etiqueta "Equipe"
  (IA nunca responde). Todo envio fica em `team_alerts`, com no máximo 1
  aviso por número a cada 10 min e 20 por hora por CRM. Mudança em
  relação ao §5.3: o número fica numa tabela por pessoa e por CRM
  (`member_alert_whatsapp`), e não em `profiles`, porque o teste sai do
  WhatsApp de cada CRM e o número só deve ser visto pela pessoa e pelos
  admins. Fora do ar: a 098 ainda não foi aplicada em produção e não
  houve merge.
- 08/12/2026: **Fase 4 pronta** no ramo `feat/aviso-sem-resposta` (em cima
  da Fase 3), com a migration 099. Em Configurações › Atendimento entrou
  "Avisar quando o cliente ficar sem resposta": um ou dois níveis (5 min a
  24 h), quem recebe (quem atende, gestores, gestor da agência, pessoas
  escolhidas ou um número digitado), quais conversas (com ou sem
  responsável, setores, etiquetas para ignorar), contar só no horário de
  atendimento e mostrar o trecho da última mensagem. O botão "Enviar um
  aviso de teste" manda um exemplo para o seu WhatsApp. O agendador grava
  uma marca por conversa, espera, nível e pessoa em `wait_alerts` (não
  avisa duas vezes), toca o sino (`cliente_esperando`) e junta num só
  WhatsApp as conversas de cada número (até 5, "e mais N"). O link de
  várias conversas abre o inbox no filtro "Sem resposta". Dois ajustes em
  relação ao plano: (1) o aviso vale só para quem começou a esperar
  **depois** de ligar, para não tocar o sino de cada conversa antiga de
  uma vez; (2) a lista do agendador se chama `wait_alert_candidates`, e
  as mensagens que esperam o intervalo de 10 min ficam em
  `wait_alert_pending`. Fora do ar: a 099 ainda não foi aplicada em
  produção e não houve merge.
- 08/12/2026: **Fase 5 pronta** no ramo `feat/prazo-setor-whatsapp` (em
  cima da Fase 4), com a migration 100. O prazo do setor passou a contar
  a mesma espera da Fase 1: vale a mensagem do cliente que ninguém
  respondeu, e não só a passagem da IA. Conta desde a espera ou desde que
  a conversa chegou para a pessoa, o que vier depois, e uma espera nova
  pode avisar de novo. Contato "IA nunca responde" não conta. Quando o
  prazo estoura com "avisar", além do sino, vai um WhatsApp para as
  mesmas pessoas (quem atende, dono e admins) que têm o número testado:
  "passou do prazo do setor", pelo mesmo envio da Fase 4, junto com os
  outros avisos do mesmo número, mesmo com o aviso de sem resposta
  desligado. CRM suspenso fica só com o sino. Fora do ar: a 100 ainda não
  foi aplicada em produção e não houve merge.

---

## 1. O pedido

> Quando um cliente passa muito tempo sem retorno, o sistema manda uma
> mensagem no WhatsApp de alguém, por exemplo do gestor: "tal pessoa está
> sem atendimento há tanto tempo".

## 2. A resposta curta

- **Hoje o CRM já avisa, mas só dentro do sistema (no sino) e só em parte
  dos casos.** O prazo por setor (migration 078) só vale para conversas
  que reúnem três condições:
  - a IA passou a conversa para a equipe;
  - a conversa tem um responsável;
  - o setor dela tem prazo.

  O caso mais comum fica de fora: o cliente escreveu direto e ninguém
  respondeu. Esse não gera aviso nenhum. E nada no CRM manda WhatsApp para
  alguém da equipe.
- **Proposta: "Avisar quando o cliente ficar sem resposta".** Fica em
  Configurações › Atendimento, e o CRM escolhe:
  - depois de quanto tempo avisar;
  - quem avisar;
  - se o aviso sobe de nível. Exemplo: com 15 min avisa quem atende; com
    1 h avisa o gestor.
- **Como o aviso chega:**
  - no WhatsApp da pessoa e no sino;
  - com o link direto para a conversa;
  - várias conversas atrasadas no mesmo momento viram **uma mensagem só**,
    para não virar spam.
- **Não usa IA.** É uma conta de tempo feita pelo banco e pelo agendador
  que já roda a cada 1–5 min.
- **O aviso sai do mesmo WhatsApp que o CRM usa no inbox** (§5.4).
  - Na UAZAPI sai como texto, de graça.
  - Na API oficial sai como um **modelo de Utilidade**. O CRM envia esse
    modelo para a Meta aprovar sozinho, quando o aviso é ligado. Cada aviso
    custa centavos e aparece em Custos.
  - Quem recebe aviso fica com a etiqueta **"Equipe"**. Se o gestor
    responder "ok, já vi", a IA não responde e isso não vira lead.
- **Etiqueta "IA nunca responde"** (§4.7). Qualquer etiqueta do CRM pode ser
  marcada assim: "Fornecedor", "Equipe", "Funcionário". Contato com uma
  delas nunca recebe resposta da IA, em nenhuma situação.
- **São 5 fases**, mais uma opcional depois.

## 3. O que já existe (conferido no código)

| Peça | Onde | O que faz hoje | Uso aqui |
|---|---|---|---|
| "Esperando atendente" | `conversations.needs_human_since` (058) | marca a conversa que a IA passou e ninguém respondeu | cobre a passagem da IA; falta o resto |
| Tempo de espera no inbox | `src/lib/inbox/handoff-wait.ts` (`formatWait`, atrasado com 10 min) | "1 h 05 min", selo de atraso | mesmo formato no aviso |
| Prazo por setor | `teams.sla_minutes` / `sla_action` (077), `atendimento_tick()` (078) | passou do prazo: avisa no sino ou passa para o próximo | Fase 4 manda também no WhatsApp |
| Agendador | `/api/automations/cron` (cron-job.org, a cada 1–5 min) | roda lembretes, automações, prazo | onde o alerta roda |
| Automações | `customer_silent`, `notify_member`, `automation_fired_marks` (093) | follow-up quando **o cliente** some; aviso só no sino; "dispara uma vez" | modelo do "avisa uma vez por espera" |
| Ronda "Conversas sem resposta" | `src/lib/agents/rondas-*.ts` (082) | a IA responde o que ficou parado | responde o cliente, não avisa ninguém |
| Horário de atendimento | `account_setup.business_hours` + `timezone` (084) | horário do CRM | não avisar às 3 h da manhã |
| Envio pela UAZAPI | `sendUazapiText`, `checkUazapiNumber` (`src/lib/uazapi/api.ts`) | manda texto, confere se o número tem WhatsApp | envio do aviso |
| Perfil da pessoa | `profiles` (001) | **não tem telefone** | campo novo (Fase 2) |

Como as mensagens são gravadas (importa para saber o que é "responder"):
- `customer` é o cliente;
- `agent` é uma pessoa da equipe (pelo CRM, pela extensão ou pelo
  celular);
- `bot` com `ai_generated = true` é a IA;
- `bot` sem IA são as automações e os fluxos.

## 4. Como vai ficar para quem usa

### 4.1 Configurações › Atendimento › "Avisar quando o cliente ficar sem resposta"

- **Ligar/desligar** (vem desligado).
- **Nível 1:** depois de **[15] min** sem resposta, avisar **[quem atende a
  conversa]**. Se a conversa não tem responsável, avisa os gestores.
- **Nível 2 (opcional):** depois de **[60] min**, avisar **[os gestores]**.
- **Quem pode ser avisado:**
  - quem atende a conversa;
  - os gestores do CRM (dono e admins);
  - o gestor responsável da agência por este CRM;
  - pessoas escolhidas da equipe;
  - um número digitado.
- **Quais conversas:**
  - todas, só as que têm responsável, ou só as sem responsável;
  - filtro por setor;
  - etiquetas para ignorar (ex.: "Fornecedor", "Spam").
- **Contar só no horário de atendimento** (padrão: sim). Quem escreveu às
  23 h não está "atrasado" às 8 h 01.
- **Mostrar o trecho da última mensagem do cliente** (padrão: sim).
- Botão **"Enviar um aviso de teste"**.

### 4.2 Como o aviso chega no WhatsApp

Uma conversa:

```
⏰ Clínica Sorriso · cliente sem resposta

Maria Souza está esperando há 1 h 20 min.
Responsável: Ana · Setor: Agendamento
Última mensagem: "Vocês têm horário amanhã de manhã?"

Abrir a conversa: https://crm.harpium.com.br/inbox?c=…
```

Várias no mesmo momento (uma mensagem só):

```
⏰ Clínica Sorriso · 3 clientes sem resposta
• Maria Souza: 1 h 20 min (Ana)
• João Lima: 45 min (sem responsável)
• +55 11 9xxxx-1234: 32 min (Carlos)

Ver todas: https://crm.harpium.com.br/inbox?filtro=sem-resposta
```

O mesmo aviso aparece no sino do CRM, para quem não tem WhatsApp cadastrado.

### 4.3 Equipe e perfil

- Cada pessoa tem um campo **"WhatsApp para avisos"**. Ela mesma preenche
  no perfil, ou um admin preenche em Equipe.
- O botão **"Enviar teste"** confere o número. Só número testado recebe
  aviso.
- Quem não tem número recebe só no sino.

### 4.4 Inbox

- O selo "esperando há X" passa a valer para **toda** conversa em que o
  cliente espera, e não só quando a IA passou a conversa.
- Novo filtro **"Sem resposta"**. É para ele que o link do aviso agrupado
  aponta.

### 4.5 Na API oficial: o modelo do aviso

- Ao ligar o aviso, o CRM cria sozinho o modelo `aviso_cliente_sem_resposta`
  (categoria Utilidade) e manda para a Meta aprovar.
- A tela mostra o andamento: "Aguardando a Meta aprovar o modelo do
  aviso", depois "Aprovado".
- Enquanto o modelo não é aprovado, o aviso chega só no sino.
- A Meta não aceita quebra de linha nas variáveis do modelo. Por isso, na
  API oficial, o aviso agrupado vem numa linha só:

  ```
  Aviso de atendimento · Clínica Sorriso: 3 clientes sem resposta.
  Maria Souza (1 h 20 min, Ana); João Lima (45 min, sem responsável);
  +55 11 9xxxx-1234 (32 min, Carlos).
  [ Abrir no CRM ]
  ```

  O `[ Abrir no CRM ]` é um botão do modelo com link.

### 4.6 Se o WhatsApp do CRM cair

- O aviso continua no sino.
- A agência já vê no painel quando o WhatsApp de um CRM caiu.

### 4.7 Etiqueta "IA nunca responde"

- Em Configurações › Etiquetas, cada etiqueta ganha a chave **"IA nunca
  responde"**.
- **Contato com uma etiqueta dessas** (decisão 7):
  - a IA não responde, nem os agentes, nem as rondas, nem os follow-ups da
    IA. Vale mesmo que um agente esteja configurado para "todos";
  - não recebe mensagem automática de cliente (boas-vindas, ausência,
    follow-up das automações);
  - não ganha card no funil quando escreve pela primeira vez;
  - não entra no aviso de "sem resposta". Fornecedor esperando não acorda
    o gestor.
- **A conversa continua aparecendo no inbox.** A equipe vê e responde
  normalmente, só a IA fica de fora.
- No painel do contato aparece "A IA não responde este contato (etiqueta
  Fornecedor)".
- **A etiqueta "Equipe" é criada sozinha**, já marcada, quando alguém
  cadastra o "WhatsApp para avisos" (§4.3). O contato da pessoa é criado ou
  achado e recebe a etiqueta. Por isso, quando o gestor responde o aviso, o
  CRM já o conhece: a mensagem não vira contato novo, lead nem janela nova
  para a IA.
- Exemplos sugeridos ao ligar: "Equipe", "Fornecedor", "Funcionário". Só a
  "Equipe" é criada sozinha; as outras o CRM cria se quiser.

## 5. Desenho técnico

### 5.1 "Esperando resposta desde" (base de tudo)

Migration 096 cria a coluna `conversations.awaiting_reply_since`. Quem
cuida dela é o banco, por um gatilho em `messages`, no mesmo molde da 058.
Assim vale para qualquer caminho de envio: CRM, API, extensão, celular,
coexistência.

- **Mensagem do cliente:** preenche a coluna, se estiver vazia. Fica a hora
  da primeira mensagem sem resposta.
- **Mensagem de uma pessoa (`agent`) ou da IA (`bot` + `ai_generated`):**
  esvazia a coluna.
- **Mensagem automática** (boas-vindas, ausência, fluxo): **não** esvazia.
  Senão a mensagem "recebemos sua mensagem" esconderia a espera (decisão 3).
- **Conversa fechada:** esvazia.

Para o alerta, a espera começa em
`LEAST(awaiting_reply_since, needs_human_since)`. Assim entra também o caso
em que a IA mandou a mensagem de passagem, que "respondeu", e o cliente
ficou esperando uma pessoa.

A migration também traz:
- o preenchimento das conversas abertas que já existem;
- um índice parcial `(account_id, awaiting_reply_since)`.

### 5.2 A regra de cada CRM

A regra fica em `inbox_settings.wait_alert` (JSONB, na tabela da 078), com
um CHECK de formato:

```json
{
  "enabled": true,
  "levels": [
    { "minutes": 15, "to": { "kind": "responsavel" } },
    { "minutes": 60, "to": { "kind": "gestores" } }
  ],
  "scope": { "assigned": "todas", "team_ids": [], "skip_tag_ids": [] },
  "business_hours_only": true,
  "show_excerpt": true
}
```

`kind` pode ser:
- `responsavel`
- `gestores`
- `gestor_agencia`
- `pessoas` (com `user_ids`)
- `numero` (com `phone`)

### 5.3 O WhatsApp de cada pessoa

A migration 098 cria em `profiles` dois campos:
- `alert_whatsapp`: o número, no formato +55…;
- `alert_whatsapp_verified_at`: preenchido quando o teste chega.

Uma RPC deixa o admin do CRM ver e editar o número das pessoas do próprio
CRM. O RLS de `profiles` hoje só deixa cada um ver o seu.

### 5.4 De qual número sai o aviso: o do próprio CRM (decidido em 08/12)

O aviso sai pelo mesmo WhatsApp que o CRM usa no inbox. Uma função
`sendTeamAlert()` escolhe o caminho pelo provedor do CRM.

**UAZAPI**
- Manda texto com `sendUazapiText` (`src/lib/uazapi/api.ts`). Não tem custo
  nem modelo.
- O eco do que a API enviou já é descartado (`wasSentByApi` em
  `src/lib/uazapi/parse.ts`). Por isso o aviso enviado não aparece no
  inbox.

**API oficial (Meta)**
- Fora da janela de 24 h, a Meta só deixa mandar **modelo aprovado**.
- O CRM já tem tudo para isso:
  - `/api/whatsapp/templates/submit` manda o modelo para aprovação;
  - `templates/sync` e o webhook de modelos acompanham a aprovação;
  - `sendTemplateMessage` (`src/lib/whatsapp/meta-api.ts`) envia;
  - `src/lib/custos/*` conta o custo como "Utilidade".
- Ao ligar o aviso, o CRM cria o modelo `aviso_cliente_sem_resposta`
  (Utilidade, pt_BR), com:
  - o corpo `Aviso de atendimento · {{1}}: {{2}}`, em que {{1}} é o nome
    do CRM e {{2}} é o resumo numa linha;
  - um botão de link `https://crm.harpium.com.br/inbox?{{1}}`.
- O resumo vai limpo, numa linha e cortado no limite da Meta. A Meta
  recusa variável com quebra de linha.
- Se a Meta reclassificar o modelo como Marketing, a tela avisa. Esse
  modelo não é usado em mais nada.
- **Custo:** uma mensagem de Utilidade por aviso (centavos), que aparece em
  Custos. É grátis se o gestor escreveu para o número da empresa nas
  últimas 24 h, porque a janela dele fica aberta.
- **Agrupar os avisos** (§5.5) também é o que segura o custo.

**Quando o gestor responde o aviso**
- O problema: com o número do próprio CRM, a resposta do gestor ("ok", "já
  vi") chega no webhook como se fosse de um cliente. A IA responderia, as
  automações rodariam e entraria um card no funil.
- A solução é a etiqueta "IA nunca responde" (§5.7):
  - quem cadastra "WhatsApp para avisos" vira um contato com a etiqueta
    "Equipe";
  - um número digitado na regra também vira contato com essa etiqueta.
- A mensagem do gestor fica na conversa dele, visível no inbox. Nada
  automático reage a ela.

### 5.5 O envio (no agendador)

O envio fica em `src/lib/atendimento/wait-alerts.ts`, chamado a cada passada
de `/api/automations/cron`. A cada passada:

1. A RPC `wait_alerts_due(p_limit)` devolve as conversas que passaram do
   tempo de algum nível e ainda não foram avisadas **naquele nível,
   naquela espera**.
2. O código desconta o tempo fora do horário de atendimento (com o fuso do
   CRM) e resolve quem recebe.
3. Primeiro grava a marca em `wait_alerts`, que serve de trava. São colunas
   `conversation_id`, `wait_started_at`, `level`, `recipient`, `status`,
   `error` e `sent_at`, com unicidade. É o mesmo padrão do
   `automation_fired_marks`: duas passadas ao mesmo tempo não avisam duas
   vezes. A tabela também é o histórico de "por que não chegou?".
4. Agrupa por pessoa e por CRM: uma mensagem com até 5 conversas, mais
   "e mais N".
5. Envia, e grava a notificação do sino (tipo novo `cliente_esperando`).

**Limites contra spam, custo e bloqueio:**
- no máximo 1 mensagem por pessoa e por CRM a cada 10 min;
- teto de avisos por hora por CRM (padrão 20). Passou disso, o resto vai
  só para o sino;
- só envia para número que passou no teste.

### 5.7 Etiqueta "IA nunca responde"

- Uma migration cria a coluna `tags.ai_never_reply BOOLEAN NOT NULL DEFAULT
  false`.
- Uma função `contact_ai_blocked(contact_id)` diz se o contato tem alguma
  etiqueta dessas. Ela é usada no banco (finders do aviso e das automações)
  e no código.
- Onde a regra entra:
  - `src/lib/agents/routing.ts`: nenhum agente é escolhido para o contato,
    seja qual for o `audience_mode` do agente;
  - a resposta automática da IA (`src/lib/ai/auto-reply.ts`), as rondas e
    os envios proativos dos agentes (`src/lib/agents/rondas-*.ts`);
  - as automações e os fluxos de cliente: o contato não dispara nem recebe;
  - `openFirstContactDeal` (`src/lib/deals/first-contact.ts`): não abre card;
  - o aviso de "sem resposta" e a espera do setor (078): fica fora.
- O assistente Harpi continua podendo falar sobre o contato. A regra é só
  sobre mandar mensagem para ele.
- Para a etiqueta "Equipe", a função `ensure_team_contact(account, phone,
  name)` acha o contato pelo telefone normalizado, ou cria, e põe a
  etiqueta. Ela é chamada ao salvar o "WhatsApp para avisos" e o número
  digitado na regra.

### 5.6 Quanto custa

- **IA:** nada.
- **Banco:** algumas consultas por passada, no índice parcial.
- **UAZAPI:** nada.
- **API oficial:** uma mensagem de Utilidade por aviso agrupado. É grátis
  se o gestor escreveu para o número nas últimas 24 h.
- **Netlify:** só os deploys das fases, juntos quando der.

## 6. Fases

### Fase 1. "Esperando resposta desde" e o filtro no inbox · tamanho P/M · migration 096

- Coluna, gatilho, preenchimento e índice, com testes de banco (PGlite)
  para cada caminho:
  - o cliente escreve;
  - uma pessoa responde;
  - a IA responde;
  - a automação responde (não conta);
  - a conversa é fechada;
  - a IA passa a conversa para a equipe.
- O selo "esperando há X" passa a valer para toda espera.
- O filtro "Sem resposta" no inbox.

Já ajuda sozinha: a equipe vê quem está esperando, mesmo sem aviso.

### Fase 2. Etiqueta "IA nunca responde" · tamanho M · migration 097

- A coluna `tags.ai_never_reply` e a função `contact_ai_blocked`.
- A chave em Configurações › Etiquetas e o aviso no painel do contato.
- A regra em todos os pontos do §5.7: IA, agentes, rondas, automações,
  fluxos e funil.
- Testes de cada ponto.

Já ajuda sozinha: fornecedor e funcionário param de receber resposta da IA.

### Fase 3. Enviar pelo número do CRM e o WhatsApp de cada pessoa · tamanho M · migration 098

- `sendTeamAlert()`, com os limites e o histórico:
  - na UAZAPI, texto;
  - na API oficial, o modelo `aviso_cliente_sem_resposta`, criado e
    enviado para a Meta aprovar sozinho, com o andamento na tela.
- O campo "WhatsApp para avisos" no perfil e em Equipe, com "Enviar teste".
- A etiqueta "Equipe" criada sozinha (`ensure_team_contact`).

### Fase 4. A regra e os avisos · tamanho M/G · migration 099

- `inbox_settings.wait_alert`, a tabela `wait_alerts` e o tipo de
  notificação `cliente_esperando`.
- A tela em Configurações › Atendimento, com o aviso de teste.
- O envio no agendador: horário de atendimento, agrupamento e níveis.
- Testes da regra, do horário, do agrupamento e de "não avisa duas vezes".

### Fase 5. O prazo do setor também no WhatsApp · tamanho P

- Quando o prazo do setor (078) estoura com "avisar", o aviso também vai
  para o WhatsApp de quem tem número.
- O tempo de espera do setor passa a usar a mesma "espera" da Fase 1. Hoje
  ele só enxerga a passagem da IA.

### Depois (fora deste plano)

- Gatilho de automação "Cliente esperando resposta" e passo "Avisar no
  WhatsApp", para quem quer montar regras mais finas. A Harpi aprende os
  dois.
- O gestor responde o aviso com "assumo" e a conversa passa para ele.
- Relatório: quantos avisos saíram e quanto tempo levou para responder
  depois do aviso.

## 7. Decisões que precisam ser suas

1. ~~De qual número sai o aviso?~~ **Decidido em 08/12:** do WhatsApp do
   próprio CRM.
2. **Quem é "o gestor"?** O plano deixa escolher entre os gestores do CRM
   (dono e admins do cliente) e o gestor responsável da agência.
   Recomendação: o padrão do nível 2 são os gestores do CRM, e a agência
   entra se o CRM marcar.
3. **Mensagem automática conta como resposta?** Recomendação: **não**.
4. **Contar só o horário de atendimento?** Recomendação: **sim**.
5. **Mostrar o trecho da última mensagem do cliente no aviso?**
   Recomendação: **sim**, com opção de desligar.
6. **Vem ligado em todos os CRMs?** Recomendação: **não**. Cada CRM liga, ou
   a agência liga ao configurar o cliente, já com 15 min e 60 min
   sugeridos.
7. **Além da IA, a etiqueta "IA nunca responde" também tira o contato das
   mensagens automáticas, do funil e do aviso de sem resposta?**
   Recomendação: **sim**. Um fornecedor não deveria receber boas-vindas nem
   virar card. Se preferir, isso vira uma segunda chave na etiqueta.

## 8. Riscos e cuidados

- **O número de vendas do cliente também manda os avisos.** Para não pesar
  nele:
  - poucas mensagens, agrupadas;
  - só para números testados;
  - teto por hora.

  Na UAZAPI, pedir à equipe que salve o número da empresa. Mensagem para
  quem salvou o contato pesa menos.
- **Modelo da Meta recusado ou reclassificado:** o aviso continua no sino.
  A tela mostra o motivo e deixa reenviar.
- **Gestor que responde o aviso:** coberto pela etiqueta "Equipe" (§5.4 e §5.7).
  Sem isso, ele viraria cliente no inbox.
- **Aviso demais, gente ignorando:** um aviso por nível em cada espera,
  agrupado, só no horário de atendimento.
- **Agendador parado:** nenhum aviso sai, como já acontece com os
  lembretes. O cartão da agência mostra quando o último aviso saiu.
- **LGPD:** o trecho da mensagem do cliente vai para o WhatsApp de alguém.
  Por isso:
  - só para gente do próprio CRM ou para um número que o admin digitou;
  - dá para desligar o trecho.
- **Migrations em produção:** são aplicadas à mão no SQL editor do
  Supabase (096 a 099), cada uma com o OK do dono.

## 9. Para quem for executar

- Trabalhar num ramo novo a partir do `main` (em worktree). A pasta
  principal está em `feat/leads-universal`, 165 commits atrás do `main`,
  com mudanças não salvas.
- Cada fase em um PR. Os merges ficam juntos para gastar poucos deploys na
  Netlify (15 créditos cada).
- O grafo em `graphify-out/` foi gerado em 07/12. Rodar
  `/graphify --update` depois da Fase 1.

## 10. Tamanho

Fases 1 a 5: **médio**. As Fases 1 e 2 entregam valor sozinhas. A Fase 4 é a maior.
