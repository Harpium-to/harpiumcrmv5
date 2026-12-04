# Plano: vagas por horário na agenda, áudio, etiquetas e atalhos na conversa

Pedido de 2026-12-03. Status: **aguardando aprovação**.

## O que foi pedido

1. Na configuração da agenda, escolher quantos clientes o profissional atende no mesmo horário. Exemplo: numa academia, o personal atende 2 ou 3 alunos juntos.
2. Na conversa, um botão de áudio ao lado de Enviar, como no WhatsApp Web, para gravar e mandar o áudio direto, sem abrir o clipe.
3. Em Configurações › Campos e etiquetas, conseguir tirar as etiquetas que já vieram prontas no CRM. Criar novas funciona; tirar as prontas, não.
4. No painel do contato, dentro da conversa (Agenda, Etiquetas, Negócios, Notas), um + em Etiquetas para pôr a etiqueta por ali.
5. Na conversa, um "i" que mostra os atalhos de teclado e como usar as respostas rápidas e os modelos, para agilizar o dia a dia.

## Como está hoje

- O banco não deixa dois agendamentos da mesma agenda se cruzarem, nem por um minuto. É uma regra fixa da tabela (migration 067), não uma configuração.
- Todo lugar que marca horário conta com essa regra e mostra "Esse horário já está ocupado" quando ela barra:
  - a agenda (marcar, arrastar, remarcar);
  - o link público de agendamento;
  - os agentes de IA;
  - o Harpi;
  - as repetições (089).
- Os "horários livres" (link público, IA, botão Horários livres) tiram qualquer horário que tenha alguém marcado.
- A grade já sabe pôr cartões lado a lado quando se cruzam (a semana da equipe usa isso).
- **Áudio na conversa:** gravar já existe, mas fica escondido no clipe (Clipe › Áudio).
  - Ao parar, o áudio vira uma prévia com player, e só então se clica em Enviar: são quatro cliques para um áudio.
  - Ele já sai como áudio de voz do WhatsApp (com a onda e o play), tanto pela UAZAPI quanto pela API oficial.
  - Dura até 5 minutos.
- **Etiquetas:** a lista de Configurações › Campos e etiquetas só mostra as etiquetas que **você mesmo** criou. Ela filtra por quem criou, e não pelo CRM.
  - As que vieram prontas com o modelo do nicho ficam no nome do dono do CRM. Por isso não aparecem nessa lista, e não há o X para tirar. Mas aparecem na conversa, nos contatos e nos filtros.
  - O mesmo acontece com as etiquetas criadas por outra pessoa da equipe ou pela agência.
  - Quem está em mais de um CRM (a agência) pode ver na lista uma etiqueta sua de outro CRM.
  - O número de etiquetas no resumo das Configurações conta do mesmo jeito.
  - Só admin pode excluir, mas o X aparece para todos. Para quem não é admin, aparece "Etiqueta excluída" e ela volta ao recarregar.
- **Etiqueta na conversa:** no topo da conversa, ao lado do nome, as etiquetas já têm o + (para pôr ou criar) e o x. No painel do contato, em Etiquetas, elas só aparecem: não há + nem x.
- **Atalhos:** a conversa tem poucos, e nenhum lugar mostra quais são:
  - Enter envia;
  - Shift + Enter quebra a linha;
  - ⌘J (Ctrl + J no Windows) abre o Harpi.
  - As respostas rápidas só abrem pelo clipe. Não existe o "/" do WhatsApp Business.

## O que muda

### Fase 1 — A regra e a configuração

1. **"Clientes por horário"** na configuração da agenda, ao lado de Duração padrão.
   - De 1 a 10. Começa em 1, então nenhuma agenda que já existe muda.
   - Texto de ajuda: "Quantos clientes a pessoa atende ao mesmo tempo. Ex.: personal com 3 alunos."
2. **A regra no banco passa a contar.** No lugar da regra fixa, o banco confere a cada agendamento novo ou movido:
   - quantos agendamentos já existem naquele horário. Conta o pico de pessoas ao mesmo tempo, não só quem toca o horário: com 2 vagas, um aluno das 10:00 às 10:30 e outro das 10:30 às 11:00 não lotam as 10:00 às 11:00;
   - **um bloqueio ocupa todas as vagas** (o profissional não está);
   - **o mesmo cliente não entra duas vezes** no mesmo horário da mesma agenda.
   - Quando não cabe, responde igual à regra de hoje. Assim, todos os lugares que já tratam "horário ocupado" continuam funcionando sem mudar nada.
   - Dois agendamentos chegando juntos para a última vaga não passam os dois: o segundo espera o primeiro e recebe "ocupado".
3. **Horários livres contam vagas:** o link público, os agentes de IA e o botão Horários livres oferecem um horário enquanto houver vaga. O que está no Google Agenda do profissional continua ocupando o horário inteiro.
4. **Repetições:** a repetição semanal ou mensal usa a mesma conta para saber se o dia está livre.

### Fase 2 — A grade

