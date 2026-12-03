# Plano: contexto do contato para quem atende

Data: 3 de dezembro de 2026. Status: **Fases 1 e 2 aprovadas e prontas** no branch `feat/contexto-atendimento`, ainda fora do ar. Para ir ao ar: aplicar a migration 088 e fazer o merge. A Fase 3 fica para depois.

## O problema

Muitos clientes usam o mesmo WhatsApp para vender e para atender quem já comprou. Quem abre a conversa não sabe, de cara, se fala com um cliente, com alguém que quer ser cliente ou com outro assunto (fornecedor, engano, pessoal). Aí responde no tom errado: oferece o produto para quem já comprou, ou trata uma reclamação como venda.

## O que já existe

| Onde | O que faz hoje | O que falta |
|---|---|---|
| Painel lateral da conversa | Mostra etiquetas, negócios (com a etapa), notas e campos do lead | Quem atende precisa juntar tudo de cabeça. Nada diz "é cliente" |
| IA que responde e "Sugerir resposta" | Leem o perfil do contato (nome, etiquetas, campos, até 3 negócios **abertos**) e as últimas 20 mensagens | Não veem negócio ganho nem perdido: não sabem que a pessoa já comprou |
| IA passando a conversa para a equipe | Deixa uma nota: "passou depois de N respostas. Última mensagem: …" | Não resume o que a pessoa quer |
| Setores com "IA escolhe o setor" | A IA escolhe Comercial ou Suporte, por exemplo | Só quando a IA passa a conversa, não quando a pessoa chega |

Conclusão: o CRM **não tem** um resumo de "quem é e o que quer" para quem atende.

## A proposta

Um cartão **Contexto** no topo da conversa e um selo na lista de conversas:

- **Situação:** Cliente · Em negociação · Quer ser cliente · Não fechou · Outro assunto · Sem histórico.
- **Assunto agora:** uma frase. Exemplo: "Quer remarcar a aula experimental".
- **Histórico:** uma ou duas frases. Exemplo: "Matriculou em 12/10 no plano mensal. Falou com a equipe 3 vezes".
- **Como tratar:** uma sugestão curta. Exemplo: "É aluna: tratar como suporte, não oferecer matrícula".

De onde vem cada coisa:

1. **Dos dados do CRM, sem IA:**
   - negócio ganho → Cliente;
   - negócio aberto → Em negociação;
   - só negócios perdidos → Não fechou;
   - lead recebido, sem negócio → Quer ser cliente;
   - nada disso → Sem histórico.
2. **Da IA,** lendo as últimas 30 mensagens, o perfil, os negócios e as notas:
   - confirma ou corrige a situação. Exemplo: tem negócio aberto, mas fala como aluna e pede a segunda via do boleto;
   - escreve o assunto, o histórico e a sugestão.

## Fases

### Fase 1. Situação pelos dados (pequena, sem custo de IA)

- O selo de situação na lista de conversas e no topo da conversa.
- A IA que responde e o "Sugerir resposta" passam a ver os negócios ganhos e perdidos, além dos abertos, para não vender a quem já comprou.
- Sem migration.
- **Pronto quando:** abrir a conversa de quem tem negócio ganho mostra "Cliente" sem clicar em nada.

### Fase 2. Contexto com IA (média)

- O cartão Contexto, gerado sozinho quando:
  - a conversa é nova;
  - ou o cliente escreve depois de 6 horas sem mensagem.
- Também há o botão "Atualizar".
- Fica guardado na conversa (migration 088), para não gastar IA a cada vez que alguém abre a conversa.
- Usa a chave de IA do próprio CRM e conta no uso de IA. CRM sem IA fica só com a Fase 1.
- **Pronto quando:** quem atende sabe, sem rolar a conversa, se é cliente e o que a pessoa quer.

### Fase 3. Usar a situação na distribuição e nos agentes (média, opcional)

- Regra de chegada nova: cliente vai para um setor (por exemplo, Sucesso do Cliente) e quem quer ser cliente vai para outro (Comercial).
- O agente de IA recebe a situação. O SDR não aborda quem já é cliente e passa para o setor certo.

## Decisões para você

1. **Quando gerar o contexto.** Recomendo automático (conversa nova, ou volta depois de 6 horas) e o botão "Atualizar". A alternativa é só pelo botão. O custo é uma chamada curta de IA por volta de conversa, na chave do CRM.
2. **Selo na lista de conversas.** Recomendo mostrar. Depois dá para filtrar "Clientes" e "Quer ser cliente".
3. **Fase 3.** Recomendo deixar para depois de ver as Fases 1 e 2 funcionando.

## Como ficou (Fases 1 e 2)

- **Selo na lista de conversas**, ao lado do nome: Cliente, Em negociação, Quer ser cliente, Não fechou ou Outro assunto. "Sem histórico" não mostra selo.
- **Cartão Contexto** no topo da conversa:
  - a situação;
  - o assunto agora;
  - o histórico e como tratar, que dá para recolher;
  - o botão "Atualizar".
- **CRM sem IA:** o cartão mostra só a situação "pelos negócios do CRM".
- **Quando a IA lê a conversa.** Só quando alguém da equipe abre a conversa, e só se:
  - a conversa nunca foi lida;
  - os negócios mudaram desde a leitura;
  - ou o cliente voltou depois de 6 horas sem mensagens.
- **O que não gasta IA:**
  - abrir de novo uma conversa já lida;
  - conversa sem mensagem do cliente;
  - conversa cujo cliente não escreve há mais de 7 dias (aí só pelo botão);
  - quem só tem acesso de leitura;
  - CRM suspenso.
- **Situação da IA x dados.** A situação da IA vale enquanto os negócios forem os mesmos de quando ela leu. Se um negócio é ganho depois, o selo passa a "Cliente" na hora, e a IA lê de novo quando alguém abrir a conversa.
- **IA que responde e "Sugerir resposta":** passam a ver a situação e até 3 negócios ganhos ou perdidos, com a data, além dos abertos.
- **Uso de IA** (Agentes › Configuração): mostra também "Harpi" e "Contexto das conversas". Antes, a tela quebrava quando havia uso do Harpi; isso foi corrigido junto.
- **Migration 088:**
  - a tabela `conversation_contexts`;
  - a função `conversation_situations`, para a lista;
  - um índice em negócios por contato;
  - o modo `context` no uso de IA.

