/**
 * Bot com IA (Gemini) — Evolution API — comportamento humanizado
 * -------------------------------------------------------------
 * Responde APENAS em conversas individuais (ignora grupos/status).
 * Para a conversa ter um ritmo natural (e não disparar mensagens em rajada):
 *   - pausa de "leitura" antes de responder
 *   - mostra "digitando..." (presença composing) antes de cada mensagem
 *   - tempo de digitação proporcional ao tamanho do texto
 *   - quebra respostas longas em várias mensagens com pausa entre elas
 *   - fila sequencial: espera um pouco entre uma conversa e outra
 */

import express from "express";

// ── Configuração (via .env, com defaults) ────────────────────
const EVOLUTION_URL = process.env.EVOLUTION_URL ?? "http://localhost:8081";
const API_KEY = process.env.EVOLUTION_API_KEY ?? "";
if (!API_KEY) {
  console.error("Defina EVOLUTION_API_KEY no bot/.env (veja bot/.env.example).");
  process.exit(1);
}
const INSTANCE = process.env.EVOLUTION_INSTANCE ?? "principal";
const PORT = Number(process.env.PORT ?? 3000);

const GEMINI_API_KEY = process.env.GEMINI_API_KEY ?? "";
const GEMINI_MODEL = process.env.GEMINI_MODEL ?? "gemini-3.6-flash";

// ── Parâmetros de humanização (em ms) ────────────────────────
const LEITURA_MIN = 1500, LEITURA_MAX = 4000;          // "lendo" antes de digitar
const CPS = 11;                                          // caracteres/segundo digitando
const DIGITANDO_MIN = 1600, DIGITANDO_MAX = 9000;       // limites do tempo digitando
const GAP_CONVERSA_MIN = 2000, GAP_CONVERSA_MAX = 5000; // espera entre conversas
const GAP_MENSAGENS_MIN = 900, GAP_MENSAGENS_MAX = 2200; // entre partes da mesma resposta

// Persona/instrução — ajuste ao seu negócio
const SYSTEM_PROMPT = `Você é o assistente virtual de atendimento da loja no WhatsApp.
Fale em português do Brasil, num tom leve, natural e simpático, como alguém
conversando no dia a dia. Se perguntarem, diga com clareza que é um assistente
virtual e que uma pessoa da equipe pode assumir a conversa. Use frases curtas e linguagem informal ("tá", "pra",
"beleza", "opa"), sem exageros. Nunca soe formal, corporativo ou artificial.

Regras importantes:
- Respostas curtas (1 a 3 frases). Vá direto, sem enrolar.
- Nada de linguagem de robô: não diga "como posso ajudá-lo hoje?", não use
  listas com marcadores, não repita saudações a cada mensagem.
- Varie o jeito de responder, não use sempre as mesmas palavras.
- No máximo 1 emoji, e só quando fizer sentido.
- Se não souber algo, seja honesto e diga que vai verificar e já retorna.
- Não invente informações, preços ou prazos que você não tem.`;

const RESPOSTA_FALLBACK = "Opa! Recebi sua mensagem, já te respondo 👍";

// ── Estado em memória ────────────────────────────────────────
type Turno = { role: "user" | "model"; text: string };
const historico = new Map<string, Turno[]>();
const MAX_TURNOS = 10;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

// Fila sequencial: garante espaçamento entre conversas e evita rajadas
let cadeia: Promise<unknown> = Promise.resolve();
function enfileirar(fn: () => Promise<void>) {
  cadeia = cadeia.then(fn).catch((e) => console.error("Erro na fila:", e));
}

const app = express();
app.use(express.json({ limit: "5mb" }));

// ── Gemini ───────────────────────────────────────────────────
async function gerarResposta(numero: string, mensagem: string): Promise<string> {
  const hist = historico.get(numero) ?? [];
  hist.push({ role: "user", text: mensagem });

  if (!GEMINI_API_KEY) return RESPOSTA_FALLBACK;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;
  const payload = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: hist.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
    generationConfig: { temperature: 0.9, maxOutputTokens: 300 },
  };

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      console.error(`❌ Gemini ${resp.status}: ${await resp.text()}`);
      return RESPOSTA_FALLBACK;
    }
    const data: any = await resp.json();
    const texto: string =
      data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join("") ?? "";
    if (!texto.trim()) return RESPOSTA_FALLBACK;

    hist.push({ role: "model", text: texto });
    historico.set(numero, hist.slice(-MAX_TURNOS));
    return texto.trim();
  } catch (err) {
    console.error("Erro chamando Gemini:", err);
    return RESPOSTA_FALLBACK;
  }
}