1. **Uma faixa por vaga:** numa agenda com 3 vagas, cada agendamento ocupa um terço da coluna.
   - O espaço que sobra continua clicável, para pôr o próximo aluno no mesmo horário.
   - A coluna fica mais larga conforme as vagas, para os nomes continuarem legíveis.
2. **"2 de 3"** no canto do horário quando há mais de uma vaga e alguém já marcou. Quando lota, aparece "lotado".
3. **Link público:** com mais de uma vaga, cada horário mostra "2 vagas" ou "última vaga".
4. Arrastar um aluno para um horário lotado mostra "Esse horário já está lotado", em vez de "ocupado".

### Fase 3 — Botão de áudio na conversa (sem banco)

1. **Microfone no lugar do Enviar enquanto a caixa de texto está vazia,** como no WhatsApp Web. Ao digitar, volta a seta de Enviar.
2. **Um clique no microfone já começa a gravar.** A barra de gravação mostra:
   - 🗑 **Descartar**;
   - a bolinha vermelha, o tempo e as ondas da voz se mexendo, para ver que o microfone está captando;
   - ⏸ **Pausar** e continuar;
   - ➤ **Enviar**: para, sobe e manda o áudio na hora, sem prévia.
3. **Ouvir antes de mandar** continua possível: um botão "Parar e ouvir" deixa o áudio pronto, com player, para enviar ou descartar (o jeito de hoje).
4. **Atalhos:** Esc descarta.
5. **Clipe:** sai a opção "Áudio", porque o microfone fica ao lado.
6. **Mesmas regras de hoje:**
   - fica desligado para quem só tem leitura;
   - na API oficial, fica desligado fora da janela de 24h;
   - pode responder a uma mensagem citada;
   - para sozinho em 5 minutos.
7. Na primeira vez, o navegador pede para usar o microfone. Se a pessoa negar, aparece como liberar.

### Fase 4 — Etiquetas: tirar as que vieram prontas (correção, sem banco)

1. **A lista mostra todas as etiquetas do CRM aberto,** de quem quer que as tenha criado: as do modelo, as da equipe e as da agência. Etiqueta de outro CRM não aparece.
2. **Cada uma tem o X para excluir.**
3. **A confirmação diz o que a exclusão afeta:**
   - os contatos: "Está em 12 contatos. Excluir tira a etiqueta de todos.";
   - os agentes de IA que só atendem quem tem essa etiqueta (ou quem não tem): ela sai da lista do agente;
   - as automações que põem ou tiram essa etiqueta. Hoje, depois de excluída, esse passo da automação dá erro. A confirmação mostra o nome de cada uma, para você ajustar.
4. **Agente que só usava essa etiqueta:** a exclusão pede para ajustar o agente antes. Sem isso, o agente "só com etiquetas" ficaria sem ninguém para atender, sem aviso.
5. **Só admin vê o X e o "Adicionar".** Quem não é admin vê a lista. Se a exclusão não acontecer de fato, aparece erro, e não "Etiqueta excluída".
6. O número de etiquetas no resumo das Configurações passa a contar as do CRM.

### Fase 5 — Pôr etiqueta pelo painel do contato (sem banco)

1. **Um + no título "Etiquetas"** do painel do contato, como o que já existe em Negócios.
2. **O + abre a mesma busca do topo da conversa.** Você digita e escolhe a etiqueta. Se ela não existir, pode criar com esse nome, se for admin.
3. **Cada etiqueta do painel ganha o x** para tirar do contato.
4. **O topo e o painel ficam iguais na hora:** pôr por um aparece no outro.
5. Quem só tem leitura não vê o + nem o x.

### Fase 6 — Atalhos de teclado e o "i" da conversa (sem banco)

1. **Um "i" na caixa de texto, ao lado do clipe.** Ele abre o painel "Atalhos da conversa". No Mac aparece ⌘, no Windows aparece Ctrl.
2. **Atalhos que o painel mostra:**

   | Atalho | O que faz |
   |---|---|
   | Enter | Envia |
   | Shift + Enter | Nova linha |
   | / no começo da caixa | Respostas rápidas (novo) |
   | Esc | Tira a mensagem citada ou descarta a gravação (novo) |
   | ⌘ / (Ctrl + /) | Abre esta lista (novo) |
   | ⌘ J (Ctrl + J) | Abre o Harpi |

3. **Respostas rápidas e modelos, no mesmo painel:**
   - as variáveis `{{nome}}`, `{{primeiro_nome}}` e `{{empresa}}`, que o CRM troca pelos dados do contato;
   - **Configurar respostas rápidas**, que abre Configurações › Respostas rápidas;
   - **Modelos do WhatsApp** (API oficial), que abre Configurações › Modelos.
4. **O novo atalho "/",** como no WhatsApp Business:
   - "/" no começo da caixa abre as respostas rápidas;
   - o que você digita depois filtra pelo nome ("/preço");
   - ↑ e ↓ escolhem, Enter põe na caixa já com o nome do contato, Esc fecha e deixa o texto como está;
   - funciona igual a escolher pelo clipe hoje, inclusive para as respostas com foto ou arquivo.

### Banco

