# Evolution API + Bot de Atendimento com IA (Gemini)

WhatsApp API self-hosted (Evolution API v2) rodando via Docker, com um bot em
Node/TypeScript que responde automaticamente **apenas em conversas individuais**,
usando o Google Gemini para gerar respostas naturais e curtas.

## Stack

- **Evolution API** (`evoapicloud/evolution-api`) + **PostgreSQL 16** + **Redis 7** (docker-compose)
- **Bot**: Node + TypeScript + Express, respostas via **Gemini** (`gemini-3.6-flash`)

## Arquitetura

```
WhatsApp ──► Evolution API (Docker) ──webhook──► Bot (Node + TypeScript + Express)
                 │  Postgres + Redis                 │
                 ◄──────── sendText / presence ──────┤
                                                     └──► Google Gemini (histórico das últimas 10 mensagens)
```

- Fila sequencial: uma conversa por vez, com intervalo entre elas.
- Histórico por contato em memória, limitado às últimas 10 mensagens.
- Se o Gemini falhar ou não houver chave, o bot manda uma resposta curta de espera em vez de travar.

## Como rodar

### 1. Subir a Evolution API

```bash
cp .env.example .env   # e preencha a AUTHENTICATION_API_KEY
docker compose up -d
```

- API: http://localhost:8081
- Painel (Manager): http://localhost:8081/manager

### 2. Conectar uma instância de WhatsApp

Pelo Manager, crie uma instância e escaneie o QR Code (WhatsApp > Aparelhos conectados).

### 3. Rodar o bot

```bash
cd bot
cp .env.example .env   # preencha EVOLUTION_API_KEY e GEMINI_API_KEY
npm install
npm start
```

### 4. Apontar o webhook da Evolution para o bot

```
POST http://localhost:8081/webhook/set/{instancia}
{
  "webhook": {
    "enabled": true,
    "url": "http://host.docker.internal:3000/webhook",
    "events": ["MESSAGES_UPSERT"]
  }
}
```

> A URL usa `host.docker.internal` porque a Evolution roda no Docker e o bot no host.

## Comportamento do bot

- Responde só a conversas individuais (`@s.whatsapp.net`); ignora grupos e status.
- Ritmo natural de conversa: mostra "digitando...", faz uma pausa de leitura, espera
  entre conversas, quebra respostas longas e varia os tempos. Assim o bot não dispara
  mensagens em rajada.
- O assistente se apresenta como virtual quando perguntado, e uma pessoa pode assumir a conversa.
- Persona ajustável na constante `SYSTEM_PROMPT` em `bot/bot.ts`.

## Segurança

Os arquivos `.env` (com as chaves reais) **não** são versionados. Use os `.env.example`.
