// Painel ELMA — aviso instantâneo: WAHA chama esta função a cada
// mensagem (webhook ADICIONAL, os do n8n continuam intactos).
// Grava mensagem + chamado; o Realtime do banco avisa o painel na hora.
// Sem polling de 20s: sincronização vira só rede de segurança.
// Segurança: header x-painel-secret conferido com secret da função.
// Deploy: EVOLUÇÃO ANUAL (vawrdqreibhlfsfvxbpv), verify_jwt=false.
import { createClient } from "jsr:@supabase/supabase-js@2";


// Agradecimento/confirmação após a nossa resposta encerra a conversa
// ("Entendi Daniel. Obg" não é sem atendimento). Saudação sozinha não.
function ehEncerramento(texto: string): boolean {
  const t = String(texto ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (t.includes("?")) return false;
  const palavras = t.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  if (!palavras.length || palavras.length > 8) return false;
  const ok = new Set(["entendi","compreendi","obrigado","obrigada","obg","valeu","ta","esta","bem","ok","certo","certinho","perfeito","combinado","beleza","otimo","show","amem","nada","disponha","ate","mais","tchau","boa","bom","noite","dia","tarde","feliz","ano","novo","natal","igualmente","pra","para","voce","vc","tambem","daniel","rh","prime","elma","deus","abencoe","gratidao","agradeco","muito"]);
  if (!palavras.every((w) => ok.has(w))) return false;
  return palavras.some((w) => ["entendi","compreendi","obrigado","obrigada","obg","valeu","ok","certo","certinho","perfeito","combinado","beleza","otimo","show","amem","gratidao","agradeco","igualmente","bem"].includes(w));
}


function rotuloMidia(mimetype: string): string {
  const t = String(mimetype ?? "").split(";")[0].trim().toLowerCase();
  if (t.startsWith("audio/")) return "[áudio]";
  if (t === "image/webp") return "[figurinha]";
  if (t.startsWith("image/")) return "[foto]";
  if (t.startsWith("video/")) return "[vídeo]";
  if (t === "application/pdf") return "[documento PDF]";
  return t ? "[documento]" : "[mídia]";
}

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
  const msgId = String(p.id?._serialized ?? p.id?.id ?? p.id ?? "");
  // Enviada externa (Assistente RH, n8n, celular): o payload do WAHA
  // nem sempre traz `to` — o chat vem no `from` e no id serializado
  // (true_<chat>_<id>). Sem isso a enviada era ignorada e só entrava
  // se a sincronização buscasse o histórico depois (Marcelo, 01/01).
  const chatDoId = msgId.split("_")[1] ?? "";
  const candidatos = (fromMe ? [p.to, chatDoId] : [p.from, chatDoId])
    .map((x: unknown) => String(x ?? ""))
    .filter((x: string) => /@(c\.us|lid|g\.us)$/.test(x) || x === "status@broadcast");
  // `from` de enviada só entra como último recurso: em alguns motores
  // ele é o próprio número, não o chat.
  let chatId = candidatos.find((x: string) => x.endsWith("@c.us")) ?? candidatos[0] ??
    (fromMe && /@(c\.us|lid|g\.us)$/.test(String(p.from ?? "")) ? String(p.from) : "");
  // Ack não precisa resolver chat/LID: id pode vir na versão @lid da
  // mensagem gravada como @c.us (e vice-versa) — casa pelo sufixo.
  if (ev === "message.ack") {
    const ack = Number(p.ack ?? 0);
    if (ack > 0 && msgId) {
      const supabaseAck = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      );
      const sufixo = msgId.split("_").pop() ?? "";
      await supabaseAck.from("elma_mensagens").update({ ack })
        .eq("canal", canal)
        .or(`id.eq.${msgId},id.like.%_${sufixo}`)
        .lt("ack", ack);
    }
    return json({ ok: true, ack, ms: Date.now() - t0 });
  }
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
  const [dupRes, atualRes, existenteRes] = await Promise.all([
    canal === "elma"
      ? supabase.from("elma_mensagens").select("id").eq("canal", "rh").eq("id", msgId).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from("elma_chamados")
      .select("nome,setor,status,assumido_por,assumido_email,nao_lidas,ultima_em,resolvida_ate,reaberta_ate")
      .eq("canal", canal).eq("chat_id", chatId).maybeSingle(),
    supabase.from("elma_mensagens").select("id,de,autor,ack,midia_arquivo")
      .eq("canal", canal).eq("id", msgId).maybeSingle(),
  ]);
  if (dupRes.data) return json({ ok: true, espelhada: true, ms: Date.now() - t0 });
  const atual = atualRes.data;
  /* Enviada pelo painel já gravada como humana não regride para
     RH/ELMA quando a cópia do WAHA chega pelo webhook; ack e arquivo
     de mídia também nunca regridem. */
  const existente = existenteRes.data;
  const deFinal = existente?.de === "human" ? "human" : (fromMe ? canal : "client");
  const autorFinal = existente?.de === "human" ? existente.autor : (fromMe ? rotulo : "");
  const ackFinal = Math.max(Number(p.ack ?? (fromMe ? 1 : 0)), Number(existente?.ack ?? 0));
  const arquivoFinal = arquivo || existente?.midia_arquivo || "";
  // Mensagem antiga/repetida (retry do WAHA) não regride a fila, mas
  // também não é descartada: grava no histórico sem mexer no chamado.
  if (atual?.ultima_em && new Date(atual.ultima_em).getTime() > new Date(enviadaEm).getTime()) {
    if (!existenteRes.data) {
      await supabase.from("elma_mensagens").upsert({
        canal, id: msgId, chat_id: chatId,
        de: deFinal, autor: autorFinal,
        texto, ack: ackFinal,
        midia_tipo: p.hasMedia ? (p.media?.mimetype ?? "") : "",
        midia_arquivo: arquivoFinal, enviada_em: enviadaEm,
      }, { onConflict: "canal,id" });
    }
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
  // "Aguardando humano" só com transferência confirmada (sessão
  // rb_handoff_waiting); mensagem do cliente sem transferência é
  // 'unanswered' (sem resposta). RH: aguardando resposta continua.
  let transferido = false;
  if (canal === "elma" && !fromMe) {
    const { data: hs } = await supabase.rpc("elma_handoffs_aguardando");
    transferido = (hs ?? []).some((h: any) => String(h.chat_id) === chatId);
  }
  const encerramento = !fromMe && ehEncerramento(texto) &&
    (atual?.status === "human-other" || atual?.status === "bot");
  const aguardando = canal === "rh" ? (!fromMe && !encerramento) : transferido;
  // Chamado primeiro: elma_mensagens tem FK (canal, chat_id).
  const { error: e2 } = await supabase.from("elma_chamados").upsert({
    canal, chat_id: chatId,
    nome: atual?.nome ?? "",
    telefone: chatId.split("@")[0],
    setor,
    status: assumido ? "human" : ((atual?.reaberta_ate && new Date(atual.reaberta_ate).getTime() >= new Date(enviadaEm).getTime()) ? (canal === "rh" || transferido ? "waiting" : "unanswered") : ((atual?.resolvida_ate && new Date(atual.resolvida_ate).getTime() >= new Date(enviadaEm).getTime()) ? "closed" : (aguardando ? "waiting" : (canal === "rh" ? "human-other" : (!fromMe && !encerramento ? "unanswered" : "bot"))))),
    responsavel: assumido ? (atual?.assumido_por ?? "Humano") : (aguardando ? "—" : rotulo),
    nao_lidas: fromMe ? 0 : (atual?.nao_lidas ?? 0) + 1,
    ultima_mensagem: (fromMe ? `${rotulo}: ` : "") + (texto || (p.hasMedia ? rotuloMidia(p.media?.mimetype ?? "") : "")),
    ultima_em: enviadaEm,
    sincronizado_em: new Date().toISOString(),
  }, { onConflict: "canal,chat_id" });
  if (e2) return json({ error: e2.message }, 500);

  const { error: e1 } = await supabase.from("elma_mensagens").upsert({
    canal, id: msgId, chat_id: chatId,
    de: deFinal, autor: autorFinal,
    texto, ack: ackFinal, midia_tipo: p.hasMedia ? (p.media?.mimetype ?? "") : "",
    midia_arquivo: arquivoFinal, enviada_em: enviadaEm,
  }, { onConflict: "canal,id" });
  if (e1) return json({ error: e1.message }, 500);

  // Push de servidor (app fechado): só mensagem nova do cliente,
  // recente, com dedupe por aparelho. Falha de push não derruba o webhook.
  let push = null;
  const recente = Date.now() - new Date(enviadaEm).getTime() < 10 * 60 * 1000;
  if (!fromMe && !existenteRes.data && recente) {
    try {
      const nome = (atual?.nome && !/^[+\d\s()-]+$/.test(atual.nome))
        ? atual.nome : formatarFone(chatId.split("@")[0]);
      const horaFmt = new Date(enviadaEm).toLocaleTimeString("pt-BR",
        { hour: "2-digit", minute: "2-digit", timeZone: "America/Bahia" });
      // Título: Nova mensagem - nome resumido (ou número); hora só no corpo, junto da mensagem.
      const nomeCurto = /^[+\d\s()-]+$/.test(nome) ? nome
        : nome.trim().split(/\s+/)[0].toLowerCase().replace(/^./, (c) => c.toUpperCase());
      push = await enviarPush(supabase, {
        canal, msgId, setor, assumidoEmail: atual?.assumido_email ?? null,
        titulo: `Nova mensagem - ${nomeCurto}`,
        corpo: ((texto || (p.hasMedia ? rotuloMidia(p.media?.mimetype ?? "") : "")).slice(0, 120) + " · " + horaFmt),
        url: `./?conv=${encodeURIComponent(canal + "|" + chatId)}`,
        tag: "msg-" + canal + "|" + chatId,
        timestamp: new Date(enviadaEm).getTime(),
      });
    } catch (e) { push = { erro: String(e).slice(0, 200) }; }
  }
  return json({ ok: true, canal, push, ms: Date.now() - t0 });
});

