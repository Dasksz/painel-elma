// Painel ELMA — etapa 2: sincroniza chamados do WAHA (SOMENTE LEITURA).
// Nenhuma mensagem é enviada por aqui. A chave do WAHA fica nos secrets
// da função (WAHA_API_KEY / WAHA_BASE_URL), nunca no cliente.
// Deploy: projeto EVOLUÇÃO ANUAL (vawrdqreibhlfsfvxbpv), não o RH PRIME.
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  // Só usuário autenticado do painel pode disparar a sincronização.
  const auth = req.headers.get("Authorization") ?? "";
  const { data: userData, error: userErr } = await supabase.auth.getUser(
    auth.replace("Bearer ", ""),
  );
  if (userErr || !userData.user) {
    return new Response(JSON.stringify({ error: "não autenticado" }), {
      status: 401, headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  const base = (Deno.env.get("WAHA_BASE_URL") ?? "").replace(/\/$/, "");
  const key = Deno.env.get("WAHA_API_KEY") ?? "";
  const headers = { "X-Api-Key": key };
  const res = await fetch(`${base}/api/default/chats/overview?limit=50`, { headers });
  if (!res.ok) {
    return new Response(JSON.stringify({ error: `WAHA ${res.status}` }), {
      status: 502, headers: { ...cors, "Content-Type": "application/json" },
    });
  }
  const chats = await res.json();

  // Nome só quando há certeza: contato salvo na agenda (name).
  // Pushname NÃO é usado (decisão do Daniel, 31/12) — sem nome confirmado,
  // o painel mostra o número. Pedir o nome na abertura é fluxo da ELMA
  // (etapa 4, aprovação separada).
  const nomes = new Map<string, string>();
  try {
    const cres = await fetch(`${base}/api/contacts/all?session=default&limit=1000`, { headers });
    if (cres.ok) {
      for (const c of await cres.json()) {
        const nome = (c.name || "").trim();
        if (!nome || /^[+\d\s()-]+$/.test(nome)) continue;
        if (c.id) nomes.set(String(c.id), nome);
        const numero = String(c.id ?? "").split("@")[0];
        if (numero) nomes.set(numero, nome);
      }
    }
  } catch { /* segue sem nomes da agenda */ }
  const nomeDe = (...candidatos: unknown[]) => {
    for (const c of candidatos) {
      const v = String(c ?? "").trim();
      if (v && !/^[+\d\s()-]+$/.test(v)) return v;
    }
    return "";
  };

  const { data: regras } = await supabase
    .from("elma_direcionamento").select("palavras,setor").order("ordem");
  const setorDe = (texto: string) => {
    const t = (texto || "").toLowerCase();
    for (const r of regras ?? []) {
      if (r.palavras.split(",").some((p: string) => p.trim() && t.includes(p.trim().toLowerCase()))) {
        return r.setor;
      }
    }
    return null;
  };

  let sincronizados = 0;
  for (const chat of chats) {
    const chatId: string = chat.id;
    if (!chatId || chatId.endsWith("@g.us") || chatId === "status@broadcast") continue;
    const last = chat.lastMessage ?? {};
    const aguardando = last.fromMe === false;
    const { error } = await supabase.from("elma_chamados").upsert({
      chat_id: chatId,
      nome: nomeDe(nomes.get(chatId), nomes.get(chatId.split("@")[0])),
      telefone: chatId.split("@")[0],
      setor: setorDe(last.body ?? ""),
      status: aguardando ? "waiting" : "bot",
      responsavel: aguardando ? "—" : "ELMA",
      ultima_mensagem: (last.fromMe ? "ELMA: " : "") + (last.body ?? ""),
      ultima_em: last.timestamp ? new Date(last.timestamp * 1000).toISOString() : null,
      sincronizado_em: new Date().toISOString(),
    }, { onConflict: "chat_id" });
    if (error) continue;
    sincronizados++;

    const mres = await fetch(
      `${base}/api/default/chats/${encodeURIComponent(chatId)}/messages?limit=20&downloadMedia=false`,
      { headers },
    );
    if (!mres.ok) continue;
    const msgs = await mres.json();
    const rows = (Array.isArray(msgs) ? msgs : []).map((m: any) => ({
      id: String(m.id),
      chat_id: chatId,
      de: m.fromMe ? "elma" : "client",
      autor: m.fromMe ? "ELMA" : "",
      texto: m.body ?? (m.hasMedia ? "[mídia]" : ""),
      enviada_em: m.timestamp ? new Date(m.timestamp * 1000).toISOString() : null,
    }));
    if (rows.length) await supabase.from("elma_mensagens").upsert(rows, { onConflict: "id" });
  }

  return new Response(JSON.stringify({ ok: true, sincronizados }), {
    headers: { ...cors, "Content-Type": "application/json" },
  });
});
