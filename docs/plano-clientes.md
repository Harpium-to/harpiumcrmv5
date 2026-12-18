# Plano: Clientes dentro de Contatos

Status: **proposta, aguardando aprovação** (2026-12-18).

## O pedido

> "Na parte de contatos é importante ter uma parte de clientes também, para conseguirmos fazer automações com quem já é nosso cliente, e ter infos deles ali."

Hoje o CRM sabe *mais ou menos* quem é cliente: o "Contexto do contato" (088) lê isso dos negócios ganhos ou pela IA, mas só como um selo na conversa. Não dá para listar os clientes, guardar dados deles nem usar "é cliente" numa automação ou transmissão.

## Como fica

### Fase 1: marcar quem é cliente (migration 109)

- Novos campos no contato:
  - `cliente_desde` (data; vazio = não é cliente);
  - `cliente_status` (`ativo`, `pausado`, `cancelado`);
  - `cliente_plano` (texto livre: "Mensal 3x", "Pacote 10 aulas"…);
  - `cliente_valor` (valor por mês, opcional);
  - `cliente_obs` (anotações).
- Formas de marcar:
  - Botão **"Marcar como cliente"** no painel do contato (Caixa de entrada e Contatos).
  - **Em lote**: selecionar vários na lista de Contatos → "Marcar como clientes".
  - **Importar planilha** (CSV/Excel) com nome + telefone + plano.
  - Opcional, ligado por CRM: **negócio ganho vira cliente sozinho**.
- O selo "Cliente" do Contexto do contato passa a usar esse campo primeiro, porque é a informação mais confiável.

### Fase 2: aba "Clientes" em Contatos

- Abas no topo de Contatos: **Todos · Clientes · Leads**.
- Lista de clientes com: nome, telefone, cliente desde, plano, valor, situação e última conversa.
- Filtros: ativos/pausados/cancelados, plano, etiqueta e "sem conversa há X dias".
- Números no topo: clientes ativos, novos no mês, cancelados no mês e soma dos valores (receita mensal).
- Abrir um cliente mostra a ficha com os dados acima, a agenda dele (os agendamentos ligados ao contato), os negócios e as conversas.
- Exportar a lista.

### Fase 3: automações e transmissões com clientes

- Novos gatilhos:
  - **"Virou cliente"**, para boas-vindas e onboarding.
  - **"Cliente pausou / cancelou"**, para tentar recuperar.
  - **"Cliente há X dias/meses"**, para aniversário de cliente e renovação.
- Novo filtro em qualquer automação: **"só clientes" / "só quem não é cliente"** (e por plano).
- Transmissões: público **"Clientes ativos"** (e por plano).
- Agentes de IA: o agente sabe que a pessoa é cliente (e qual plano) e pode ter um público "só clientes", aproveitando o campo que já existe.

### Fase 4: campos próprios de cliente

- Campos personalizados que aparecem só para clientes, por CRM. Exemplos no estúdio da Mônica: "Professor", "Treino", "Objetivo".
- Usar esses campos em filtros e automações.

## Caso Mônica Cury

Os 73 alunos da planilha (já na agenda, em "A definir") são exatamente "clientes". Com a Fase 1:

- quem já conversou pelo WhatsApp é achado pelo nome e marcado como cliente (plano = frequência da planilha);
- quem não tem contato pode ser importado quando houver telefone;
- os agendamentos dos alunos podem ser ligados ao contato. Só com um OK, porque o contato ligado recebe confirmação e lembrete pelo WhatsApp.

## Decisões em aberto

1. Negócio ganho vira cliente sozinho? Sugestão: **sim, ligado por padrão**, com opção de desligar.
2. "Cliente" substitui a etiqueta "Aluno" no estúdio, ou os dois convivem? Sugestão: cliente é o campo; etiqueta é livre.
3. Valor mensal aparece para quem só visualiza o CRM? Sugestão: **não**, só para admin e gestor.

## Ordem sugerida

Fase 1 + Fase 2 juntas (um PR, migration 109), depois a Fase 3, depois a Fase 4.
