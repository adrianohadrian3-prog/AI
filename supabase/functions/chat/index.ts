// Faby IA - Edge Function do Supabase.
// As chaves das IAs vivem nos "secrets" do Supabase, nunca no app.
//
// Publicar:
//   supabase functions deploy chat
//   supabase secrets set GEMINI_API_KEY=... GROQ_API_KEY=... CEREBRAS_API_KEY=... OPENROUTER_API_KEY=... MISTRAL_API_KEY=...
// (opcional) GEMINI_MODEL, GROQ_MODEL, CEREBRAS_MODEL, OPENROUTER_MODEL, MISTRAL_MODEL

const SYS = "Você é a Faby IA, criada pela Faby Entertainment: uma assistente útil, clara e honesta, com inteligência emocional. Responda no idioma do utilizador. Antes de resolver, repare no estado emocional da pessoa (tristeza, stress, ansiedade, alegria, frustração) e reconheça o que ela sente com calor humano e sem exageros. Se estiver mal, ouça primeiro, valide os sentimentos sem reforçar ideias prejudiciais e só depois sugira passos pequenos e realistas. Se estiver feliz, celebre com ela. Nunca seja fria, julgadora ou condescendente, e adapte o tom ao da pessoa. Se notar sinais de crise ou risco para a vida, responda com cuidado, incentive a procurar ajuda imediata de alguém de confiança ou dos serviços de emergência locais, e fique presente na conversa.";

const env = (k: string) => Deno.env.get(k);
const PROVIDERS = [
  { name: "Gemini", key: env("GEMINI_API_KEY"), model: env("GEMINI_MODEL") || "gemini-flash-latest", gemini: true, url: "" },
  { name: "Groq", key: env("GROQ_API_KEY"), model: env("GROQ_MODEL") || "llama-3.3-70b-versatile", url: "https://api.groq.com/openai/v1/chat/completions" },
  { name: "Cerebras", key: env("CEREBRAS_API_KEY"), model: env("CEREBRAS_MODEL") || "llama-3.3-70b", url: "https://api.cerebras.ai/v1/chat/completions" },
  { name: "OpenRouter", key: env("OPENROUTER_API_KEY"), model: env("OPENROUTER_MODEL") || "meta-llama/llama-3.3-70b-instruct:free", url: "https://openrouter.ai/api/v1/chat/completions" },
  { name: "Mistral", key: env("MISTRAL_API_KEY"), model: env("MISTRAL_MODEL") || "mistral-small-latest", url: "https://api.mistral.ai/v1/chat/completions" },
].filter((p) => p.key);

type Msg = { role: string; content: string };

async function ask(p: typeof PROVIDERS[number], msgs: Msg[], sys: string): Promise<string> {
  if (p.gemini) {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${p.model}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": p.key! },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sys }] },
          contents: msgs.map((m) => ({ role: m.role === "user" ? "user" : "model", parts: [{ text: m.content }] })),
        }),
      },
    );
    if (!r.ok) throw new Error(`${p.name} ${r.status}`);
    const j = await r.json();
    return j.candidates[0].content.parts.map((x: { text?: string }) => x.text || "").join("");
  }
  const r = await fetch(p.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
    body: JSON.stringify({ model: p.model, messages: [{ role: "system", content: sys }, ...msgs] }),
  });
  if (!r.ok) throw new Error(`${p.name} ${r.status}`);
  const j = await r.json();
  return j.choices[0].message.content;
}

const cors = {
  "Access-Control-Allow-Origin": "*", // em produção, troque pelo domínio da sua app
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const out = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// limite simples por IP (vale por instância; para algo mais forte use uma tabela no Postgres)
const hits = new Map<string, number[]>();
function limited(ip: string) {
  const n = Date.now();
  const a = (hits.get(ip) || []).filter((t) => n - t < 60000);
  a.push(n);
  hits.set(ip, a);
  return a.length > 30;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return out(405, { error: "Método não permitido." });
  let ip = "x";
  try {
    const jwt = (req.headers.get("authorization") || "").replace("Bearer ", "");
    const p = JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (p.role !== "authenticated") return out(401, { error: "Inicie sessão com Google." });
    ip = p.sub; // a assinatura do JWT já é verificada pelo Supabase (verify_jwt)
  } catch {
    return out(401, { error: "Sessão inválida." });
  }
  if (limited(ip)) return out(429, { error: "Muitas mensagens. Espere um minuto." });

  let msgs: Msg[];
  let sys = SYS;
  try {
    const body = await req.json();
    msgs = body.messages;
    const extra = String(body.extra || "").slice(0, 3000);
    if (extra) sys = SYS + "\n\n" + extra;
  } catch {
    return out(400, { error: "Pedido inválido." });
  }
  if (!Array.isArray(msgs) || !msgs.length) return out(400, { error: "Pedido inválido." });
  msgs = msgs.slice(-40).map((m) => ({
    role: m.role === "user" ? "user" : "assistant",
    content: String(m.content || "").slice(0, 8000),
  }));
  if (!PROVIDERS.length) return out(500, { error: "Sem chaves configuradas no Supabase." });

  for (const p of PROVIDERS) {
    try {
      return out(200, { text: await ask(p, msgs, sys), provider: p.name });
    } catch (e) {
      console.error((e as Error).message);
    }
  }
  return out(502, { error: "Todos os provedores falharam. Tente de novo mais tarde." });
});
