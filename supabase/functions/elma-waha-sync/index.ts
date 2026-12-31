// Painel ELMA — sincroniza chamados dos dois WAHA (SOMENTE LEITURA).
// Canal "elma": número da ELMA (waha_1). Canal "rh": número do RH
// (waha_2, colaboradores). Nenhuma mensagem é enviada por aqui.
// Chaves ficam nos secrets da função, nunca no cliente.
// Deploy: projeto EVOLUÇÃO ANUAL (vawrdqreibhlfsfvxbpv), não o RH PRIME.
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

type Canal = { nome: "elma" | "rh"; base: string; key: string; rotulo: string };

function canais(): Canal[] {
  const lista: Canal[] = [];
  const elmaBase = (Deno.env.get("WAHA_BASE_URL") ?? "").replace(/\/$/, "");
  if (elmaBase) lista.push({ nome: "elma", base: elmaBase, key: Deno.env.get("WAHA_API_KEY") ?? "", rotulo: "ELMA" });
  const rhBase = (Deno.env.get("WAHA_RH_BASE_URL") ?? "").replace(/\/$/, "");
  if (rhBase) lista.push({ nome: "rh", base: rhBase, key: Deno.env.get("WAHA_RH_API_KEY") ?? "", rotulo: "RH" });
  return lista;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  const auth = req.headers.get("Authorization") ?? "";
  const { data: userData, error: userErr } = await supabase.auth.getUser(
    auth.replace("Bearer ", ""),
  );
  if (userErr || !userData.user) {
    return new Response(JSON.stringify({ error: "não autenticado" }), {
      status: 401, headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  const body = await req.json().catch(() => ({}));

  // Mídia sob demanda: busca o arquivo no WAHA do canal e devolve os bytes.
  // Só leitura, só usuário autenticado, caminho validado.
  if (body?.action === "media") {
    const canal = canais().find((c) => c.nome === body.canal);
    const arquivo = String(body.arquivo ?? "");
    if (!canal || !/^\/api\/files\/default\/[\w.-]+$/.test(arquivo)) {
      return new Response(JSON.stringify({ error: "mídia inválida" }), {
        status: 400, headers: { ...cors, "Content-Type": "application/json" },
      });
    }
    // Tenta o canal pedido e, se o arquivo não estiver nele (histórico
    // espelhado entre os WAHA), o outro canal.
    const ordem = [canal, ...canais().filter((c) => c.nome !== canal.nome)];
    let ultimoStatus = 0;
    for (const c of ordem) {
      try {
        const r = await fetch(`${c.base}${arquivo}`, {
          headers: { "X-Api-Key": c.key },
          signal: AbortSignal.timeout(30000),
        });
        ultimoStatus = r.status;
        if (!r.ok) continue;
        const bytes = await r.arrayBuffer();
        return new Response(bytes, {
          headers: {
            ...cors,
            "Content-Type": r.headers.get("Content-Type") ?? "application/octet-stream",
            "Content-Length": String(bytes.byteLength),
            "Cache-Control": "private, max-age=3600",
          },
        });
      } catch { ultimoStatus = 0; }
    }
    return new Response(JSON.stringify({ error: `WAHA ${ultimoStatus}` }), {
      status: 502, headers: { ...cors, "Content-Type": "application/json" },
    });
  }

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

  const resultado: Record<string, number | string> = {};
  await Promise.all(canais().map(async (canal) => {
    try {
      resultado[canal.nome] = await sincronizarCanal(supabase, canal, setorDe);
    } catch (e) {
      resultado[canal.nome] = `erro: ${e instanceof Error ? e.message : e}`;
    }
  }));
  // Espelhamento: histórico do RH copiado no WAHA da ELMA (mesmos IDs de
  // mensagem). Cópia ELMA sem mensagem própria depois da última idêntica
  // sai das tabelas do painel (nada é apagado no WAHA); RH é a origem.
  try {
    resultado.espelhadas_ocultadas = await ocultarEspelhadas(supabase);
  } catch (e) {
    resultado.espelhadas_ocultadas = `erro: ${e instanceof Error ? e.message : e}`;
  }
  const sincronizados = ["elma", "rh"].reduce(
    (s, k) => s + (typeof resultado[k] === "number" ? resultado[k] as number : 0), 0);
  return new Response(JSON.stringify({ ok: true, sincronizados, canais: resultado }), {
    headers: { ...cors, "Content-Type": "application/json" },
  });
});

async function sincronizarCanal(
  supabase: ReturnType<typeof createClient>,
  canal: Canal,
  setorDe: (texto: string) => string | null,
): Promise<number> {
  const headers = { "X-Api-Key": canal.key };
  const res = await fetch(`${canal.base}/api/default/chats/overview?limit=50`, { headers });
  if (!res.ok) throw new Error(`WAHA ${res.status}`);
  const chats = await res.json();

  // Nome só quando há certeza: contato salvo na agenda (name).
  // Pushname NÃO é usado (decisão do Daniel, 31/12).
  const nomes = new Map<string, string>();
  try {
    const cres = await fetch(`${canal.base}/api/contacts/all?session=default&limit=1000`, { headers });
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
  const nomeDe = (chatId: string) => nomes.get(chatId) || nomes.get(chatId.split("@")[0]) || "";

  let sincronizados = 0;
  const fila = [...chats];
  async function trabalhador() {
   while (fila.length) {
    const chat = fila.shift();
    const chatId: string = chat.id;
    if (!chatId || chatId.endsWith("@g.us") || chatId === "status@broadcast") continue;
    const last = chat.lastMessage ?? {};
    const aguardando = last.fromMe === false;
    const { error } = await supabase.from("elma_chamados").upsert({
      canal: canal.nome,
      chat_id: chatId,
      nome: nomeDe(chatId),
      telefone: chatId.split("@")[0],
      setor: canal.nome === "rh" ? "RH" : setorDe(last.body ?? ""),
      status: aguardando ? "waiting" : (canal.nome === "rh" ? "human-other" : "bot"),
      responsavel: aguardando ? "—" : canal.rotulo,
      ultima_mensagem: (last.fromMe ? `${canal.rotulo}: ` : "") +
        (last.body ?? (last.hasMedia ? "[mídia]" : "")),
      ultima_em: last.timestamp ? new Date(last.timestamp * 1000).toISOString() : null,
      sincronizado_em: new Date().toISOString(),
    }, { onConflict: "canal,chat_id" });
    if (error) continue;
    sincronizados++;

    const mres = await fetch(
      `${canal.base}/api/default/chats/${encodeURIComponent(chatId)}/messages?limit=20&downloadMedia=true`,
      { headers },
    );
    if (!mres.ok) continue;
    const msgs = await mres.json();
    const rows = (Array.isArray(msgs) ? msgs : []).map((m: any) => {
      let arquivo = "";
      if (m.hasMedia && m.media?.url) {
        try { arquivo = new URL(m.media.url).pathname; } catch { arquivo = ""; }
        if (!/^\/api\/files\/default\/[\w.-]+$/.test(arquivo)) arquivo = "";
      }
      return {
        canal: canal.nome,
        id: String(m.id),
        chat_id: chatId,
        de: m.fromMe ? canal.nome : "client",
        autor: m.fromMe ? canal.rotulo : "",
        texto: m.body ?? "",
        midia_tipo: m.hasMedia ? (m.media?.mimetype ?? "") : "",
        midia_arquivo: arquivo,
        enviada_em: m.timestamp ? new Date(m.timestamp * 1000).toISOString() : null,
      };
    });
    if (rows.length) await supabase.from("elma_mensagens").upsert(rows, { onConflict: "canal,id" });
   }
  }
  await Promise.all(Array.from({ length: 8 }, trabalhador));
  return sincronizados;
}

async function ocultarEspelhadas(
  supabase: ReturnType<typeof createClient>,
): Promise<number> {
  const { data: msgs } = await supabase
    .from("elma_mensagens").select("canal,id,chat_id,enviada_em").limit(5000);
  const rhIds = new Map<string, Set<string>>();
  const elmaPorChat = new Map<string, { id: string; enviada_em: string }[]>();
  for (const m of msgs ?? []) {
    if (m.canal === "rh") {
      if (!rhIds.has(m.chat_id)) rhIds.set(m.chat_id, new Set());
      rhIds.get(m.chat_id)!.add(String(m.id));
    } else {
      if (!elmaPorChat.has(m.chat_id)) elmaPorChat.set(m.chat_id, []);
      elmaPorChat.get(m.chat_id)!.push({ id: String(m.id), enviada_em: m.enviada_em ?? "" });
    }
  }
  let ocultadas = 0;
  for (const [chatId, lista] of elmaPorChat) {
    const idsRh = rhIds.get(chatId);
    if (!idsRh) continue;
    const iguais = lista.filter((m) => idsRh.has(m.id));
    if (iguais.length < 3) continue;
    const ultIgual = iguais.reduce((mx, m) => m.enviada_em > mx ? m.enviada_em : mx, "");
    const propriasDepois = lista.some((m) => m.enviada_em > ultIgual && !idsRh.has(m.id));
    if (propriasDepois) continue;
    await supabase.from("elma_mensagens").delete().eq("canal", "elma").eq("chat_id", chatId);
    await supabase.from("elma_chamados").delete().eq("canal", "elma").eq("chat_id", chatId);
    ocultadas++;
  }
  return ocultadas;
}
