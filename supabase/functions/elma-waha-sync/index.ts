// Painel ELMA — sincroniza chamados dos dois WAHA e, na etapa 3,
// assume/responde/encerra pelo painel.
// Canal "elma": número da ELMA (waha_1), resposta assinada e ELMA
// pausada no chamado. Canal "rh": número do RH (waha_2).
// Envio com trava: modo 'teste' só envia para envio_teste_numeros.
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
  // Etapa 5: conta do Evolution sem aprovação no painel não sincroniza
  // nem baixa mídia.
  const { data: perfilPainel } = await supabase.from("elma_usuarios")
    .select("email").ilike("email", (userData.user.email ?? "").toLowerCase())
    .eq("ativo", true).maybeSingle();
  if (!perfilPainel) {
    return new Response(JSON.stringify({ error: "usuário sem acesso ao painel" }), {
      status: 403, headers: { ...cors, "Content-Type": "application/json" },
    });
  }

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
    const baixar = async (c: Canal, caminho: string) => {
      try {
        const r = await fetch(`${c.base}${caminho}`, {
          headers: { "X-Api-Key": c.key },
          signal: AbortSignal.timeout(30000),
        });
        ultimoStatus = r.status;
        if (!r.ok) return null;
        const bytes = await r.arrayBuffer();
        return new Response(bytes, {
          headers: {
            ...cors,
            "Content-Type": r.headers.get("Content-Type") ?? "application/octet-stream",
            "Content-Length": String(bytes.byteLength),
            "Cache-Control": "private, max-age=3600",
          },
        });
      } catch { ultimoStatus = 0; return null; }
    };
    for (const c of ordem) {
      const resp = await baixar(c, arquivo);
      if (resp) return resp;
    }
    // WAHA apaga o arquivo poucos minutos depois (WHATSAPP_FILES_LIFETIME,
    // padrão 180s): rebaixa a mensagem com downloadMedia=true, o que
    // regenera o arquivo, e tenta de novo. Era o "[mídia não carregou]"
    // em conversa antiga (Reinaldo, 31/12).
    const { data: msgRows } = await supabase.from("elma_mensagens")
      .select("canal,id,chat_id").eq("midia_arquivo", arquivo).limit(4);
    for (const row of msgRows ?? []) {
      const c = canais().find((x) => x.nome === row.canal) ?? canal;
      const headers = { "X-Api-Key": c.key };
      const chatEnc = encodeURIComponent(row.chat_id);
      // Mensagem individual primeiro; se o WAHA recusar (id @lid),
      // lista recente da conversa, que também regenera os arquivos.
      for (const url of [
        `${c.base}/api/default/chats/${chatEnc}/messages/${encodeURIComponent(row.id)}?downloadMedia=true`,
        `${c.base}/api/default/chats/${chatEnc}/messages?limit=30&downloadMedia=true`,
      ]) {
        try {
          const r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
          const data = await r.json().catch(() => null);
          const lista = Array.isArray(data) ? data : (data ? [data] : []);
          for (const m of lista) {
            if (String(m?.id) !== String(row.id) || !m?.media?.url) continue;
            let novo = "";
            try { novo = new URL(m.media.url).pathname; } catch { novo = ""; }
            if (/^\/api\/files\/default\/[\w.-]+$/.test(novo)) {
              const resp = await baixar(c, novo);
              if (resp) return resp;
            }
          }
        } catch { /* timeout pode ter regenerado mesmo assim */ }
        const resp = await baixar(c, arquivo);
        if (resp) return resp;
      }
    }
    return new Response(JSON.stringify({ error: `WAHA ${ultimoStatus}` }), {
      status: 502, headers: { ...cors, "Content-Type": "application/json" },
    });
  }


  // Etapa 3: assumir / responder / encerrar pelo painel.
  if (["take", "send", "send_media", "release", "resolve", "unresolve"].includes(body?.action)) {
    return await acaoPainel(supabase, userData.user, body);
  }
  // Ação desconhecida nunca cai na sincronização: era o áudio "enviado"
  // que respondia 200 sem sair (send_media fora da lista, 01/01).
  if (body?.action) {
    return new Response(JSON.stringify({ error: `ação desconhecida: ${body.action}` }), {
      status: 400, headers: { ...cors, "Content-Type": "application/json" },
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

  // Fantasmas @lid sem nenhuma mensagem (criados antes da resolução
  // de LID no webhook) saem do painel; nada é apagado no WAHA.
  try {
    await supabase.rpc("elma_limpar_fantasmas_lid");
  } catch { /* função pode não existir ainda */ }
  const rapido = body?.modo === "rapido";
  const t0 = Date.now();
  const resultado: Record<string, number | string> = {};
  await Promise.all(canais().map(async (canal) => {
    try {
      resultado[canal.nome] = await sincronizarCanal(supabase, canal, setorDe, rapido);
    } catch (e) {
      resultado[canal.nome] = `erro: ${e instanceof Error ? e.message : e}`;
    }
  }));
  resultado.ms = Date.now() - t0;
  // Espelhamento: histórico do RH copiado no WAHA da ELMA (mesmos IDs de
  // mensagem). Cópia ELMA sem mensagem própria depois da última idêntica
  // sai das tabelas do painel (nada é apagado no WAHA); RH é a origem.
  try {
    resultado.espelhadas_ocultadas = rapido ? 0 : await ocultarEspelhadas(supabase);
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
  rapido = false,
): Promise<number> {
  const headers = { "X-Api-Key": canal.key };
  const res = await fetch(`${canal.base}/api/default/chats/overview?limit=50`, { headers });
  if (!res.ok) throw new Error(`WAHA ${res.status}`);
  const chats = await res.json();

  // Nome só quando há certeza: contato salvo na agenda (name).
  // Pushname NÃO é usado (decisão do Daniel, 31/12).
  // Busca a agenda também no ciclo rápido: conversa nova criada pelo
  // webhook/ciclo rápido ficava sem nome até reabrir o app (01/01).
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

  // Quem assumiu pelo painel não é sobrescrito pela sincronização;
  // pausa vencida (sem atividade) devolve a conversa automaticamente.
  const { data: existentes } = await supabase.from("elma_chamados")
    .select("chat_id,assumido_por,assumido_email,ultima_atividade_humano,telefone,nome,ultima_em,status,ultima_mensagem,setor,resolvida_ate,reaberta_ate,historico_sincronizado_em")
    .eq("canal", canal.nome);
  const assumidos = new Map((existentes ?? []).map((c: any) => [c.chat_id, c]));
  const { data: cfgRetorno } = await supabase.from("elma_config")
    .select("valor").eq("chave", "retorno_automatico_minutos").maybeSingle();
  const retornoMin = Number(cfgRetorno?.valor ?? 15) || 15;
  // "Aguardando humano" só com transferência confirmada na ELMA
  // (sessão rb_handoff_waiting). Última mensagem do cliente sem
  // transferência é 'unanswered' (sem resposta), não fila humana.
  const handoffs = new Map<string, string>();
  if (canal.nome === "elma") {
    const { data: hs } = await supabase.rpc("elma_handoffs_aguardando");
    for (const h of hs ?? []) handoffs.set(String(h.chat_id), String(h.team ?? ""));
  }
  const setorDoTeam = (team: string) =>
    ({ COMERCIAL: "Comercial", LOGISTICA: "Logística", FINANCEIRO: "Financeiro", RH: "RH" } as Record<string,string>)[team] ?? null;

  let sincronizados = 0;
  const linhasAlteradas: Record<string, unknown>[] = [];
  const fila = [...chats];
  async function trabalhador() {
   while (fila.length) {
    const chat = fila.shift();
    const chatId: string = chat.id;
    // @lid é identificador mascarado, não telefone: a conversa real
    // vem pelo @c.us; aceitar o LID criava conversa fantasma duplicada.
    if (!chatId || chatId.endsWith("@g.us") || chatId.endsWith("@lid") ||
        chatId === "status@broadcast") continue;
    const last = chat.lastMessage ?? {};
    const atualPrev = assumidos.get(chatId);
    const semResposta = last.fromMe === false &&
      !(ehEncerramento(last.body ?? "") &&
        (atualPrev?.status === "human-other" || atualPrev?.status === "bot"));
    const transferido = canal.nome === "elma" && handoffs.has(chatId);
    const aguardando = canal.nome === "rh" ? semResposta : transferido;
    const atual = assumidos.get(chatId);
    let assumido = atual?.assumido_email ? atual : null;
    if (assumido?.ultima_atividade_humano &&
        Date.now() - new Date(assumido.ultima_atividade_humano).getTime() > retornoMin * 60000) {
      await supabase.from("elma_chamados").update({
        assumido_por: null, assumido_email: null, assumido_em: null,
      }).eq("canal", canal.nome).eq("chat_id", chatId);
      if (canal.nome === "elma" && assumido.telefone) {
        await supabase.from("elma_painel_pausas").delete().eq("telefone", assumido.telefone);
      }
      await supabase.from("elma_eventos").insert({
        canal: canal.nome, chat_id: chatId, tipo: "expirou",
        ator_nome: assumido.assumido_por ?? "", ator_email: assumido.assumido_email ?? "",
        detalhe: `sem atividade por ${retornoMin} min`,
      });
      assumido = null;
    }
    const linha = {
      canal: canal.nome,
      chat_id: chatId,
      nome: nomeDe(chatId) || atual?.nome || "",
      telefone: chatId.split("@")[0],
      setor: canal.nome === "rh" ? "RH" : (setorDoTeam(handoffs.get(chatId) ?? "") ?? atual?.setor ?? setorDe(last.body ?? "")),
      status: assumido ? "human" : ((atual?.reaberta_ate && last.timestamp && new Date(atual.reaberta_ate).getTime() >= last.timestamp * 1000) ? (canal.nome === "rh" || transferido ? "waiting" : "unanswered") : ((atual?.resolvida_ate && last.timestamp && new Date(atual.resolvida_ate).getTime() >= last.timestamp * 1000) ? "closed" : (aguardando ? "waiting" : (canal.nome === "rh" ? "human-other" : (semResposta ? "unanswered" : "bot"))))),
      responsavel: assumido ? (assumido.assumido_por ?? "Humano") : (aguardando ? "—" : canal.rotulo),
      ultima_mensagem: (last.fromMe ? `${canal.rotulo}: ` : "") +
        (last.body ?? (last.hasMedia ? rotuloMidia(last.media?.mimetype ?? "") : "")),
      ultima_em: last.timestamp ? new Date(last.timestamp * 1000).toISOString() : null,
      sincronizado_em: new Date().toISOString(),
    };
    // Só grava quem mudou (antes: 85 upserts por ciclo, um a um).
    const mudou = !atual || atual.ultima_em !== linha.ultima_em ||
      atual.status !== linha.status || atual.setor !== linha.setor || atual.ultima_mensagem !== linha.ultima_mensagem ||
      (linha.nome && atual.nome !== linha.nome);
    if (mudou && !atual) {
      // Conversa nova: grava o chamado já, senão as mensagens abaixo
      // falham na FK e a conversa abre vazia.
      await supabase.from("elma_chamados").upsert(linha, { onConflict: "canal,chat_id" });
    } else if (mudou) linhasAlteradas.push(linha);
    sincronizados++;
    // Incremental: sem mensagem nova desde a última sincronização,
    // não busca o histórico de novo (era o custo maior do ciclo).
    // Exceções que reconciliam buracos (Marcelo, 01/01: a pergunta do
    // Assistente RH existia no WAHA e não no painel): conversa ainda
    // sem histórico buscado (criada pelo webhook já com a última
    // mensagem igual à do WAHA) e conversa ativa nos últimos 15 min
    // (webhook pode ter perdido uma enviada externa e a resposta do
    // cliente igualado a última mensagem no banco).
    const tsNovo = last.timestamp ? last.timestamp * 1000 : 0;
    const tsBanco = atual?.ultima_em ? new Date(atual.ultima_em).getTime() : 0;
    const recente = tsNovo && Date.now() - tsNovo < 15 * 60000;
    if (atual && tsNovo && tsNovo <= tsBanco &&
        atual.historico_sincronizado_em && !recente) continue;
    const reconciliando = !!(atual && tsNovo && tsNovo <= tsBanco);

    const mres = await fetch(
      `${canal.base}/api/default/chats/${encodeURIComponent(chatId)}/messages?limit=20&downloadMedia=${reconciliando ? "false" : "true"}`,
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
        ack: Number(m.ack ?? 0),
        midia_tipo: m.hasMedia ? (m.media?.mimetype ?? "") : "",
        midia_arquivo: arquivo,
        enviada_em: m.timestamp ? new Date(m.timestamp * 1000).toISOString() : null,
      };
    });
    if (rows.length) {
      // Reconciliação não apaga o que o painel já sabe: mensagem de
      // humano continua do humano (o WAHA só diz fromMe), ack nunca
      // regride e arquivo de mídia já conhecido não some.
      const { data: jaTem } = await supabase.from("elma_mensagens")
        .select("id,de,autor,ack,midia_arquivo")
        .eq("canal", canal.nome).in("id", rows.map((r: any) => r.id));
      const porId = new Map((jaTem ?? []).map((r: any) => [String(r.id), r]));
      for (const r of rows) {
        const antes = porId.get(r.id);
        if (!antes) continue;
        if (antes.de === "human") { r.de = "human"; r.autor = antes.autor; }
        r.ack = Math.max(r.ack, Number(antes.ack ?? 0));
        if (!r.midia_arquivo) r.midia_arquivo = antes.midia_arquivo ?? "";
      }
      await supabase.from("elma_mensagens").upsert(rows, { onConflict: "canal,id" });
      // Mensagem enviada pelo painel pode ter entrado com id temporário;
      // quando a cópia real do WAHA chega, a temporária sai (sem duplicar).
      const textosReais = rows.filter((r: any) => r.de !== "client").map((r: any) => r.texto);
      if (textosReais.length) {
        const { data: temps } = await supabase.from("elma_mensagens")
          .select("id,texto").eq("canal", canal.nome).eq("chat_id", chatId)
          .like("id", "painel-%");
        for (const t of temps ?? []) {
          if (textosReais.includes(t.texto)) {
            await supabase.from("elma_mensagens").delete()
              .eq("canal", canal.nome).eq("id", t.id);
          }
        }
      }
    }
    // Histórico buscado com sucesso: marca para o incremental voltar
    // a pular esta conversa fora da janela de reconciliação.
    await supabase.from("elma_chamados")
      .update({ historico_sincronizado_em: new Date().toISOString() })
      .eq("canal", canal.nome).eq("chat_id", chatId);
   }
  }
  await Promise.all(Array.from({ length: 8 }, trabalhador));
  if (linhasAlteradas.length) {
    await supabase.from("elma_chamados").upsert(linhasAlteradas, { onConflict: "canal,chat_id" });
  }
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


async function acaoPainel(
  supabase: ReturnType<typeof createClient>,
  user: { email?: string },
  body: any,
): Promise<Response> {
  const json = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), {
      status, headers: { ...cors, "Content-Type": "application/json" },
    });
  const canalNome = body.canal === "rh" ? "rh" : "elma";
  const canal = canais().find((c) => c.nome === canalNome);
  const chatId = String(body.chat_id ?? "");
  if (!canal || !/^[\w.-]+@(c\.us|lid)$/.test(chatId)) {
    return json({ error: "conversa inválida" }, 400);
  }
  const email = (user.email ?? "").toLowerCase();
  const { data: perfil } = await supabase.from("elma_usuarios")
    .select("*").ilike("email", email).eq("ativo", true).maybeSingle();
  if (!perfil) return json({ error: "usuário sem acesso ao painel" }, 403);
  const nome = `${perfil.primeiro_nome} ${perfil.sobrenome}`.trim();
  const { data: chamado } = await supabase.from("elma_chamados")
    .select("*").eq("canal", canalNome).eq("chat_id", chatId).maybeSingle();
  if (!chamado) return json({ error: "chamado não encontrado" }, 404);
  // Etapa 5: atendente só age no canal/setor dele; admin vê tudo.
  const podeAgir = perfil.papel === "Administrador" ||
    (canalNome === "rh" && (perfil.setores ?? []).includes("RH")) ||
    (canalNome === "elma" && (!chamado.setor || (perfil.setores ?? []).includes(chamado.setor)));
  if (!podeAgir) return json({ error: "esta conversa é de outro setor" }, 403);
  const telefone = String(chamado.telefone ?? chatId.split("@")[0]).replace(/\D/g, "");
  const agora = new Date().toISOString();
  const { data: cfgRows } = await supabase.from("elma_config").select("chave,valor");
  const cfg = new Map((cfgRows ?? []).map((c: any) => [c.chave, c.valor]));
  const retornoMin = Number(cfg.get("retorno_automatico_minutos") ?? 15) || 15;
  const expira = new Date(Date.now() + retornoMin * 60000).toISOString();
  const evento = (tipo: string, detalhe = "") =>
    supabase.from("elma_eventos").insert({
      canal: canalNome, chat_id: chatId, tipo,
      ator_nome: nome, ator_email: email, detalhe,
    });

  if (body.action === "take" && canalNome === "rh") return json({ ok: true, canal: canalNome });
  if (body.action === "take") {
    if (chamado.assumido_email && chamado.assumido_email.toLowerCase() !== email) {
      return json({ error: `${chamado.assumido_por ?? "Outra pessoa"} já assumiu esta conversa` }, 409);
    }
    await supabase.from("elma_chamados").update({
      status: "human", responsavel: nome,
      assumido_por: nome, assumido_email: email,
      assumido_em: chamado.assumido_em ?? agora,
      ultima_atividade_humano: agora, nao_lidas: 0,
    }).eq("canal", canalNome).eq("chat_id", chatId);
    if (canalNome === "elma" && telefone) {
      await supabase.from("elma_painel_pausas").upsert({
        telefone, chat_id: chatId, assumido_por: nome,
        assumido_email: email, assumido_em: agora, expira_em: expira,
      }, { onConflict: "telefone" });
    }
    await evento("assumiu", canalNome === "elma" ? "ELMA pausada neste chamado" : "número do RH");
    return json({ ok: true, assumido_por: nome, canal: canalNome });
  }

  if (body.action === "resolve") {
    await supabase.from("elma_chamados").update({
      status: "closed", nao_lidas: 0,
      resolvida_ate: chamado.ultima_em ?? agora, resolvida_por: nome,
      reaberta_ate: null, reaberta_por: null,
    }).eq("canal", canalNome).eq("chat_id", chatId);
    await evento("resolvida", "marcada manualmente no painel");
    return json({ ok: true, canal: canalNome });
  }

  if (body.action === "unresolve") {
    // Volta pra fila: RH aguardando resposta; ELMA aguardando humano só
    // com transferência confirmada, senão sem resposta. reaberta_ate
    // segura a classificação até chegar mensagem nova.
    let status = canalNome === "rh" ? "waiting" : "unanswered";
    if (canalNome === "elma") {
      const { data: hs } = await supabase.rpc("elma_handoffs_aguardando");
      if ((hs ?? []).some((h: any) => String(h.chat_id) === chatId)) status = "waiting";
    }
    await supabase.from("elma_chamados").update({
      status, responsavel: "—",
      resolvida_ate: null, resolvida_por: null,
      reaberta_ate: chamado.ultima_em ?? agora, reaberta_por: nome,
    }).eq("canal", canalNome).eq("chat_id", chatId);
    await evento("nao_resolvida", "marcada manualmente no painel");
    return json({ ok: true, canal: canalNome, status });
  }

  const souDono = canalNome === "rh" || chamado.assumido_email?.toLowerCase() === email;
  if (!souDono && perfil.papel !== "Administrador") {
    return json({ error: "assuma a conversa antes de responder" }, 409);
  }

  // Trava de teste: em modo 'teste' só envia para números liberados.
  // Compara ignorando o 9 opcional após o DDD: 5573981941146 e
  // 557381941146 são o mesmo número (foi o bloqueio do teste).
  const canonico = (n: unknown) => {
    const d = String(n ?? "").replace(/\D/g, "");
    return d.length === 13 && d.startsWith("55") && d[4] === "9"
      ? d.slice(0, 4) + d.slice(5) : d;
  };
  const envioLiberado = () => {
    if (cfg.get("envio_painel_modo") === "producao") return true;
    const lista = cfg.get("envio_teste_numeros");
    return Array.isArray(lista) && lista.map(canonico).includes(canonico(telefone));
  };

  let replyTo: string | null = null;
  if (body.reply_to) {
    const { data: citada } = await supabase.from("elma_mensagens")
      .select("id").eq("canal", canalNome).eq("chat_id", chatId)
      .eq("id", String(body.reply_to)).maybeSingle();
    if (!citada) return json({ error: "mensagem citada não encontrada nesta conversa" }, 400);
    /* Id gravado pode vir na forma @lid; para citar na conversa @c.us
       o WAHA espera o id serializado com o chat de destino. */
    const partes = citada.id.split("_");
    replyTo = partes.length >= 3 && partes[1].endsWith("@lid") && chatId.endsWith("@c.us")
      ? [partes[0], chatId, partes.slice(2).join("_")].join("_")
      : citada.id;
  }

  if (body.action === "release" && canalNome === "rh") return json({ ok: true, canal: canalNome });
  if (body.action === "release") {
    let avisoEnviado = false;
    if (canalNome === "elma" && body.enviar_aviso !== false && envioLiberado()) {
      const texto = String(cfg.get("mensagem_encerramento") ?? "").trim();
      if (texto) avisoEnviado = await enviarWaha(canal, chatId, texto);
    }
    await supabase.from("elma_chamados").update({
      status: canalNome === "elma" ? "bot" : "human-other",
      responsavel: canalNome === "elma" ? "ELMA" : "RH",
      assumido_por: null, assumido_email: null, assumido_em: null,
    }).eq("canal", canalNome).eq("chat_id", chatId);
    if (canalNome === "elma" && telefone) {
      await supabase.from("elma_painel_pausas").delete().eq("telefone", telefone);
    }
    await evento(canalNome === "elma" ? "devolveu" : "encerrou",
      avisoEnviado ? "aviso de encerramento enviado" : "sem aviso enviado");
    return json({ ok: true, aviso_enviado: avisoEnviado, modo: cfg.get("envio_painel_modo") ?? "teste" });
  }

  // Nome só na primeira mensagem da sequência da mesma pessoa:
  // se a última identificação já foi minha e ninguém falou depois
  // (nem cliente/colaborador, nem outra pessoa da equipe), as
  // seguintes vão sem assinatura. Mídia sem legenda não identifica,
  // então continua procurando uma assinatura anterior na sequência.
  const precisaAssinar = async (): Promise<boolean> => {
    const { data: ultimas } = await supabase.from("elma_mensagens")
      .select("de,autor,texto").eq("canal", canalNome).eq("chat_id", chatId)
      .order("enviada_em", { ascending: false }).limit(20);
    for (const m of ultimas ?? []) {
      if (m.de === "client") return true;
      /* Cópia externa (webhook/sync) pode gravar a enviada do painel
         como de="rh"/"elma" antes da gravação humana: a assinatura no
         texto identifica quem falou e evita assinar de novo. */
      const assinatura = String(m.texto ?? "").match(/^\*([^*]+):\*/)?.[1]?.trim();
      if (assinatura) return assinatura !== nome;
      if (m.de !== "human") return true;
      if (m.autor !== nome) return true;
    }
    return true;
  };

  if (body.action === "send_media") {
    if (!souDono) return json({ error: "assuma a conversa antes de responder" }, 409);
    if (!envioLiberado()) return json({ error: "Envio em modo de teste: este número ainda não está liberado. Nada foi enviado.", modo: "teste" }, 403);
    const data = String(body.data ?? "");
    const mimetype = String(body.mimetype ?? "application/octet-stream").split(";")[0].trim().toLowerCase() || "application/octet-stream";
    const filename = String(body.filename ?? "arquivo").slice(0, 120);
    const caption = String(body.caption ?? "").trim().slice(0, 1000);
    if (!data || data.length > 14_000_000) return json({ error: "arquivo inválido ou maior que 10 MB" }, 400);
    const endpoint = mimetype.startsWith("image/") ? "sendImage"
      : mimetype.startsWith("video/") ? "sendVideo"
      : mimetype.startsWith("audio/") ? "sendVoice" : "sendFile";
    const payload: Record<string, unknown> = {
      session: "default", chatId,
      file: { mimetype, filename, data },
    };
    const assinarMidia = caption ? await precisaAssinar() : false;
    if (replyTo) payload.reply_to = replyTo;
    if (endpoint === "sendVoice") payload.convert = true;
    else if (caption) payload.caption = assinarMidia ? `*${nome}:* ${caption}` : caption;
    let wahaId: string | boolean = false;
    try {
      const r = await fetch(`${canal.base}/api/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Api-Key": canal.key },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(60000),
      });
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        const id = d?.id?._serialized ?? d?.id?.id ?? d?.id ?? "";
        wahaId = typeof id === "string" && id ? id : true;
      } else {
        console.error("send_media WAHA recusou", endpoint, r.status, (await r.text().catch(() => "")).slice(0, 300));
      }
    } catch (e) { console.error("send_media WAHA falhou", endpoint, e instanceof Error ? e.message : e); wahaId = false; }
    if (!wahaId) return json({ error: "WAHA não aceitou o envio da mídia; nada foi registrado como enviado" }, 502);
    const msgId = typeof wahaId === "string" && wahaId ? wahaId : `painel-${crypto.randomUUID()}`;
    const rotulo = endpoint === "sendVoice" ? "[áudio]" : endpoint === "sendImage" ? "[imagem]" : endpoint === "sendVideo" ? "[vídeo]" : `[documento: ${filename}]`;
    await supabase.from("elma_mensagens").upsert({
      canal: canalNome, id: msgId, chat_id: chatId, de: "human", autor: nome,
      texto: caption ? (assinarMidia ? `*${nome}:* ${caption}` : caption) : rotulo, enviada_em: agora,
      midia_tipo: mimetype, midia_arquivo: filename,
    }, { onConflict: "canal,id" });
    await supabase.from("elma_chamados").update({
      ultima_mensagem: (caption || rotulo).slice(0, 200), ultima_em: agora,
      ultima_atividade_humano: agora, nao_lidas: 0,
    }).eq("canal", canalNome).eq("chat_id", chatId);
    if (canalNome === "elma" && telefone) {
      await supabase.from("elma_painel_pausas").update({ expira_em: expira }).eq("telefone", telefone);
    }
    await evento("enviou_midia", `${endpoint} ${filename}`.slice(0, 120));
    return json({ ok: true, id: msgId, canal: canalNome });
  }

  // send
  const texto = String(body.texto ?? "").trim();
  if (!texto || texto.length > 2000) return json({ error: "texto inválido" }, 400);
  if (!souDono) return json({ error: "assuma a conversa antes de responder" }, 409);
  if (!envioLiberado()) {
    return json({
      error: "Envio em modo de teste: este número ainda não está liberado. " +
        "Nada foi enviado.",
      modo: "teste",
    }, 403);
  }
  const assinado = (await precisaAssinar()) ? `*${nome}:* ${texto}` : texto;
  const wahaId = await enviarWaha(canal, chatId, assinado, replyTo);
  if (!wahaId) return json({ error: "WAHA não aceitou o envio; nada foi registrado como enviado" }, 502);
  const msgId = typeof wahaId === "string" && wahaId ? wahaId : `painel-${crypto.randomUUID()}`;
  await supabase.from("elma_mensagens").upsert({
    canal: canalNome, id: msgId, chat_id: chatId, de: "human",
    autor: nome, texto: assinado, enviada_em: agora,
  }, { onConflict: "canal,id" });
  await supabase.from("elma_chamados").update({
    ultima_mensagem: assinado.slice(0, 200), ultima_em: agora,
    ultima_atividade_humano: agora, nao_lidas: 0,
  }).eq("canal", canalNome).eq("chat_id", chatId);
  if (canalNome === "elma" && telefone) {
    await supabase.from("elma_painel_pausas")
      .update({ expira_em: expira }).eq("telefone", telefone);
  }
  await evento("enviou", texto.slice(0, 120));
  return json({ ok: true, id: msgId, canal: canalNome });
}

async function enviarWaha(canal: Canal, chatId: string, texto: string, replyTo?: string | null): Promise<string | boolean> {
  try {
    const r = await fetch(`${canal.base}/api/sendText`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Api-Key": canal.key },
      body: JSON.stringify({ session: "default", chatId, text: texto, ...(replyTo ? { reply_to: replyTo } : {}) }),
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) return false;
    const data = await r.json().catch(() => ({}));
    const id = data?.id?._serialized ?? data?.id?.id ?? data?.id ?? "";
    return typeof id === "string" && id ? id : true;
  } catch { return false; }
}