// ---------- Web Push (VAPID + aes128gcm, RFC 8291/8292) ----------
// Sem biblioteca externa: WebCrypto do Deno faz ECDH/HKDF/AES-GCM/ES256.
// Chaves VAPID nos secrets da função; privada nunca sai do servidor.
function b64urlBytes(s: string): Uint8Array {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b + "=".repeat((4 - (b.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function bytesB64url(bytes: Uint8Array): string {
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function formatarFone(t: string): string {
  const d = String(t || "").replace(/\D/g, "");
  if (d.length === 13 && d.startsWith("55")) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
  if (d.length === 12 && d.startsWith("55")) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`;
  return t || "Sem nome";
}
async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, bits: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info }, key, bits));
}
async function vapidJwt(endpoint: string): Promise<string> {
  const pub = b64urlBytes(Deno.env.get("VAPID_PUBLIC_KEY") ?? "");
  const jwk = {
    kty: "EC", crv: "P-256",
    x: bytesB64url(pub.slice(1, 33)), y: bytesB64url(pub.slice(33, 65)),
    d: Deno.env.get("VAPID_PRIVATE_KEY") ?? "",
  };
  const chave = await crypto.subtle.importKey("jwk", jwk,
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const enc = (o: unknown) => bytesB64url(new TextEncoder().encode(JSON.stringify(o)));
  const cab = enc({ typ: "JWT", alg: "ES256" });
  const corpo = enc({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: Deno.env.get("VAPID_SUBJECT") ?? "mailto:danielcezar@primedistribuicaoba.com.br",
  });
  const assinatura = new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, chave,
    new TextEncoder().encode(`${cab}.${corpo}`)));
  return `${cab}.${corpo}.${bytesB64url(assinatura)}`;
}
async function cifrarPush(sub: { p256dh: string; auth: string }, payload: string) {
  const uaPublic = b64urlBytes(sub.p256dh);
  const auth = b64urlBytes(sub.auth);
  const uaChave = await crypto.subtle.importKey("raw", uaPublic,
    { name: "ECDH", namedCurve: "P-256" }, false, []);
  const efemero = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(
    await crypto.subtle.exportKey("raw", efemero.publicKey));
  const segredo = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: uaChave }, efemero.privateKey, 256));
  const info = new Uint8Array([
    ...new TextEncoder().encode("WebPush: info\0"), ...uaPublic, ...asPublic]);
  const ikm = await hkdf(segredo, auth, info, 256);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt,
    new TextEncoder().encode("Content-Encoding: aes128gcm\0"), 128);
  const nonce = await hkdf(ikm, salt,
    new TextEncoder().encode("Content-Encoding: nonce\0"), 96);
  const chaveAes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const claro = new Uint8Array([...new TextEncoder().encode(payload), 2]);
  const cifrado = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce }, chaveAes, claro));
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return new Uint8Array([...salt, ...rs, asPublic.length, ...asPublic, ...cifrado]);
}
async function enviarUmPush(sub: any, payload: string): Promise<number> {
  const corpo = await cifrarPush(sub, payload);
  const jwt = await vapidJwt(sub.endpoint);
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "86400",
      "Urgency": "high",
      "Authorization": `vapid t=${jwt}, k=${Deno.env.get("VAPID_PUBLIC_KEY") ?? ""}`,
    },
    body: corpo,
    signal: AbortSignal.timeout(10000),
  });
  return r.status;
}
// Destinatários: quem assumiu recebe sozinho; senão administrador +
// setor da conversa (RH no canal RH; triagem/sem setor avisa todos).
async function enviarPush(supabase: any, aviso: any) {
  const [subsRes, usuariosRes] = await Promise.all([
    supabase.from("elma_push_subscriptions").select("endpoint,email,p256dh,auth"),
    supabase.from("elma_usuarios").select("email,setores,papel,ativo"),
  ]);
  const usuarios = new Map((usuariosRes.data ?? []).map((u: any) =>
    [String(u.email).toLowerCase(), u]));
  const alvos = (subsRes.data ?? []).filter((sub: any) => {
    const email = String(sub.email).toLowerCase();
    const u = usuarios.get(email);
    if (!u || !u.ativo) return false;
    if (aviso.assumidoEmail) return email === String(aviso.assumidoEmail).toLowerCase();
    if (u.papel === "Administrador") return true;
    if (aviso.canal === "rh") return (u.setores ?? []).includes("RH");
    if (!aviso.setor || aviso.setor === "Triagem") return true;
    return (u.setores ?? []).includes(aviso.setor);
  });
  if (!alvos.length) return { alvos: 0, enviados: 0 };
  const payload = JSON.stringify({
    titulo: aviso.titulo, corpo: aviso.corpo, url: aviso.url,
    tag: aviso.tag, timestamp: aviso.timestamp,
  });
  let enviados = 0, duplicados = 0;
  await Promise.all(alvos.map(async (sub: any) => {
    // Dedupe: reivindica aparelho+mensagem antes de enviar; retry do
    // WAHA ou webhook repetido não notifica de novo.
    const { error } = await supabase.from("elma_push_enviados").insert({
      endpoint: sub.endpoint, canal: aviso.canal, msg_id: aviso.msgId,
    });
    if (error) { duplicados++; return; }
    try {
      const status = await enviarUmPush(sub, payload);
      if (status >= 200 && status < 300) enviados++;
      else if (status === 404 || status === 410) {
        await supabase.from("elma_push_subscriptions")
          .delete().eq("endpoint", sub.endpoint);
      }
    } catch { /* aparelho fora do ar: push service guarda pelo TTL */ }
  }));
  // Limpeza ocasional do dedupe (30 dias).
  if (Math.random() < 0.05) {
    await supabase.from("elma_push_enviados").delete()
      .lt("enviado_em", new Date(Date.now() - 30 * 864e5).toISOString());
  }
  return { alvos: alvos.length, enviados, duplicados };
}
