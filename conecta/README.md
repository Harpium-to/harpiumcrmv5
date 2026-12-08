# Harpium Conecta

Servidor próprio de WhatsApp da Harpium, feito com o [Baileys](https://baileys.wiki) (biblioteca livre, MIT). Ele mantém os números conectados como aparelhos do WhatsApp Web e **fala o mesmo "idioma" da UAZAPI**. O CRM conversa com ele sem mudar nada: só troca o endereço do servidor.

Plano: `docs/plano-agente-autonomo.md`, Fase 6.

## O que faz

- Conecta números por **QR code** ou pelo **código de 8 dígitos** (Aparelhos conectados › Conectar com número de telefone).
- Reconecta sozinho quando a conexão cai. Para quando o número sai do aparelho (logout), quando outro aparelho assume ou quando o WhatsApp bloqueia.
- Manda texto, foto, vídeo, documento, áudio de voz, reação e "digitando…".
- Recebe mensagens, inclusive as que a equipe digita no próprio celular.
- Baixa a mídia recebida e converte áudio para MP3, para tocar em qualquer navegador.
- Busca a foto de perfil e confere se o número tem WhatsApp.
- Guarda a sessão de cada número no Supabase, cifrada (migration 104). Um novo deploy não pede QR de novo.
- Guarda as mensagens dos últimos 7 dias, cifradas: servem para reações, respostas citadas, reenvios e download de mídia.

## O que não faz (diferenças da UAZAPI)

- **Não importa o histórico antigo.** O botão "Trazer conversas antigas" não encontra nada. Só chega o que acontecer depois de conectar.
- **Botões e listas vão como texto numerado** ("1. Manhã / 2. Tarde"). Quando o cliente responde "1" ou o nome da opção, o CRM recebe como se ele tivesse tocado no botão, e os fluxos seguem normalmente. Botões de clientes não oficiais não são confiáveis no WhatsApp hoje.
- **Não deixa o número "online".** O celular continua recebendo as notificações.

## Como pôr no ar (Railway)

1. Aplique a migration `supabase/migrations/104_harpium_conecta.sql` no Supabase do CRM.
2. No Railway, crie um serviço a partir deste repositório com **Root Directory = `conecta`**. O `railway.json` já usa o Dockerfile, que instala o ffmpeg. Deixe **uma réplica só**: cada número é uma conexão aberta, e duas réplicas derrubariam uma à outra.
3. Configure as variáveis, como em `.env.example`:
   - `CONECTA_ADMIN_TOKEN`: um segredo longo (`openssl rand -hex 32`).
   - `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY`: os do CRM.
   - `CONECTA_CHAVE`: `openssl rand -hex 32`. **Guarde num lugar seguro.** Sem ela, todos os números precisam do QR de novo.
   - `CONECTA_PUBLIC_URL`: o domínio público que o Railway der ao serviço.
4. Gere o domínio público no Railway e abra `https://<domínio>/saude`. Deve responder `{"ok":true,...}`.
5. No Netlify do CRM, adicione `CONECTA_BASE_URL` (o domínio) e `CONECTA_ADMIN_TOKEN` (o mesmo valor). Depois:
   - em Configurações › WhatsApp (caminho não oficial), o administrador escolhe **Harpium Conecta** antes do primeiro QR;
   - com `FOTOS_SERVIDOR=conecta`, os novos "leitores de fotos" (Fase 2b) e o número da agência (Fase 2c) também vão para o Conecta, sem custo por número.

## Custos e riscos

- Um servidor sempre ligado: no Railway, algo entre US$ 5 e 20 por mês para dezenas de números. O consumo por número só se confirma com uso real.
- **O risco de bloqueio é o mesmo da UAZAPI**: é uma conexão não oficial. Não use para disparo em massa. Os próprios mantenedores do Baileys dizem que não apoiam spam.
- O Baileys lança versões com frequência. A versão está fixada em `package.json` (7.1.1). Atualize com calma, testando num número da Harpium antes.

## Desenvolvimento

```bash
cd conecta
npm install
npm test        # compila e roda os testes (node --test)
npm start       # precisa das variáveis de .env.example
```

O contrato HTTP é o subconjunto da UAZAPI que o CRM usa (`src/lib/uazapi/api.ts` no CRM):

- `instance/create` (com `admintoken`);
- `instance/connect`, `instance/status`, `instance/disconnect`;
- `webhook`;
- `send/text`, `send/media`, `send/menu`;
- `message/presence`, `message/react`, `message/download`;
- `chat/avatar`, `chat/check`, `chat/find`.

Os webhooks saem no formato plano da UAZAPI (`EventType` + `message`), lido por `src/lib/uazapi/parse.ts` no CRM.