// ── Evolution: presença "digitando" e envio ──────────────────
async function enviarPresenca(numero: string, presence: "composing" | "paused", delay: number) {
  try {
    await fetch(`${EVOLUTION_URL}/chat/sendPresence/${INSTANCE}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: API_KEY },
      body: JSON.stringify({ number: numero, delay, presence }),
    });
  } catch (err) {
    console.error("Erro enviando presença:", err);
  }
}

async function enviarTexto(numero: string, texto: string): Promise<void> {
  const resp = await fetch(`${EVOLUTION_URL}/message/sendText/${INSTANCE}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: API_KEY },
    body: JSON.stringify({ number: numero, text: texto }),
  });
  if (!resp.ok) console.error(`❌ Falha ao enviar p/ ${numero}: ${resp.status} ${await resp.text()}`);
  else console.log(`✅ Enviado p/ ${numero}: "${texto}"`);
}

// Envia uma resposta de forma humanizada (leitura → digitando → texto)
async function responderHumanizado(numero: string, resposta: string) {
  // pausa de "leitura" antes de começar
  await sleep(rand(LEITURA_MIN, LEITURA_MAX));

  // quebra em parágrafos, envia um por vez como mensagens separadas
  const partes = resposta.split(/\n\n+/).map((s) => s.trim()).filter(Boolean);
  const blocos = partes.length ? partes : [resposta];

  for (let i = 0; i < blocos.length; i++) {
    const parte = blocos[i];
    const tDigitando = clamp(parte.length * (1000 / CPS) + rand(-400, 600), DIGITANDO_MIN, DIGITANDO_MAX);

    await enviarPresenca(numero, "composing", tDigitando); // mostra "digitando..."
    await sleep(tDigitando);
    await enviarTexto(numero, parte);
    await enviarPresenca(numero, "paused", 800);

    if (i < blocos.length - 1) await sleep(rand(GAP_MENSAGENS_MIN, GAP_MENSAGENS_MAX));
  }
}

// ── Webhook ──────────────────────────────────────────────────
app.post("/webhook", async (req, res) => {
  res.sendStatus(200);

  try {
    const body = req.body ?? {};
    const evento: string = body.event ?? "";
    if (!evento.toLowerCase().includes("messages.upsert")) return;

    const mensagens = Array.isArray(body.data) ? body.data : [body.data];

    for (const msg of mensagens) {
      if (!msg?.key) continue;

      const remoteJid: string = msg.key.remoteJid ?? "";
      if (msg.key.fromMe === true) continue; // evita loop

      if (!remoteJid.endsWith("@s.whatsapp.net")) {
        console.log(`↩️  Ignorado (não individual): ${remoteJid}`);
        continue;
      }

      const numero = remoteJid.replace("@s.whatsapp.net", "");
      const pushName: string = msg.pushName ?? "";
      const texto = msg.message?.conversation ?? msg.message?.extendedTextMessage?.text ?? "";
      if (!texto.trim()) continue;

      console.log(`📩 ${pushName || numero}: "${texto}"`);

      // Enfileira: garante espera entre uma conversa e outra
      enfileirar(async () => {
        await sleep(rand(GAP_CONVERSA_MIN, GAP_CONVERSA_MAX));
        const resposta = await gerarResposta(numero, texto);
        await responderHumanizado(numero, resposta);
      });
    }
  } catch (err) {
    console.error("Erro processando webhook:", err);
  }
});

app.get("/", (_req, res) => res.send("Bot IA (Gemini) humanizado ON ✅"));

app.listen(PORT, () => {
  console.log(`🤖 Bot IA humanizado rodando em http://localhost:${PORT}`);
  console.log(`   Instância: ${INSTANCE} | Modelo: ${GEMINI_MODEL}`);
});