- **Migration 092** (a 091 é a da foto, no PR #66):
  - `calendars.capacity`, de 1 a 10, padrão 1;
  - a nova regra de vagas, que substitui a regra fixa de "não se cruzam";
  - as funções de repetição (089) passam a usar a mesma conta.
- Tirar a regra antiga faz o editor do Supabase mostrar o aviso de "operação destrutiva". É esperado: nenhum dado é apagado.

## Decisões para você

1. **Bloqueio e Google ocupam todas as vagas?** Proposta: sim. Um bloqueio quer dizer que o profissional não está.
2. **Mostrar as vagas no link público?** Proposta: sim, "2 vagas" ou "última vaga", só em agendas com mais de uma vaga.
3. **O mesmo cliente duas vezes no mesmo horário?** Proposta: não deixar, porque quase sempre é engano.
4. **Limite de 10 por horário?** Proposta: sim, para o personal e grupos pequenos. Turmas grandes (aula com 20 ou 30 alunos) pedem outra tela, com a lista da turma num cartão só. Fica para depois, se precisar.
5. **Áudio sai direto ao clicar em Enviar na gravação?** Proposta: sim, como no WhatsApp, com "Parar e ouvir" para quem quiser conferir antes.
6. **Tirar "Áudio" do clipe?** Proposta: sim, para não ter dois caminhos para a mesma coisa.
7. **Etiqueta que é a única de um agente:** pedir para ajustar o agente antes de excluir? Proposta: sim, para nenhum agente parar de responder sem você saber.
8. **"/" abre as respostas rápidas?** Proposta: sim, como no WhatsApp Business.
9. **Mais atalhos** (próxima conversa, transferir, encerrar)? Proposta: começar com os da tabela e acrescentar conforme o uso. No Mac, as setas com ⌥ já servem para andar no texto, e um atalho novo ali daria conflito.

## Entrega

- No mesmo PR da foto (#66), para entrar no mesmo deploy, quando você pedir.
- Antes do merge, aplicar em produção a 091 e depois a 092. Áudio, etiquetas e atalhos não precisam de banco.
- Ordem: Fase 4 (etiquetas, a correção), Fase 5 (etiqueta no painel), Fase 6 (atalhos), Fase 3 (áudio), depois Fases 1 e 2 (vagas).

## Como ficou

Tudo no PR #66, junto com a foto da agenda. Nada no ar ainda: falta aplicar a 091 e a 092 em produção e fazer o merge.

- **Fase 4, etiquetas:**
  - Configurações › Campos e etiquetas lista todas as etiquetas do CRM, inclusive as que vieram com o modelo do nicho, e só admins veem o X.
  - Antes de excluir, a janela mostra onde a etiqueta é usada: quantos contatos, quais agentes e quais automações, com link para cada uma.
  - Se a etiqueta é a única de um agente, o botão Excluir fica travado até ajustar o agente.
- **Fase 5, painel do contato:** "Adicionar" ao lado de Etiquetas busca ou cria a etiqueta, e cada etiqueta ganha um X. A conversa, o painel e o cartão Contexto se atualizam juntos.
- **Fase 6, atalhos:**
  - "Atalhos" embaixo da caixa (ou ⌘/ / Ctrl+/) abre a tabela de atalhos, as variáveis das respostas rápidas e os links para configurar respostas e modelos.
  - "/" no começo da caixa abre as respostas rápidas, filtradas pelo que vem depois. Enter nunca envia um "/…" por engano.
- **Fase 3, áudio:**
  - Com a caixa vazia, o microfone fica no lugar do Enviar. A gravação mostra o nível da voz e tem Pausar, Descartar, "Parar e ouvir" e Enviar.
  - Enviar manda o áudio na hora. Aos 5 minutos a gravação para e fica para ouvir antes de enviar. O "Áudio" saiu do clipe.
- **Fase 1, regra das vagas (migration 092):** como no plano.
  - O banco responde 23P01 como antes, e agora diz o motivo: lotado, ocupado ou o mesmo cliente. Cada lugar mostra a frase certa: a agenda, o link público ("Você já tem um horário marcado nesse mesmo horário"), a Harpi e os agentes.
- **Fase 2, a grade:**
  - **Faixas:** uma faixa por vaga até 4 vagas. Acima de 4, uma faixa por vaga ficaria fina demais para ler o nome, então os cartões dividem a largura entre quem está lá, e o "N de M" mostra o resto.
  - **Largura:** a coluna de uma agenda com 3 ou 4 vagas fica mais larga que as outras.
  - **Etiquetas no horário:** "2 de 3" ou "lotado" (em âmbar) aparece na linha de cima de cada trecho ocupado, contando o pico de pessoas ao mesmo tempo. Um bloqueio sozinho não ganha etiqueta, porque já diz "Bloqueado".
  - **Clique e arrasto:**
    - clicar no espaço livre de um horário com vaga abre o agendamento nessa agenda;
    - arrastar para um horário lotado avisa "Esse horário já está lotado" antes de chamar o banco;
    - arrastar para um horário do mesmo cliente avisa "Esse cliente já está marcado nesse horário".
  - **Link público:** cada horário mostra "· 3 vagas" ou "· última vaga".
