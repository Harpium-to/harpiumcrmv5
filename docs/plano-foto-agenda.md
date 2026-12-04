# Plano: foto de cada profissional na agenda

Pedido de 2026-12-03, aprovado no mesmo dia com as três propostas. Status: **pronto no PR `feat/foto-agenda`**, fora do ar: falta aplicar a migration 091 em produção e fazer o merge (sem deploy até você pedir).

## O que foi pedido

Pôr uma foto em cada agenda (por exemplo, a agenda "Marcos" com a foto dele), para a agenda da equipe mostrar cada profissional com a sua foto.

## Como está hoje

- Cada agenda tem nome e cor. Onde ela aparece, aparece uma bolinha da cor ao lado do nome.
- A agenda não está ligada a uma pessoa da equipe: o "Marcos" pode nem ter login no CRM.
- Os agentes de IA já têm foto. Ela fica no mesmo lugar das fotos de perfil (o bucket `avatars`), na pasta de quem enviou. A agenda pode usar o mesmo caminho, sem bucket novo.

## O que muda

1. **Enviar a foto.** Em Agendas › Gerenciar agendas, cada agenda ganha o campo "Foto", com Enviar, Trocar e Tirar.
   - Aceita PNG, JPG ou WEBP de até 2 MB.
   - O navegador recorta a foto em quadrado e reduz para 256 px antes de enviar, para a agenda carregar rápido mesmo com muitas fotos.
2. **Sem foto:** um círculo na cor da agenda com as iniciais ("MA" para Marcos Almeida), no lugar da bolinha.
3. **Onde a foto aparece:**
   - agenda da equipe: no topo de cada coluna, foto e nome; clicar continua abrindo a semana da pessoa;
   - os botões do topo, que escolhem quais agendas ver;
   - a lista do dia (celular);
   - a escolha da agenda ao marcar um horário;
   - o link público de agendamento: o cliente vê a foto do profissional ao lado do nome.
   - A impressão da agenda continua sem foto.
4. **Migration 091:** só a coluna `calendars.avatar_url`. Sem tabela nova e sem bucket novo.
5. **Arquivo antigo:** trocar ou tirar a foto apaga o arquivo anterior, mas só se nenhuma outra agenda, agente ou perfil estiver usando o mesmo arquivo (a regra que os agentes já seguem).

## Decisões para você

1. **De onde vem a foto.** Proposta: cada agenda tem a sua foto, enviada ali. A outra opção é ligar a agenda a uma pessoa da equipe e usar a foto do perfil dela. Ela só serve para quem tem login no CRM, por isso fica para depois, se fizer falta.
2. **Link público de agendamento:** mostrar a foto para o cliente? Proposta: sim.
3. **Quem troca a foto:** quem já pode gerenciar agendas. Mais ninguém.

## Entrega

- Um PR, com a migration 091 aplicada em produção antes do merge.
- Um deploy só. Se não for urgente, ele vai junto com o próximo lote, por causa dos créditos do Netlify.

## Como ficou

- **Gerenciar agendas:** cada agenda tem "Foto", com Enviar foto, Trocar foto e Tirar.
  - O navegador recorta a foto no centro, em quadrado de 256 px (WEBP, ou JPG no Safari), antes de enviar.
  - Aceita PNG, JPG ou WEBP de até 15 MB, porque a foto é reduzida antes de subir.
  - A foto só sobe quando a agenda é salva; se salvar falhar, o arquivo enviado é apagado.
- **Sem foto,** ou se o endereço da foto não abrir: iniciais na cor da agenda ("Sala 2" vira "S2"). Em volta da foto há um anel na cor da agenda, que continua dizendo de que cor são os horários da pessoa.
- **Onde aparece:**
  - na agenda da equipe, no topo de cada coluna, com o nome e quantos agendamentos tem;
  - nos botões de mostrar ou esconder agendas, e no nome quando há uma agenda só;
  - na lista do dia;
  - na escolha de agenda ao marcar um horário e em "Horários livres";
  - em Gerenciar agendas e em Configurações › Agenda;
  - no link público de agendamento, ao lado de "Agendar com …". Sem foto, continua o ícone de calendário.
- **Banco:** a migration 091 só acrescenta `calendars.avatar_url` (até 500 caracteres, começando com http). Só admins mudam, pela regra que já vale para as agendas.
- **Arquivo antigo:** trocar ou tirar a foto apaga o arquivo anterior, se nenhuma outra agenda, agente ou perfil usar o mesmo arquivo.
- **Antes da 091 no ar,** o campo Foto não aparece e o resto da agenda funciona como hoje.
