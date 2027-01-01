// Painel ELMA — aviso instantâneo: WAHA chama esta função a cada
// mensagem (webhook ADICIONAL, os do n8n continuam intactos).
// Grava mensagem + chamado; o Realtime do banco avisa o painel na hora.
// Sem polling de 20s: sincronização vira só rede de segurança.
// Segurança: header x-painel-secret conferido com secret da função.
// Deploy: EVOLUÇÃO ANUAL (vawrdqreibhlfsfvxbpv), verify_jwt=false.
import { createClient } from "jsr:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  const t0 = Date.now();
  const json = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });
  if (req.method !== "POST") return json({ ok: true });
  const segredo = Deno.env.get("PAINEL_WEBHOOK_SECRET") ?? "";
  if (!segredo || req.headers.get("x-painel-secret") !== segredo) {
    return json({ error: "não autorizado" }, 401);
  }
  const canal = new URL(req.url).searchParams.get("canal") === "rh" ? "rh" : "elma";
  const rotulo = canal === "rh" ? "RH" : "ELMA";
  const body = await req.json().catch(() => ({}));
  const ev = String(body?.event ?? "");
  if (!ev.startsWith("message")) return json({ ok: true, ignorado: ev });
  const p = body?.payload ?? {};
  const fromMe = p.fromMe === true;
  let chatId = String(fromMe ? (p.to ?? "") : (p.from ?? ""));
  // WhatsApp pode mandar @lid (identificador mascarado) em vez do
  // telefone: sem resolver, nasce conversa fantasma duplicada e a
  // mensagem some dela na sincronização. Resolve p/ @c.us real:
  // 1) campos alternativos do payload; 2) API de LIDs do WAHA.
  if (chatId.endsWith("@lid")) {
    const alt = [p._data?.key?.remoteJidAlt, p._data?.key?.senderPn,
      p._data?.Info?.SenderAlt, p._data?.Info?.RecipientAlt,
      p.participantAlt, p.senderPn]
      .map((x: unknown) => String(x ?? ""))
      .find((x: string) => x.endsWith("@c.us") || x.endsWith("@s.whatsapp.net"));
    if (alt) {
      chatId = alt.split("@")[0].replace(/\D/g, "") + "@c.us";
    } else {
      const base = (Deno.env.get(canal === "rh" ? "WAHA_RH_BASE_URL" : "WAHA_BASE_URL") ?? "").replace(/\/$/, "");
      const key = Deno.env.get(canal === "rh" ? "WAHA_RH_API_KEY" : "WAHA_API_KEY") ?? "";
      try {
        const r = await fetch(`${base}/api/default/lids/${encodeURIComponent(chatId)}`,
          { headers: { "X-Api-Key": key }, signal: AbortSignal.timeout(5000) });
        if (r.ok) {
          const d = await r.json().catch(() => ({}));
          const pn = String(d?.pn ?? "").split("@")[0].replace(/\D/g, "");
          if (pn) chatId = pn + "@c.us";
        }
      } catch { /* sem mapa: tratado abaixo */ }
    }
    // Sem mapa não cria fantasma: a sincronização de segurança traz a
    // conversa pelo número real.
    if (chatId.endsWith("@lid")) return json({ ok: true, ignorado: "lid sem mapa", ms: Date.now() - t0 });
  }
  if (!chatId || chatId.endsWith("@g.us") || chatId === "status@broadcast" ||
      !/@(c\.us|lid)$/.test(chatId)) {
    return json({ ok: true, ignorado: "chat" });
  }
  const msgId = String(p.id?._serialized ?? p.id?.id ?? p.id ?? "");
  if (!msgId) return json({ ok: true, ignorado: "sem id" });
  const ts = Number(p.timestamp ?? 0);
  const enviadaEm = ts ? new Date(ts * 1000).toISOString() : new Date().toISOString();
  const texto = String(p.body ?? "");
  let arquivo = "";
  if (p.hasMedia && p.media?.url) {
    try { arquivo = new URL(p.media.url).pathname; } catch { arquivo = ""; }
    if (!/^\/api\/files\/default\/[\w.-]+$/.test(arquivo)) arquivo = "";
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // Espelhamento RH->ELMA: mesmo ID já gravado no canal RH não entra
  // de novo como triagem ELMA. Consultas em paralelo (latência).
  const [dupRes, atualRes] = await Promise.all([
    canal === "elma"
      ? supabase.from("elma_mensagens").select("id").eq("canal", "rh").eq("id", msgId).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from("elma_chamados")
      .select("nome,setor,status,assumido_por,assumido_email,nao_lidas,ultima_em")
      .eq("canal", canal).eq("chat_id", chatId).maybeSingle(),
  ]);
  if (dupRes.data) return json({ ok: true, espelhada: true, ms: Date.now() - t0 });
  const atual = atualRes.data;
  // Mensagem antiga/repetida (retry do WAHA) não regride a fila.
  if (atual?.ultima_em && new Date(atual.ultima_em).getTime() > new Date(enviadaEm).getTime()) {
    return json({ ok: true, antiga: true, ms: Date.now() - t0 });
  }

  let setor = atual?.setor ?? (canal === "rh" ? "RH" : null);
  if (canal === "elma" && !setor && texto) {
    const { data: regras } = await supabase.from("elma_direcionamento")
      .select("palavras,setor").order("ordem");
    const t = texto.toLowerCase();
    for (const r of regras ?? []) {
      if (r.palavras.split(",").some((x: string) => x.trim() && t.includes(x.trim().toLowerCase()))) {
        setor = r.setor; break;
      }
    }
  }

  const assumido = !!atual?.assumido_email;
  // Chamado primeiro: elma_mensagens tem FK (canal, chat_id).
  const { error: e2 } = await supabase.from("elma_chamados").upsert({
    canal, chat_id: chatId,
    nome: atual?.nome ?? "",
    telefone: chatId.split("@")[0],
    setor,
    status: assumido ? "human" : (!fromMe ? "waiting" : (canal === "rh" ? "human-other" : "bot")),
    responsavel: assumido ? (atual?.assumido_por ?? "Humano") : (!fromMe ? "—" : rotulo),
    nao_lidas: fromMe ? 0 : (atual?.nao_lidas ?? 0) + 1,
    ultima_mensagem: (fromMe ? `${rotulo}: ` : "") + (texto || (p.hasMedia ? "[mídia]" : "")),
    ultima_em: enviadaEm,
    sincronizado_em: new Date().toISOString(),
  }, { onConflict: "canal,chat_id" });
  if (e2) return json({ error: e2.message }, 500);

  const { error: e1 } = await supabase.from("elma_mensagens").upsert({
    canal, id: msgId, chat_id: chatId,
    de: fromMe ? canal : "client", autor: fromMe ? rotulo : "",
    texto, midia_tipo: p.hasMedia ? (p.media?.mimetype ?? "") : "",
    midia_arquivo: arquivo, enviada_em: enviadaEm,
  }, { onConflict: "canal,id" });
  if (e1) return json({ error: e1.message }, 500);

  return json({ ok: true, canal, ms: Date.now() - t0 });
});
