/* Painel ELMA — etapas 1, 2 e 3 (assumir/responder/encerrar).
   Banco: Supabase EVOLUÇÃO ANUAL (não o RH PRIME). Chave publicável;
   o acesso é controlado por RLS + login. Chave do WAHA nunca vem ao cliente:
   a leitura das conversas é feita pela Edge Function elma-waha-sync.
   Etapa 3: envio pela Edge Function, com trava de teste no servidor. */
(function () {
  function rotuloMidia(tipo) {
    var t = String(tipo || "").split(";")[0].trim().toLowerCase();
    if (t.indexOf("audio/") === 0) return "[áudio]";
    if (t === "image/webp") return "[figurinha]";
    if (t.indexOf("image/") === 0) return "[foto]";
    if (t.indexOf("video/") === 0) return "[vídeo]";
    if (t === "application/pdf") return "[documento PDF]";
    return t ? "[documento]" : "[mídia]";
  }
  var SUPABASE_URL = "https://vawrdqreibhlfsfvxbpv.supabase.co";
  var SUPABASE_KEY = "sb_publishable_FS_qFjQHNy87SXjpyZZy2g_ICWQiVes";
  var client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });
  var carregado = false, salvando = null, progressoAtual = 0, progressoTimer = null, meuEmail = "";
  /* Splash só na abertura: depois que sai uma vez, nunca volta nesta
     sessão — sincronizações seguintes são silenciosas, em segundo plano. */
  var splashEncerrada = false;
  function encerrarSplash(){ splashEncerrada = true; clearInterval(progressoTimer); var ov=document.getElementById("loadingOverlay"); if(ov) ov.hidden=true; progressoAtual=0; }
  var urlRecuperacaoCapturada = "";
  try { urlRecuperacaoCapturada = sessionStorage.getItem("painel_recovery_url") || ""; } catch (e) {}
  var ehRetornoRecuperacao = /type=recovery/.test(window.location.hash || "") ||
    /[?&]code=/.test(window.location.search || "") ||
    /error_description=/.test(window.location.hash || "") ||
    !!urlRecuperacaoCapturada;
  /* Porcentagem por etapas reais: sessão → fila salva → sincronização WAHA → conversas. */
  function setProgresso(alvo, rotulo) {
    if (splashEncerrada) return;
    var bar = document.getElementById("loadingBar"), pct = document.getElementById("loadingPct"),
        lab = document.getElementById("loadingLabel"), wrap = document.getElementById("loadingBarWrap"),
        ov = document.getElementById("loadingOverlay");
    if (ov) ov.hidden = false;
    if (lab && rotulo) lab.textContent = rotulo;
    clearInterval(progressoTimer);
    progressoTimer = setInterval(function () {
      if (progressoAtual < alvo) progressoAtual = Math.min(alvo, progressoAtual + 1);
      else if (progressoAtual > alvo) progressoAtual = alvo;
      if (bar) bar.style.width = progressoAtual + "%";
      if (pct) pct.textContent = progressoAtual + "%";
      if (wrap) wrap.setAttribute("aria-valuenow", progressoAtual);
      if (progressoAtual >= alvo) clearInterval(progressoTimer);
    }, 18);
  }
  function comTimeout(promessa, ms, rotulo) {
    return Promise.race([promessa, new Promise(function (_, rejeitar) {
      setTimeout(function () { rejeitar(new Error(rotulo || "timeout")); }, ms);
    })]);
  }
  function mostrarErroCarregamento(msg) {
    if (splashEncerrada) { toast(msg); return; }
    clearInterval(progressoTimer);
    var ov = document.getElementById("loadingOverlay"); if (ov) ov.hidden = false;
    var box = document.getElementById("loadingError"), txt = document.getElementById("loadingErrorText");
    if (txt) txt.textContent = msg;
    if (box) box.hidden = false;
  }
  function esconderErroCarregamento() {
    var box = document.getElementById("loadingError"); if (box) box.hidden = true;
  }
  function concluirProgresso() {
    setProgresso(100, "Conversas carregadas");
    setTimeout(encerrarSplash, 450);
  }

  function dataLista(iso) {
    /* padrão WhatsApp: hoje = hora, ontem, dia da semana, depois data */
    if (!iso) return "";
    var d = new Date(iso), hoje = new Date();
    var dia = function (x) { return x.getFullYear() + "-" + x.getMonth() + "-" + x.getDate(); };
    if (dia(d) === dia(hoje)) return hora(iso);
    var ontem = new Date(hoje); ontem.setDate(hoje.getDate() - 1);
    if (dia(d) === dia(ontem)) return "Ontem";
    if (hoje - d < 7 * 864e5) return d.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");
    return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });
  }
  function hora(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }
  function formatarTelefone(t) {
    var d = String(t || "").replace(/\D/g, "");
    if (d.length === 13 && d.startsWith("55")) return "+55 (" + d.slice(2,4) + ") " + d.slice(4,9) + "-" + d.slice(9);
    if (d.length === 12 && d.startsWith("55")) return "+55 (" + d.slice(2,4) + ") " + d.slice(4,8) + "-" + d.slice(8);
    return t || "Sem nome";
  }
  var CORES = ["#0f766e", "#be123c", "#15803d", "#1d4ed8", "#7c3aed", "#b45309", "#be185d"];

  var abaInicialAplicada = false;
  /* Aba inicial: última aba usada neste aparelho; na primeira vez, pelo
     setor do usuário — RH abre na aba RH, demais setores abrem na ELMA
     já filtrada no setor deles. Administrador com setor RH (Daniel)
     abre no RH, que é o trabalho dele; a ELMA fica a um toque. */
  function aplicarAbaInicial() {
    if (abaInicialAplicada || !meuEmail) return;
    abaInicialAplicada = true;
    var ultima = null;
    try { ultima = localStorage.getItem("painel_view"); } catch (e) {}
    if (ultima === "rh" || ultima === "elma") { state.view = ultima; state.sector = "all"; return; }
    var eu = (TEAM || []).find(function (u) { return (u.email || "").toLowerCase() === meuEmail; });
    var setores = (eu && eu.sectors) || [];
    if (setores.indexOf("RH") !== -1) { state.view = "rh"; state.sector = "all"; }
    else if (setores.length) { state.view = "elma"; state.sector = setores[0]; }
    else { state.view = "elma"; state.sector = "all"; }
  }


  function atualizarPerfilCabecalho() {
    var eu = (typeof TEAM !== "undefined" ? TEAM : []).find(function (u) {
      return (u.email || "").toLowerCase() === meuEmail;
    });
    if (!eu) return;
    /* Uma só aba acessível (sem RH e sem ser administrador): menu
       inferior e seletor de abas somem — não há pra onde navegar. */
    var duasAbas = eu.role === "Administrador" || (eu.sectors || []).indexOf("RH") !== -1;
    document.body.classList.toggle("single-tab", !duasAbas);
    if (!duasAbas && typeof state !== "undefined" && state.view === "rh") { state.view = "elma"; }
    var nome = eu.firstName || (eu.name || "").split(" ")[0] || "";
    var iniciais = ((eu.firstName || "").charAt(0) + (eu.lastName || "").charAt(0)).toUpperCase() || nome.charAt(0).toUpperCase();
    var av = document.getElementById("profileAvatar"), nm = document.getElementById("profileName"),
        hp = document.getElementById("headerProfile"), line = document.getElementById("settingsUserLine");
    if (av && iniciais) av.textContent = iniciais;
    if (nm && nome) nm.textContent = nome;
    if (hp && eu.name) hp.title = eu.name;
    if (line) line.textContent = [nome, (eu.sectors || []).join(", "), eu.role].filter(Boolean).join(" · ");
  }

  /* Recargas nunca rodam em paralelo: Realtime dispara várias (insert da
     mensagem + update do chamado + ack) e uma consulta antiga podia
     terminar depois da nova, sobrescrevendo a conversa com uma foto sem
     a mensagem recém-enviada — o balão sumia até recarregar a página.
     Quem chama durante uma recarga agenda uma nova rodada ao final. */
  var carregarEmCurso = null, carregarPendente = null;
  function carregar(leve) {
    if (carregarEmCurso) {
      if (!carregarPendente) carregarPendente = { leve: !!leve, esperas: [] };
      if (!leve) carregarPendente.leve = false;
      return new Promise(function (resolver, rejeitar) {
        carregarPendente.esperas.push({ resolver: resolver, rejeitar: rejeitar });
      });
    }
    carregarEmCurso = (async function () {
      try {
        await carregarUmaVez(leve);
      } finally {
        carregarEmCurso = null;
        if (carregarPendente) {
          var pendente = carregarPendente;
          carregarPendente = null;
          carregar(pendente.leve).then(function (valor) {
            pendente.esperas.forEach(function (e) { e.resolver(valor); });
          }, function (erro) {
            pendente.esperas.forEach(function (e) { e.rejeitar(erro); });
          });
        }
      }
    })();
    return carregarEmCurso;
  }

  async function carregarUmaVez(leve) {
    /* Leve (ciclo rápido): só chamados + mensagens recentes.
       Completo (abertura): configurações, usuários e cadastros também. */
    var vazio = Promise.resolve({ data: null });
    var [setores, usuarios, cadastros, respostas, config, regras, chamados, mensagens, leituras, recuperacao] =
      await comTimeout(Promise.all([
        leve ? vazio : client.from("elma_setores").select("*").eq("ativo", true).order("ordem"),
        leve ? vazio : client.from("elma_usuarios").select("*").order("primeiro_nome"),
        leve ? vazio : client.from("elma_cadastros").select("*").eq("status", "pendente").order("created_at", { ascending: false }),
        leve ? vazio : client.from("elma_respostas_rapidas").select("*").order("ordem"),
        leve ? vazio : client.from("elma_config").select("*"),
        leve ? vazio : client.from("elma_direcionamento").select("*").order("ordem"),
        client.from("elma_chamados").select("*").order("ultima_em", { ascending: false }).limit(120),
        client.from("elma_mensagens").select("*").order("enviada_em", { ascending: false }).limit(leve ? 800 : 2000),
        client.from("elma_leituras").select("*").eq("email", meuEmail),
        leve ? vazio : client.rpc("elma_recuperacao_painel"),
      ]), 12000, "fila");
    if (setores.data && setores.data.length) {
      SECTORS = setores.data.map(function (s) { return s.nome; });
      setores.data.forEach(function (s) { SECTOR_COLORS[s.nome] = s.cor; });
    }
    if (usuarios.data) TEAM = usuarios.data.map(function (u) {
      return { firstName: u.primeiro_nome, lastName: u.sobrenome,
        name: u.primeiro_nome + " " + u.sobrenome, email: u.email,
        whatsapp: u.whatsapp, sectors: u.setores || [], role: u.papel,
        active: u.ativo, origin: u.origem };
    });
    atualizarPerfilCabecalho();
    if (cadastros.data) pendingUsers = cadastros.data.map(function (c) {
      return { id: c.id, firstName: c.primeiro_nome, lastName: c.sobrenome,
        name: c.primeiro_nome + " " + c.sobrenome, email: c.email,
        whatsapp: c.whatsapp, sectors: [], role: "Atendente",
        when: hora(c.created_at), origin: c.origem };
    });
    if (respostas.data) QUICK = respostas.data.map(function (r) { return r.texto; });
    (config.data || []).forEach(function (c) {
      if (c.chave === "mensagem_encerramento") closingMessage = c.valor;
      if (c.chave === "retorno_automatico_minutos") autoReturnMinutes = c.valor;
    });
    if (regras.data) routingRules = regras.data.map(function (r) {
      return { keyword: r.palavras, sector: r.setor };
    });
    var porChat = {};
    (mensagens.data || []).slice().reverse().forEach(function (m) {
      var chave = (m.canal || "elma") + "|" + m.chat_id;
      (porChat[chave] = porChat[chave] || []).push({
        msgId: m.id, from: m.de, author: m.autor, text: String(m.texto||"").replace(/^\*[^*]+:\*\s*/,""), envio: m.ack>=3?"read":m.ack===2?"delivered":m.ack===1?"sent":"delivered", time: hora(m.enviada_em),
        sentAt: m.enviada_em, canal: m.canal || "elma",
        mediaTipo: m.midia_tipo || "", mediaArquivo: m.midia_arquivo || "" });
    });
    /* Mensagem otimista (enviando/enviada/falhou) ainda não confirmada
       pelo servidor não some no sync — senão o balão pisca: some e volta. */
    var otimistasLocais = {};
    (conversations || []).forEach(function (c) {
      var lista = (c.messages || []).filter(function (m) { return m.otimista; });
      if (lista.length) otimistasLocais[c.id] = lista;
    });
    conversations = (chamados.data || []).filter(function (c) {
      /* Fantasma @lid sem mensagens não aparece (duplicada da real). */
      return !(String(c.chat_id).endsWith("@lid") &&
        !(porChat[(c.canal || "elma") + "|" + c.chat_id] || []).length);
    }).map(function (c, i) {
      return { id: (c.canal || "elma") + "|" + c.chat_id, canal: c.canal || "elma", name: (c.nome && !/^[+\d\s()-]+$/.test(c.nome)) ? c.nome : formatarTelefone(c.telefone), business: c.telefone,
        phone: c.telefone, color: CORES[i % CORES.length], ticket: "",
        sector: c.setor || "Triagem", subject: c.assunto || "",
        priority: "Normal",
        status: c.canal === "rh"
          ? (c.status === "waiting" ? "waiting" : "answered")
          : c.assumido_email
          ? (c.assumido_email.toLowerCase() === meuEmail ? "human-me" : "human-other")
          : c.status,
        owner: c.assumido_por || c.responsavel,
        unread: c.nao_lidas || 0, ultimaEm: c.ultima_em || "", resolvidaAte: c.resolvida_ate || "", reabertaAte: c.reaberta_ate || "", time: dataLista(c.ultima_em),
        preview: (function () {
          var pv = String(c.ultima_mensagem||"").replace(/[*_~]/g,"");
          var msgs = porChat[(c.canal || "elma") + "|" + c.chat_id] || [];
          var ult = msgs[msgs.length - 1];
          if (ult && ult.mediaTipo && /\[mídia\]\s*$/.test(pv)) pv = pv.replace(/\[mídia\]\s*$/, rotuloMidia(ult.mediaTipo));
          else if (!pv && ult && ult.mediaTipo) pv = rotuloMidia(ult.mediaTipo);
          return pv;
        })(), messages: porChat[(c.canal || "elma") + "|" + c.chat_id] || [],
        events: [{ text: c.canal === "rh" ? "Conversa do número do RH" : (c.status === "waiting" ? "Aguardando humano" : c.status === "unanswered" ? "Sem resposta" : "Com a ELMA"),
                   time: hora(c.ultima_em), kind: c.status === "waiting" ? "hot" : "" }] };
    });

    conversations.forEach(function (c) {
      var locais = otimistasLocais[c.id] || [];
      if (!locais.length) return;
      var casadas = {};
      locais.forEach(function (m) {
        var chave = [m.from, m.text || "", m.mediaTipo || ""].join("|");
        var equivalentes = c.messages.filter(function (s) {
          if (s.from !== m.from) return false;
          var perto = Math.abs(Date.parse(s.sentAt) - Date.parse(m.sentAt)) < 10 * 60 * 1000;
          if (!perto) return false;
          if (m.mediaTipo) return !!s.mediaTipo && (!s.text || s.text === m.text || /^\[mídia\]$/.test(s.text));
          return String(s.text || "") === String(m.text || "");
        }).length;
        casadas[chave] = (casadas[chave] || 0) + 1;
        if (equivalentes >= casadas[chave]) return; /* servidor já confirmou */
        c.messages.push(m);
        if (!c.ultimaEm || String(m.sentAt) > String(c.ultimaEm)) {
          c.ultimaEm = m.sentAt;
          c.time = dataLista(m.sentAt);
          c.preview = m.text || rotuloMidia(m.mediaTipo || "");
          if (m.envio !== "failed") {
            c.unread = 0;
            c.status = c.canal === "rh" ? "answered" : "human-me";
          }
        }
      });
      c.messages.sort(function (a, b) {
        return String(a.sentAt || "").localeCompare(String(b.sentAt || ""));
      });
    });

  /* Agradecimento/confirmação depois da nossa resposta encerra a conversa:
     "Entendi Daniel. Obg" não é cliente sem atendimento. Só vale se a
     mensagem anterior foi nossa e o texto é só encerramento (sem pergunta
     nem pedido). */
  function ehEncerramento(texto) {
    var t = String(texto || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (t.indexOf("?") !== -1) return false;
    var palavras = t.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
    if (!palavras.length) return /^[\s\u{1F44D}\u{1F64F}\u2764\uFE0F\u{1F60A}\u{1F601}\u{1F44F}]+$/u.test(String(texto || "").trim());
    if (palavras.length > 8) return false;
    var ok = { entendi:1, compreendi:1, obrigado:1, obrigada:1, obg:1, valeu:1, ta:1, esta:1, bem:1,
      ok:1, certo:1, certinho:1, perfeito:1, combinado:1, beleza:1, otimo:1, show:1, amem:1,
      nada:1, disponha:1, ate:1, mais:1, tchau:1, boa:1, bom:1, noite:1, dia:1, tarde:1,
      feliz:1, ano:1, novo:1, natal:1, igualmente:1, pra:1, para:1, voce:1, vc:1, tambem:1,
      daniel:1, rh:1, prime:1, elma:1, deus:1, abencoe:1, gratidao:1, agradeco:1, muito:1 };
    if (!palavras.every(function (w) { return ok[w]; })) return false;
    /* Saudação sozinha ("bom dia", "feliz ano novo") pode abrir conversa:
       precisa ter agradecimento/confirmação junto. */
    return palavras.some(function (w) {
      return ["entendi","compreendi","obrigado","obrigada","obg","valeu","ok","certo","certinho",
        "perfeito","combinado","beleza","otimo","show","amem","gratidao","agradeco","igualmente"].indexOf(w) !== -1;
    }) || (palavras.indexOf("bem") !== -1);
  }

    conversations.forEach(function (c) {
      /* Marcada não resolvida manualmente até a última mensagem: volta
         pra fila mesmo se o encerramento classificaria como respondida.
         Mensagem nova (ultimaEm maior) volta à regra normal. */
      if (c.reabertaAte && c.ultimaEm && c.reabertaAte >= c.ultimaEm &&
          c.status !== "human-me" && c.status !== "human-other") {
        if (c.status !== "waiting") c.status = c.canal === "rh" ? "waiting" : "unanswered";
        return;
      }
      if (c.status !== "waiting" && c.status !== "unanswered") return;
      /* Marcada resolvida manualmente até a última mensagem: fora da fila.
         Mensagem nova (ultimaEm maior) reabre sozinha. */
      if (c.resolvidaAte && c.ultimaEm && c.resolvidaAte >= c.ultimaEm) {
        c.status = c.canal === "rh" ? "answered" : "closed"; return;
      }
      var msgs = (c.messages || []).slice().sort(function (a, b) {
        return String(a.sentAt).localeCompare(String(b.sentAt)); });
      var ultima = msgs[msgs.length - 1], anterior = msgs[msgs.length - 2];
      if (ultima && anterior && ultima.from === "client" && anterior.from !== "client" &&
          ehEncerramento(ultima.text)) {
        c.status = c.canal === "rh" ? "answered" : "bot";
      }
    });
    /* Lida no aparelho continua lida após sincronizar (o banco não
       guarda leitura por pessoa); mensagem mais nova volta a destacar. */
    try {
      var lidas = JSON.parse(localStorage.getItem("painel_lidas") || "{}");
      conversations.forEach(function (c) {
        if (lidas[c.id] && (!c.ultimaEm || lidas[c.id] >= c.ultimaEm)) c.unread = 0;
      });
    } catch (e) {}
    /* Leitura persistida no servidor (por pessoa) vence a sincronização:
       marcada não lida continua não lida; lida até a última mensagem
       continua lida. Mensagem mais nova que a leitura volta a destacar. */
    var leiturasPorId = {};
    ((leituras && leituras.data) || []).forEach(function (l) {
      leiturasPorId[l.canal + "|" + l.chat_id] = l;
    });
    conversations.forEach(function (c) {
      var l = leiturasPorId[c.id];
      if (!l) return;
      if (l.nao_lida_manual) c.unread = Math.max(1, c.unread);
      else if (l.lida_ate && (!c.ultimaEm || l.lida_ate >= c.ultimaEm)) c.unread = 0;
    });
    /* Espelhamento WAHA: parte do histórico do RH está copiada no WAHA da
       ELMA (mesmos IDs de mensagem). Conversa ELMA com 3+ mensagens
       idênticas às do RH e nenhuma mensagem própria depois da última
       idêntica é cópia do RH — não é triagem ELMA, sai da apresentação.
       Nas que continuaram na ELMA, as mensagens espelhadas saem da vista
       ELMA (pertencem ao canal RH). Nada é apagado no WAHA. */
    var rhPorChat = {};
    conversations.forEach(function (c) {
      if (c.canal === "rh") rhPorChat[c.phone] = c;
    });
    conversations = conversations.filter(function (c) {
      if (c.canal === "rh") return true;
      var rh = rhPorChat[c.phone];
      if (!rh) return true;
      var idsRh = {};
      rh.messages.forEach(function (m) { if (m.msgId) idsRh[m.msgId] = true; });
      var iguais = c.messages.filter(function (m) { return m.msgId && idsRh[m.msgId]; });
      if (iguais.length < 3) return true;
      var ultIgual = iguais.reduce(function (mx, m) {
        return m.sentAt > mx ? m.sentAt : mx;
      }, "");
      var propriasDepois = c.messages.some(function (m) {
        return m.sentAt > ultIgual && !(m.msgId && idsRh[m.msgId]);
      });
      if (!propriasDepois) return false;
      c.messages = c.messages.filter(function (m) { return !(m.msgId && idsRh[m.msgId]); });
      return true;
    });
    /* Cópia espelhada que voltou numa sincronização rápida: mesmo
       telefone nos dois canais e nada mais novo na ELMA que no RH. */
    var rhPorFone = {};
    conversations.forEach(function(c){ if(c.canal==="rh") rhPorFone[c.phone]=c; });
    conversations = conversations.filter(function(c){
      if(c.canal==="rh") return true;
      var rh = rhPorFone[c.phone];
      if(!rh) return true;
      return !!(c.ultimaEm && rh.ultimaEm && c.ultimaEm > rh.ultimaEm);
    });
    if (recuperacao && recuperacao.data) window.recuperacaoClientes = recuperacao.data;
    /* Tentativas antigas aparecem na lista mesmo sem conversa recente
       carregada: cada tentativa vira um item próprio no filtro de
       recuperação (a conversa real, quando existe, continua na lista
       normal). Sem isso o filtro mostrava contagem mas lista vazia. */
    window.recuperacaoConversas = (window.recuperacaoClientes || []).map(function(r, i){
      var quando = r.respondida_em || r.fechada_em || r.enviada_em || r.criada_em || "";
      var estado = r.respondida_em ? "com resposta" : r.categoria;
      var detalhe = r.enviada_em ? "Abordagem enviada em " + new Date(r.enviada_em).toLocaleDateString("pt-BR")
        : "Tentativa registrada em " + (r.criada_em ? new Date(r.criada_em).toLocaleDateString("pt-BR") : "—");
      if (r.respondida_em) detalhe += " · respondeu em " + new Date(r.respondida_em).toLocaleDateString("pt-BR");
      return { id: "rec|" + i + "|" + (r.telefone || ""), canal: "elma", recuperacaoOnly: true,
        name: formatarTelefone(r.telefone), business: r.telefone || "",
        phone: r.telefone || "", color: CORES[i % CORES.length], ticket: "",
        sector: "Comercial", subject: r.codigo_cliente ? "Cliente " + r.codigo_cliente : "Recuperação",
        priority: "Normal", status: "closed", owner: "", unread: 0,
        ultimaEm: quando, time: dataLista(quando),
        preview: "Recuperação · " + estado + " — " + detalhe,
        recuperacao: r,
        messages: [{ msgId: "", from: "bot", author: "ELMA", envio: "delivered",
          text: detalhe + ". Estado: " + estado + (r.status ? " (" + r.status + ")" : "") + ".",
          time: hora(quando), sentAt: quando, canal: "elma", mediaTipo: "", mediaArquivo: "" }],
        events: [{ text: "Recuperação de cliente · " + estado, time: hora(quando), kind: "" }] };
    });
    (function(){
      var porFone = {};
      (window.recuperacaoClientes || []).forEach(function(r){
        var d = String(r.telefone || "").replace(/\D/g, "");
        if (d && !porFone[d]) porFone[d] = r;
      });
      conversations.forEach(function(c){
        if (c.canal === "rh") return;
        var d = String(c.phone || "").replace(/\D/g, "");
        c.recuperacao = porFone[d] || porFone["55" + d] || null;
      });
    })();
    /* Ordem final pela atividade já mesclada (inclui otimista local
       ainda não confirmada): recarga nunca devolve conversa recém-
       movimentada para baixo enquanto espera o servidor. */
    if (typeof ordenarConversasPorAtividade === "function")
      conversations = ordenarConversasPorAtividade(conversations);
    aplicarAbaInicial();
    /* Não força conversa aberta ao carregar: só mantém a que o usuário
       já tinha escolhido nesta sessão (ou a do link de notificação). */
    if (state.selectedId && !conversations.some(function(c){return c.id===state.selectedId;}))
      state.selectedId = null;
    detectarNovidades();
    carregado = true;
    abrirConversaDoLink();
    renderAll(true); fillSignupSectors();
    salvarSnapshot();
  }


  /* Toque na notificação / link ?conv= abre a conversa certa,
     trocando de aba e limpando filtros que poderiam escondê-la. */
  var convDoLink = null;
  try { convDoLink = new URLSearchParams(location.search).get("conv"); } catch (e) {}
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener("message", function (e) {
    if (e.data && e.data.tipo === "abrir-conversa") {
      try { convDoLink = new URL(e.data.url, location.href).searchParams.get("conv"); } catch (err) {}
      abrirConversaDoLink();
    }
  });
  function abrirConversaDoLink(){
    if (!convDoLink || !conversations.length) return;
    var alvo = conversations.find(function(c){ return c.id === convDoLink; });
    if (!alvo) {
      var digitos = convDoLink.replace(/\D/g,"");
      alvo = conversations.find(function(c){ return String(c.phone||"").replace(/\D/g,"") === digitos; });
    }
    if (!alvo) return;
    convDoLink = null;
    state.view = alvo.canal === "rh" ? "rh" : "elma";
    state.sector = "all"; state.filter = "all"; state.query = "";
    var busca = document.getElementById("search"); if (busca) busca.value = "";
    try { history.replaceState(null, "", location.pathname); } catch (e) {}
    if (typeof openConversation === "function") openConversation(alvo.id);
    else { state.selectedId = alvo.id; renderAll(true); }
  }

  /* Cache-first: última fila salva no aparelho abre instantânea;
     a sincronização atualiza por trás. */
  function salvarSnapshot(){
    try{
      var snap = conversations.slice(0,90).map(function(c){
        var copia = Object.assign({}, c);
        copia.messages = (c.messages||[]).slice(-12).map(function(m){
          return Object.assign({}, m, { text: String(m.text||"").slice(0,600) });
        });
        copia.preview = String(c.preview||"").slice(0,300);
        return copia;
      });
      localStorage.setItem("painel_snapshot", JSON.stringify({ em: Date.now(), conversas: snap }));
    }catch(e){}
  }
  function restaurarSnapshot(){
    try{
      var bruto = localStorage.getItem("painel_snapshot"); if(!bruto) return false;
      var snap = JSON.parse(bruto);
      if(!snap.conversas || !snap.conversas.length) return false;
      conversations = snap.conversas;
      aplicarAbaInicial();
      if(state.selectedId && !conversations.some(function(c){return c.id===state.selectedId;}))
        state.selectedId = null;
      renderAll(true);
      return true;
    }catch(e){ return false; }
  }

  /* ---------- Notificações + push de servidor (app fechado) ----------
     Web Push VAPID: o servidor avisa mesmo com o app totalmente
     fechado. Subscription por usuário/aparelho salva no banco;
     ativar aqui registra, desativar cancela e apaga. */
  var notifBase = null, notifAudio = null, atualizando = false;
  function notifAtiva(){ return localStorage.getItem("painel_notif")==="1" && "Notification" in window && Notification.permission==="granted"; }
  var VAPID_PUBLIC = "BNtcZL0TcHg5Ix6oMNaOc_xNEa4zQkMsOp9j-6UfhuA9lYk3At6GkeYDBjeXUxbFA28oCAqRUPJ6j8d_B7yuOHE";
  function chaveVapidBytes(){
    var b=VAPID_PUBLIC.replace(/-/g,"+").replace(/_/g,"/");
    var bin=atob(b+"=".repeat((4-(b.length%4))%4));
    return Uint8Array.from(bin,function(c){return c.charCodeAt(0);});
  }
  async function garantirPush(){
    try{
      if(!meuEmail || !notifAtiva()) return false;
      if(!("serviceWorker" in navigator) || !("PushManager" in window)) return false;
      var reg=await navigator.serviceWorker.ready;
      var sub=await reg.pushManager.getSubscription();
      if(!sub) sub=await reg.pushManager.subscribe({
        userVisibleOnly:true, applicationServerKey:chaveVapidBytes()});
      var j=sub.toJSON();
      if(!j.endpoint || !j.keys) return false;
      var r=await client.from("elma_push_subscriptions").upsert({
        endpoint:j.endpoint, email:meuEmail,
        p256dh:j.keys.p256dh, auth:j.keys.auth,
        user_agent:(navigator.userAgent||"").slice(0,300),
        updated_at:new Date().toISOString()
      },{onConflict:"endpoint"});
      return !r.error;
    }catch(e){ return false; }
  }
  async function cancelarPush(){
    try{
      if(!("serviceWorker" in navigator)) return;
      var reg=await navigator.serviceWorker.ready;
      var sub=await reg.pushManager.getSubscription();
      if(sub){
        await client.from("elma_push_subscriptions").delete().eq("endpoint",sub.endpoint);
        await sub.unsubscribe();
      }
    }catch(e){}
  }
  function atualizarStatusNotif(){
    var el=document.getElementById("notifStatus"); if(!el) return;
    if(!("Notification" in window)) el.textContent="Este aparelho/navegador não suporta notificações";
    else if(Notification.permission==="denied") el.textContent="Bloqueadas nas configurações do aparelho";
    else if(notifAtiva()) el.textContent="Ativadas — avisa mesmo com o app fechado";
    else el.textContent="Toque para ativar avisos neste aparelho";
  }
  function somAviso(){
    try{
      notifAudio = notifAudio || new (window.AudioContext||window.webkitAudioContext)();
      if(notifAudio.state==="suspended") notifAudio.resume();
      [880,1174].forEach(function(f,i){
        var o=notifAudio.createOscillator(), g=notifAudio.createGain();
        o.frequency.value=f; o.type="sine";
        g.gain.setValueAtTime(0.0001, notifAudio.currentTime+i*0.16);
        g.gain.exponentialRampToValueAtTime(0.18, notifAudio.currentTime+i*0.16+0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, notifAudio.currentTime+i*0.16+0.15);
        o.connect(g).connect(notifAudio.destination);
        o.start(notifAudio.currentTime+i*0.16); o.stop(notifAudio.currentTime+i*0.16+0.16);
      });
    }catch(e){}
    if(navigator.vibrate) navigator.vibrate([80,60,80]);
  }
  function badgeAviso(){
    var aguardando=conversations.filter(function(c){return c.status==="waiting";}).length;
    var naoLidas=conversations.reduce(function(a,c){return a+(c.unread||0);},0);
    var n=aguardando+naoLidas;
    document.title=(n? "("+n+") ":"")+"ELMA";
    if(navigator.setAppBadge){ if(n) navigator.setAppBadge(n).catch(function(){}); else if(navigator.clearAppBadge) navigator.clearAppBadge().catch(function(){}); }
  }
  /* Abrir a conversa apaga a notificação DELA (push e aviso local têm
     a mesma tag msg-<id>/aguardando-<id>); as das outras conversas
     continuam na tela de bloqueio. */
  async function limparNotificacaoConversa(id){
    if(!id || !("serviceWorker" in navigator)) return;
    try{
      var reg=await navigator.serviceWorker.ready;
      if(!reg.getNotifications) return;
      var todas=await reg.getNotifications();
      todas.forEach(function(n){
        var convUrl="";
        try{ convUrl=new URL((n.data&&n.data.url)||"",location.href).searchParams.get("conv")||""; }catch(e){}
        if(n.tag==="msg-"+id || n.tag==="aguardando-"+id || convUrl===id) n.close();
      });
    }catch(e){}
  }
  window.painelLimparNotificacaoConversa=limparNotificacaoConversa;
  function avisar(titulo, corpo, tag){
    somAviso(); badgeAviso();
    if(document.visibilityState==="visible") { toast(titulo+" — "+corpo); return; }
    if(!notifAtiva()) return;
    var convId=String(tag||"").replace(/^(aguardando|msg)-/,"");
    var opts={body:corpo, icon:"assets/icons/icon.svg", badge:"assets/icons/icon.svg", tag:tag, renotify:true, vibrate:[80,60,80],
      data:{url:"./?conv="+encodeURIComponent(convId)}};
    if(navigator.serviceWorker && navigator.serviceWorker.ready){
      navigator.serviceWorker.ready.then(function(reg){ reg.showNotification(titulo,opts); }).catch(function(){ try{new Notification(titulo,opts);}catch(e){} });
    } else { try{new Notification(titulo,opts);}catch(e){} }
  }
  function detectarNovidades(){
    badgeAviso();
    var atual={};
    conversations.forEach(function(c){
      var ultimaCliente=null;
      c.messages.forEach(function(m){ if(m.from==="client") ultimaCliente=m; });
      atual[c.id]={msg:ultimaCliente?ultimaCliente.msgId:null, status:c.status};
    });
    /* Dedupe persistente por ID: mensagem já avisada/visualizada
       nunca avisa de novo, mesmo reabrindo o app ou ressincronizando. */
    var avisadas={};
    try{ avisadas=JSON.parse(localStorage.getItem("painel_avisadas")||"{}"); }catch(e){}
    var mudouAvisadas=false;
    conversations.forEach(function(c){
      var u=null; c.messages.forEach(function(m){ if(m.from==="client") u=m; });
      if(u && u.msgId && (c.unread===0) && !avisadas[u.msgId]){ avisadas[u.msgId]=Date.now(); mudouAvisadas=true; }
    });
    if(!notifBase){
      conversations.forEach(function(c){
        var u=null; c.messages.forEach(function(m){ if(m.from==="client") u=m; });
        if(u && u.msgId && !avisadas[u.msgId]){ avisadas[u.msgId]=Date.now(); mudouAvisadas=true; }
      });
      notifBase=atual;
      if(mudouAvisadas){ try{ localStorage.setItem("painel_avisadas",JSON.stringify(avisadas)); }catch(e){} }
      return;
    }
    conversations.forEach(function(c){
      var antes=notifBase[c.id];
      var ultimaCliente=null;
      c.messages.forEach(function(m){ if(m.from==="client") ultimaCliente=m; });
      var novaMsg = ultimaCliente && (!antes || antes.msg!==ultimaCliente.msgId);
      var virouAguardando = c.status==="waiting" && (!antes || antes.status!=="waiting");
      var inedita = ultimaCliente && ultimaCliente.msgId && !avisadas[ultimaCliente.msgId];
      if(inedita && (virouAguardando || novaMsg)){
        avisadas[ultimaCliente.msgId]=Date.now(); mudouAvisadas=true;
        var nomeCurto=/^[+\d\s()-]+$/.test(c.name||"") ? c.name
          : String(c.name||"").trim().split(/\s+/)[0].toLowerCase().replace(/^./,function(ch){return ch.toUpperCase();});
        var tituloNotif="Nova mensagem - "+nomeCurto;
        if(virouAguardando) avisar(tituloNotif, (c.preview||"Nova triagem na fila")+" ("+(c.canal==="rh"?"número do RH":c.sector)+") · "+(ultimaCliente.time||""), "aguardando-"+c.id);
        else avisar(tituloNotif, (ultimaCliente.text||rotuloMidia(ultimaCliente.mediaTipo))+" · "+(ultimaCliente.time||""), "msg-"+c.id);
      }
    });
    notifBase=atual;
    if(mudouAvisadas){
      var ids=Object.keys(avisadas);
      if(ids.length>600){ ids.sort(function(a,b){return avisadas[a]-avisadas[b];});
        ids.slice(0,ids.length-600).forEach(function(k){ delete avisadas[k]; }); }
      try{ localStorage.setItem("painel_avisadas",JSON.stringify(avisadas)); }catch(e){}
    }
  }
  var notifBtn=document.getElementById("notifBtn");
  if(notifBtn) notifBtn.addEventListener("click", async function(){
    if(!("Notification" in window)){ toast("Este aparelho/navegador não suporta notificações."); return; }
    if(notifAtiva()){
      localStorage.setItem("painel_notif","0"); atualizarStatusNotif();
      await cancelarPush();
      toast("Notificações desativadas neste aparelho."); return;
    }
    var permissao = Notification.permission==="granted" ? "granted" : await Notification.requestPermission();
    if(permissao!=="granted"){ atualizarStatusNotif(); toast("Permissão de notificação não concedida."); return; }
    localStorage.setItem("painel_notif","1"); atualizarStatusNotif(); somAviso();
    var okPush=await garantirPush();
    toast(okPush?"Notificações ativadas — mesmo com o app fechado."
                 :"Notificações ativadas neste aparelho.");
  });
  atualizarStatusNotif();
  /* ---------- Checagem de permissões ao abrir/logar ----------
     Avisa uma vez e adia 7 dias se tocar em Depois; não insiste. */
  function instalado(){ return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone===true; }
  /* Checa logo ao abrir/entrar e ao voltar ao app, sem esperar a
     sincronização. "Depois" vale só para esta abertura: na próxima,
     se continuar desativado, avisa de novo. O Android não expõe à web
     a restrição de bateria/segundo plano, então esse item acompanha o
     aviso sempre que as notificações estiverem desativadas. */
  async function checarPermissoes(){
    try{ if(sessionStorage.getItem("painel_perm_depois")==="1") return; }catch(e){}
    var itens=[];
    if(!("Notification" in window)) itens.push({t:"Notificações não suportadas",d:"Este navegador não mostra avisos. Use o app instalado no celular."});
    else if(Notification.permission==="denied") itens.push({t:"Notificações bloqueadas",d:"Ative em Configurações do aparelho › Aplicativos › ELMA › Notificações (ou no cadeado do site, no navegador)."});
    else if(!notifAtiva()) itens.push({t:"Notificações desativadas",d:"Sem isso você não é avisado de mensagem nova nem de cliente aguardando humano."});
    if(!instalado()) itens.push({t:"App não instalado",d:"Instalado, o painel roda em segundo plano e avisa mesmo fora da tela. Menu do navegador › Instalar app."});
    else if(localStorage.getItem("painel_bg_ok")!=="1" || !notifAtiva()) itens.push({t:"Funcionamento em segundo plano",d:"Para o Android não pausar os avisos: Configurações › Aplicativos › ELMA › Bateria › Sem restrições. Toque em Ativar agora depois de conferir."});
    var persistido=true;
    try{ if(navigator.storage && navigator.storage.persisted) persistido=await navigator.storage.persisted(); }catch(e){}
    if(!persistido) itens.push({t:"Armazenamento não garantido",d:"O aparelho pode apagar a sessão e o cache do painel. Ativar agora pede a proteção."});
    if(!itens.length) return;
    var lista=document.getElementById("permList"), ov=document.getElementById("permOverlay");
    if(!lista||!ov) return;
    lista.innerHTML=itens.map(function(i){return "<li><b>"+i.t+"</b><span>"+i.d+"</span></li>";}).join("");
    ov.classList.add("open");
  }
  var permLater=document.getElementById("permLater");
  if(permLater) permLater.addEventListener("click",function(){
    try{ sessionStorage.setItem("painel_perm_depois","1"); }catch(e){}
    document.getElementById("permOverlay").classList.remove("open");
  });
  var permActivate=document.getElementById("permActivate");
  if(permActivate) permActivate.addEventListener("click",async function(){
    var hint=document.getElementById("permHint");
    try{ if(navigator.storage && navigator.storage.persist) await navigator.storage.persist(); }catch(e){}
    if("Notification" in window && Notification.permission==="default"){
      var p=await Notification.requestPermission();
      if(p==="granted"){ localStorage.setItem("painel_notif","1"); atualizarStatusNotif(); somAviso(); garantirPush(); }
    } else if("Notification" in window && Notification.permission==="granted"){
      localStorage.setItem("painel_notif","1"); atualizarStatusNotif(); garantirPush();
    }
    if(instalado()) localStorage.setItem("painel_bg_ok","1");
    if("Notification" in window && Notification.permission==="denied"){
      if(hint){ hint.hidden=false; hint.textContent="As notificações estão bloqueadas e o painel não consegue liberar daqui: Configurações do aparelho › Aplicativos › ELMA › Notificações › Permitir. Depois volte aqui."; }
      return;
    }
    document.getElementById("permOverlay").classList.remove("open");
    toast(notifAtiva()?"Permissões ativadas neste aparelho.":"Confira as instruções e ative nas configurações do aparelho.");
  });
  document.addEventListener("visibilitychange",function(){
    if(document.visibilityState==="visible" && meuEmail){
      /* Voltou ao app com a conversa aberta: a notificação dela some. */
      var appEl=document.getElementById("app");
      if(appEl && appEl.classList.contains("chat-open") && typeof state!=="undefined")
        limparNotificacaoConversa(state.selectedId);
      checarPermissoes(); cicloRapido();
    }
  });
  /* Aviso instantâneo: WAHA chama a Edge Function elma-waha-webhook a
     cada mensagem, ela grava no banco e o Realtime avisa o painel.
     A sincronização periódica vira só rede de segurança (3 min),
     para cobrir webhook perdido — sem ficar consultando. */
  async function cicloRapido(){
    if(!meuEmail || atualizando) return;
    var campo=document.getElementById("composerInput");
    if(campo && campo.value.trim()) return;
    atualizando=true;
    try{
      await comTimeout(client.functions.invoke("elma-waha-sync",{body:{modo:"rapido"}}),30000,"waha");
      await carregar(true);
    }catch(e){} finally{ atualizando=false; if(realtimePendente){ realtimePendente=false; agendarRecarga(); } }
  }
  setInterval(cicloRapido,180000);
  /* Realtime aplicado direto na tela: a conversa sobe ao topo assim
     que o evento entra, sem esperar a recarga completa (120 chamados
     + 800 mensagens) só para reordenar. A recarga continua logo
     depois como reconciliação (status fino, leituras, agenda). */
  function conversaRealtime(canal, chatId){
    var id=(canal||"elma")+"|"+chatId;
    return conversations.filter(function(c){return c.id===id;})[0]||null;
  }
  function reordenarERenderizarRealtime(){
    if(typeof ordenarConversasPorAtividade==="function")
      conversations=ordenarConversasPorAtividade(conversations);
    renderAll(true);
  }
  function aplicarRealtimeChamado(payload){
    var r=payload&&payload.new;
    if(!carregado||!r||!r.chat_id) return false;
    var c=conversaRealtime(r.canal,r.chat_id);
    if(!c) return false; /* conversa nova: a recarga monta inteira */
    if(r.ultima_em&&c.ultimaEm&&String(r.ultima_em)<String(c.ultimaEm)) return true;
    if(r.nome&&!/^[+\d\s()-]+$/.test(r.nome)) c.name=r.nome;
    if(r.telefone){ c.phone=r.telefone; c.business=r.telefone; }
    if(r.setor) c.sector=r.setor;
    if(r.assunto!=null) c.subject=r.assunto||"";
    c.owner=r.assumido_por||r.responsavel||c.owner;
    c.resolvidaAte=r.resolvida_ate||""; c.reabertaAte=r.reaberta_ate||"";
    if(r.ultima_em){
      c.ultimaEm=r.ultima_em; c.time=dataLista(r.ultima_em);
      c._realtimeChamadoEm=r.ultima_em;
    }
    if(r.ultima_mensagem!=null){
      var pv=String(r.ultima_mensagem||"").replace(/[*_~]/g,"");
      if(pv) c.preview=pv;
    }
    if(r.nao_lidas!=null) c.unread=r.nao_lidas||0;
    c.status=c.canal==="rh"
      ? (r.status==="waiting"?"waiting":"answered")
      : r.assumido_email
      ? (String(r.assumido_email).toLowerCase()===meuEmail?"human-me":"human-other")
      : (r.status==="human"?"human-other":(r.status||c.status));
    reordenarERenderizarRealtime();
    badgeAviso();
    return true;
  }
  function aplicarRealtimeMensagem(payload){
    var r=payload&&payload.new;
    if(!carregado||!r||!r.chat_id||!r.id) return false;
    var c=conversaRealtime(r.canal,r.chat_id);
    if(!c) return false;
    var texto=String(r.texto||"").replace(/^\*[^*]+:\*\s*/,"");
    var envio=r.ack>=3?"read":r.ack===2?"delivered":r.ack===1?"sent":"delivered";
    var existente=(c.messages||[]).filter(function(m){return m.msgId===r.id;})[0];
    if(!existente){
      /* Confirma a otimista equivalente em vez de duplicar o balão. */
      existente=(c.messages||[]).filter(function(m){
        if(!m.otimista||m.from!=="human"||r.de!=="human") return false;
        var perto=Math.abs(Date.parse(m.sentAt)-Date.parse(r.enviada_em))<10*60*1000;
        if(!perto) return false;
        if(r.midia_tipo) return !!m.mediaTipo||/^\[(áudio|foto|vídeo|figurinha|documento)/.test(m.text||"");
        return String(m.text||"")===texto;
      })[0];
      if(existente){
        existente.msgId=r.id; existente.envio=envio; existente.otimista=false;
        if(r.autor) existente.author=r.autor;
        if(r.midia_tipo) existente.mediaTipo=r.midia_tipo;
        if(r.midia_arquivo) existente.mediaArquivo=r.midia_arquivo;
      }
    } else {
      existente.envio=envio;
      if(existente.from!=="human"&&r.de) existente.from=r.de;
      if(r.autor&&existente.from==="human") existente.author=r.autor;
      if(r.midia_arquivo) existente.mediaArquivo=r.midia_arquivo;
    }
    var nova=!existente;
    if(nova){
      c.messages.push({ msgId:r.id, from:r.de, author:r.autor, text:texto,
        envio:envio, time:hora(r.enviada_em), sentAt:r.enviada_em,
        canal:r.canal||"elma", mediaTipo:r.midia_tipo||"",
        mediaArquivo:r.midia_arquivo||"" });
      c.messages.sort(function(a,b){
        return String(a.sentAt||"").localeCompare(String(b.sentAt||""));
      });
    }
    var ehUltima=!c.ultimaEm||String(r.enviada_em)>=String(c.ultimaEm);
    if(ehUltima){
      c.ultimaEm=r.enviada_em; c.time=dataLista(r.enviada_em);
      var pv=texto;
      if(r.midia_tipo&&(!pv||/^\[mídia\]$/.test(pv))) pv=rotuloMidia(r.midia_tipo);
      if(r.de!=="client") pv=(c.canal==="rh"?"RH: ":"ELMA: ")+
        (r.autor&&String(r.texto||"").indexOf("*"+r.autor+":*")===0?r.autor+": ":"")+pv;
      if(pv) c.preview=pv;
      /* O evento do chamado (absoluto) e o da mensagem não dobram
         não lidas/status: quem já aplicou o chamado manda. */
      if(c._realtimeChamadoEm!==r.enviada_em){
        var aberta=state.selectedId===c.id&&
          document.getElementById("app")&&
          document.getElementById("app").classList.contains("chat-open");
        if(r.de==="client"){
          if(aberta){ c.unread=0; if(typeof marcarLidaPersistente==="function") marcarLidaPersistente(c); }
          else if(nova) c.unread=(c.unread||0)+1;
          if(c.canal==="rh") c.status="waiting";
          else if(c.status!=="human-me"&&c.status!=="human-other") c.status="unanswered";
        } else {
          c.unread=0;
          if(c.canal==="rh") c.status="answered";
          else if(r.de==="human") c.status="human-me";
          else if(c.status!=="human-me"&&c.status!=="human-other") c.status="bot";
        }
      }
    }
    reordenarERenderizarRealtime();
    detectarNovidades();
    return true;
  }
  /* Realtime: evento durante uma sincronização NÃO é descartado
     (era a demora mesmo com app aberto) — recarrega logo depois. */
  var realtimeTimer=null, realtimePendente=false;
  function agendarRecarga(){
    clearTimeout(realtimeTimer);
    realtimeTimer=setTimeout(function(){
      if(!meuEmail) return;
      if(atualizando){ realtimePendente=true; return; }
      carregar(true).catch(function(){});
    },50);
  }
  try{
    client.channel("painel-elma-fila")
      .on("postgres_changes",{event:"*",schema:"public",table:"elma_chamados"},function(p){
        aplicarRealtimeChamado(p); agendarRecarga();
      })
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"elma_mensagens"},function(p){
        aplicarRealtimeMensagem(p); agendarRecarga();
      })
      .subscribe();
  }catch(e){}

  /* Salva as configurações (etapa 1) sempre que a administração muda algo. */
  async function salvarConfig() {
    if (!carregado) return;
    await client.from("elma_setores").upsert(SECTORS.map(function (nome, i) {
      return { nome: nome, cor: SECTOR_COLORS[nome] || "#159947", ordem: i + 1, ativo: true,
               updated_at: new Date().toISOString() };
    }), { onConflict: "nome" });
    await client.from("elma_usuarios").upsert(TEAM.map(function (u) {
      return { email: u.email, primeiro_nome: u.firstName, sobrenome: u.lastName,
        whatsapp: u.whatsapp || "", setores: u.sectors || [], papel: u.role,
        ativo: u.active !== false, origem: u.origin || "nova",
        updated_at: new Date().toISOString() };
    }), { onConflict: "email" });
    await client.from("elma_config").upsert([
      { chave: "mensagem_encerramento", valor: closingMessage },
      { chave: "retorno_automatico_minutos", valor: autoReturnMinutes },
    ], { onConflict: "chave" });
    await client.from("elma_respostas_rapidas").delete().neq("texto", "__nunca__");
    if (QUICK.length) await client.from("elma_respostas_rapidas").insert(
      QUICK.map(function (texto, i) { return { texto: texto, ordem: i + 1 }; }));
    await client.from("elma_direcionamento").delete().neq("palavras", "__nunca__");
    if (routingRules.length) await client.from("elma_direcionamento").insert(
      routingRules.map(function (r, i) { return { palavras: r.keyword, setor: r.sector, ordem: i + 1 }; }));
    /* Cadastros aprovados/recusados saem da lista de pendentes. */
    var pendentes = pendingUsers.map(function (u) { return u.email; });
    var { data: abertos } = await client.from("elma_cadastros")
      .select("id,email").eq("status", "pendente");
    for (var c of abertos || []) {
      if (!pendentes.includes(c.email)) {
        var aprovado = TEAM.some(function (u) { return u.email === c.email; });
        await client.from("elma_cadastros")
          .update({ status: aprovado ? "aprovado" : "recusado" }).eq("id", c.id);
      }
    }
  }
  if (typeof renderAdmin === "function") {
    var renderAdminOriginal = renderAdmin;
    renderAdmin = function () {
      renderAdminOriginal();
      clearTimeout(salvando);
      salvando = setTimeout(salvarConfig, 800);
    };
  }

  async function sincronizar() {
    esconderErroCarregamento();
    try {
      setProgresso(35, "Carregando suas conversas…");
      if (restaurarSnapshot()) concluirProgresso(); /* cache instantâneo */
      await carregar();
      concluirProgresso();
    } catch (e) {
      mostrarErroCarregamento("A fila demorou demais para carregar. Confira a internet e tente de novo, ou continue para ver o painel.");
      return;
    }
    try {
      var r = await comTimeout(client.functions.invoke("elma-waha-sync"), 30000, "waha");
      if (r.error) throw r.error;
      await carregar(true);
    } catch (e) {
      /* Sem alarde: a fila salva continua na tela e o ciclo rápido
         tenta de novo em 20s. Só avisa se não há nada para mostrar. */
      if (!conversations.length) toast("Não consegui atualizar do WAHA agora.");
    }
  }
  document.getElementById("loadingRetry").addEventListener("click", function () { sincronizar(); });
  document.getElementById("loadingContinue").addEventListener("click", function () {
    esconderErroCarregamento();
    encerrarSplash();
  });

  /* Login real (mesmo e-mail/senha já cadastrados no Evolution). */

  /* Etapa 5: só entra quem foi aprovado (elma_usuarios ativo).
     Conta do Evolution sem aprovação não vê conversa (RLS) e cai
     na tela de espera. */
  async function temAcessoPainel(email) {
    var { data } = await client.from("elma_usuarios").select("email,ativo")
      .ilike("email", email).eq("ativo", true).maybeSingle();
    return !!data;
  }
  async function barrarSemAcesso() {
    encerrarSplash();
    progressoAtual = 0;
    await client.auth.signOut().catch(function () {});
    meuEmail = "";
    document.getElementById("loginScreen").classList.add("open");
    showLoginView("waiting");
  }
  /* Aprovar/recusar cadastro (só administrador, no servidor). */
  window.painelAcesso = async function (body) {
    var r = await comTimeout(client.functions.invoke("elma-painel-acesso", { body: body }), 30000, "acesso");
    if (r.error) {
      var detalhe = "";
      try { detalhe = (await r.error.context.json()).error || ""; } catch (e) {}
      throw new Error(detalhe || "Não consegui concluir agora.");
    }
    return r.data;
  };

  document.getElementById("loginForm").addEventListener("submit", async function (e) {
    e.preventDefault(); e.stopImmediatePropagation();
    var email = document.getElementById("loginEmail").value.trim().toLowerCase();
    var senha = document.getElementById("loginPassword").value;
    var caixaErro = document.getElementById("loginError");
    if (caixaErro) caixaErro.hidden = true;
    var btn = document.getElementById("loginSubmit");
    if (btn) { btn.disabled = true; btn.textContent = "Entrando…"; }
    setProgresso(15, "Verificando sua sessão…");
    var resultado, error;
    try { resultado = await comTimeout(client.auth.signInWithPassword({ email: email, password: senha }), 15000, "login"); error = resultado.error; }
    catch (e) { error = e; }
    if (btn) { btn.disabled = false; btn.textContent = "Entrar no painel"; }
    if (error || !resultado || !resultado.data || !resultado.data.session) {
      encerrarSplash();
      progressoAtual = 0;
      var msg = (error && /invalid login credentials/i.test(error.message || ""))
        ? "Login ou senha não conferem. Confira e tente de novo."
        : "Não consegui entrar agora (" + ((error && error.message) || "sem sessão") + "). Confira a internet e tente de novo.";
      if (caixaErro) { caixaErro.textContent = msg; caixaErro.hidden = false; }
      toast(msg); return;
    }
    meuEmail = email;
    if (!(await temAcessoPainel(email))) { await barrarSemAcesso(); return; }
    document.getElementById("loginScreen").classList.remove("open");
    checarPermissoes(); garantirPush();
    await sincronizar();
  }, true);

  document.getElementById("signupForm").addEventListener("submit", async function (e) {
    e.preventDefault(); e.stopImmediatePropagation();
    var email = document.getElementById("signupEmail").value.trim().toLowerCase();
    /* Etapa 5: a conta de login nasce aqui, com a senha da pessoa.
       Sem aprovação do administrador ela não vê nenhuma conversa. */
    var senha = document.getElementById("signupPassword").value;
    var confirma = document.getElementById("signupPasswordConfirm").value;
    if (senha !== confirma) { toast("As senhas não conferem. Confira e tente de novo."); return; }
    var cadastro = await client.auth.signUp({ email: email, password: senha });
    if (cadastro.error && !/already registered|already exists/i.test(cadastro.error.message || "")) {
      toast("Não consegui criar seu login agora (" + cadastro.error.message + ").");
      return;
    }
    var { error } = await client.from("elma_cadastros").insert({
      primeiro_nome: document.getElementById("signupFirstName").value.trim(),
      sobrenome: document.getElementById("signupLastName").value.trim(),
      email: email,
      whatsapp: document.getElementById("signupWhatsapp").value.trim(),
      origem: signupOrigin(),
    });
    if (error) { toast("Não consegui registrar a solicitação agora."); return; }
    await client.auth.signOut().catch(function () {});
    showLoginView("waiting");
  }, true);

  document.getElementById("logoutBtn").addEventListener("click", async function () {
    await cancelarPush();
    await client.auth.signOut();
  }, true);

  /* Etapa 3: assumir/responder/encerrar via Edge Function (autenticado).
     A trava de teste fica no servidor: número não liberado não recebe. */
  window.painelAcao = async function (action, conversa, texto, replyTo) {
    var chatId = conversa.id.split("|").slice(1).join("|");
    var r = await comTimeout(client.functions.invoke("elma-waha-sync", {
      body: { action: action, canal: conversa.canal, chat_id: chatId, texto: texto || "", reply_to: replyTo || null },
    }), 45000, "acao");
    if (r.error) {
      var detalhe = "";
      try { detalhe = (await r.error.context.json()).error || ""; } catch (e) {}
      throw new Error(detalhe || "Não consegui concluir agora. Nada foi enviado.");
    }
    if (!r.data || r.data.ok !== true) throw new Error("O servidor não confirmou o envio. Nada foi enviado.");
    return r.data;
  };
  window.painelMidiaEnviar = async function (conversa, blob, filename, caption, replyTo) {
    var buf = await blob.arrayBuffer();
    var bytes = new Uint8Array(buf), bin = "";
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    var chatId = conversa.id.split("|").slice(1).join("|");
    var r = await comTimeout(client.functions.invoke("elma-waha-sync", {
      body: { action: "send_media", canal: conversa.canal, chat_id: chatId,
        data: btoa(bin), mimetype: blob.type || "application/octet-stream",
        filename: filename || "arquivo", caption: caption || "", reply_to: replyTo || null },
    }), 90000, "midia");
    if (r.error) {
      var detalhe = "";
      try { detalhe = (await r.error.context.json()).error || ""; } catch (e) {}
      throw new Error(detalhe || "Não consegui enviar a mídia. Nada foi enviado.");
    }
    if (!r.data || r.data.ok !== true) throw new Error("O servidor não confirmou o envio da mídia. Nada foi enviado.");
    return r.data;
  };
  window.painelLeitura = function (conversa, naoLida) {
    if (!meuEmail) return Promise.resolve();
    var chatId = conversa.id.split("|").slice(1).join("|");
    return client.from("elma_leituras").upsert({
      email: meuEmail, canal: conversa.canal, chat_id: chatId,
      nao_lida_manual: !!naoLida,
      lida_ate: naoLida ? null : (conversa.ultimaEm || new Date().toISOString()),
      updated_at: new Date().toISOString(),
    }, { onConflict: "email,canal,chat_id" }).then(function () {}, function () {});
  };
  window.painelRecarregar = function () { return carregar(); };

  /* Mídia sob demanda: busca os bytes na Edge Function (autenticado)
     e mostra imagem/áudio/vídeo/documento no balão. */
  var midiaCache = {};
  var midiaFila = [];
  var midiaAtivas = 0;
  /* Toda mídia baixada fica salva NO APARELHO (IndexedDB), não no banco:
     áudio, imagem, figurinha, vídeo e documento abrem de novo sem baixar.
     Limite único total de 200 MB e janela móvel de 60 dias: todo dia
     só sai o que passou de 60 dias desde que foi baixado (nunca zera
     tudo de uma vez). Acima do limite, sai o menos usado. */
  var MIDIA_LIMITE_TOTAL = 200 * 1024 * 1024;
  var AUDIO_VALIDADE_MS = 60 * 24 * 3600 * 1000;
  var audioDbPromise = null;
  function abrirAudioDb() {
    if (!("indexedDB" in window)) return Promise.reject(new Error("sem indexedDB"));
    if (!audioDbPromise) {
      audioDbPromise = new Promise(function (resolve, reject) {
        var req = indexedDB.open("painel-elma-audios", 1);
        req.onupgradeneeded = function () {
          req.result.createObjectStore("audios", { keyPath: "chave" });
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
    }
    return audioDbPromise;
  }
  function audioTx(modo, fn) {
    return abrirAudioDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction("audios", modo);
        var req = fn(tx.objectStore("audios"));
        tx.oncomplete = function () { resolve(req ? req.result : undefined); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error); };
      });
    });
  }
  function audioCacheGet(chave) {
    return audioTx("readonly", function (st) { return st.get(chave); })
      .then(function (item) {
        if (!item || !item.blob) return null;
        if (Date.now() - (item.criado || item.acesso) > AUDIO_VALIDADE_MS) {
          audioTx("readwrite", function (st) { return st.delete(chave); }).catch(function () {});
          return null;
        }
        item.acesso = Date.now();
        audioTx("readwrite", function (st) { return st.put(item); }).catch(function () {});
        return item.blob;
      }).catch(function () { return null; });
  }
  function audioCachePut(chave, blob, categoria) {
    if (!blob || blob.size > 25 * 1024 * 1024) return Promise.resolve();
    var agora = Date.now();
    var item = { chave: chave, blob: blob, bytes: blob.size, acesso: agora,
      criado: agora, categoria: categoria || "audio" };
    return audioTx("readwrite", function (st) { return st.put(item); })
      .then(function () { return audioCachePodar(); })
      .catch(function () {});
  }
  function audioCachePodar() {
    return audioTx("readonly", function (st) { return st.getAll(); })
      .then(function (itens) {
        var agora = Date.now();
        var apagar = [];
        /* Janela móvel: apaga só o que passou de 60 dias desde o
           download — a cada dia sai o dia mais antigo, sem zerar. */
        var lista = (itens || []).filter(function (i) {
          if (agora - (i.criado || i.acesso) > AUDIO_VALIDADE_MS) { apagar.push(i.chave); return false; }
          return true;
        }).sort(function (a, b) { return a.acesso - b.acesso; });
        var total = lista.reduce(function (s, i) { return s + (i.bytes || 0); }, 0);
        while (lista.length && total > MIDIA_LIMITE_TOTAL) {
          var velho = lista.shift();
          apagar.push(velho.chave);
          total -= velho.bytes || 0;
        }
        if (!apagar.length) return;
        return audioTx("readwrite", function (st) {
          apagar.forEach(function (k) { st.delete(k); });
          return null;
        });
      }).catch(function () {});
  }
  window.painelAudioCacheLimpar = function () {
    Object.keys(midiaCache).forEach(function (k) {
      if (k.indexOf("|") > -1) { try { URL.revokeObjectURL(midiaCache[k]); } catch (e) {} delete midiaCache[k]; }
    });
    return audioTx("readwrite", function (st) { return st.clear(); }).catch(function () {});
  };
  audioCachePodar();
  window.painelAudioCacheInfo = function () {
    return audioCachePodar().then(function () {
    return audioTx("readonly", function (st) { return st.getAll(); })
      .then(function (itens) {
        itens = itens || [];
        return { itens: itens.length,
          bytes: itens.reduce(function (s, i) { return s + (i.bytes || 0); }, 0),
          limiteBytes: MIDIA_LIMITE_TOTAL };
      }).catch(function () { return { itens: 0, bytes: 0, limiteBytes: MIDIA_LIMITE_TOTAL }; });
    });
  };
  /* Configurações > Armazenamento: ver cache/dados, proteção
     persistente e limpeza manual, tudo neste aparelho. */
  (function () {
    var btn = document.getElementById("storageBtn");
    var box = document.getElementById("storageBox");
    if (!btn || !box) return;
    function fmt(n) {
      if (!n) return "0 KB";
      if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + " KB";
      return (n / 1048576).toFixed(1).replace(".", ",") + " MB";
    }
    function msg(t) { var el = document.getElementById("stMsg"); if (el) el.textContent = t; }
    function tamanhoCacheApp() {
      if (!("caches" in window)) return Promise.resolve(0);
      return caches.keys().then(function (nomes) {
        return Promise.all(nomes.map(function (nome) {
          return caches.open(nome).then(function (c) { return c.keys(); }).then(function (reqs) {
            return Promise.all(reqs.map(function (r) {
              return caches.match(r).then(function (resp) {
                return resp ? resp.clone().blob().then(function (b) { return b.size; }) : 0;
              }).catch(function () { return 0; });
            })).then(function (tam) { return tam.reduce(function (a, b) { return a + b; }, 0); });
          });
        })).then(function (tam) { return tam.reduce(function (a, b) { return a + b; }, 0); });
      }).catch(function () { return 0; });
    }
    function atualizar() {
      var dados = 0;
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          dados += (k.length + (localStorage.getItem(k) || "").length) * 2;
        }
      } catch (e) {}
      document.getElementById("stDados").textContent = fmt(dados);
      window.painelAudioCacheInfo().then(function (info) {
        document.getElementById("stAudios").textContent = fmt(info.bytes) + " / 200 MB";
        document.getElementById("storageStatus").textContent =
          "Mídia: " + fmt(info.bytes) + " de 200 MB · mantém os últimos 60 dias";
      });
      tamanhoCacheApp().then(function (n) {
        document.getElementById("stCache").textContent = fmt(n);
      });
      if (navigator.storage && navigator.storage.persisted) {
        navigator.storage.persisted().then(function (ok) {
          document.getElementById("stPersist").textContent = ok ? "Ativada" : "Não garantida";
          document.getElementById("stPersistBtn").hidden = !!ok;
        }).catch(function () {});
      } else {
        document.getElementById("stPersist").textContent = "Não suportada";
      }
    }
    btn.addEventListener("click", function () {
      box.hidden = !box.hidden;
      btn.setAttribute("aria-expanded", box.hidden ? "false" : "true");
      if (!box.hidden) atualizar();
    });
    document.getElementById("stPersistBtn").addEventListener("click", function () {
      if (!(navigator.storage && navigator.storage.persist)) { msg("Este aparelho não suporta a proteção."); return; }
      navigator.storage.persist().then(function (ok) {
        msg(ok ? "Proteção ativada: o Android não apaga o cache por falta de espaço."
               : "O Android não concedeu a proteção agora; o cache continua, mas pode ser apagado se faltar espaço.");
        atualizar();
      }).catch(function () { msg("Não consegui ativar a proteção agora."); });
    });
    var pendente = null;
    function confirmar(titulo, texto, acao) {
      pendente = acao;
      document.getElementById("stModalTitle").textContent = titulo;
      document.getElementById("stModalText").textContent = texto;
      document.getElementById("stOverlay").classList.add("open");
    }
    document.getElementById("stModalCancel").addEventListener("click", function () {
      pendente = null;
      document.getElementById("stOverlay").classList.remove("open");
    });
    document.getElementById("stModalConfirm").addEventListener("click", function () {
      document.getElementById("stOverlay").classList.remove("open");
      if (pendente) { var a = pendente; pendente = null; a(); }
    });
    document.getElementById("stClearAudios").addEventListener("click", function () {
      confirmar("Apagar a mídia salva?",
        "Apaga deste aparelho os áudios, imagens, figurinhas, vídeos e documentos já baixados. Nada some do WhatsApp nem do servidor: ao abrir a conversa, baixa de novo. Sessão e conversas continuam.",
        function () {
          window.painelAudioCacheLimpar().then(function () {
            msg("Mídia apagada deste aparelho. Ao abrir uma conversa, baixa de novo.");
            atualizar();
          });
        });
    });
    document.getElementById("stClearCache").addEventListener("click", function () {
      confirmar("Limpar o cache do app?",
        "Apaga só os arquivos da tela guardados pra abrir rápido. Na próxima abertura o app baixa de novo e pode demorar um pouco mais. Mídia salva, sessão e conversas continuam.",
        function () {
          var apagar = ("caches" in window)
            ? caches.keys().then(function (nomes) {
                return Promise.all(nomes.map(function (n) { return caches.delete(n); }));
              })
            : Promise.resolve();
          apagar.then(function () {
            msg("Cache do app limpo. Sessão e mídia salva continuam.");
            atualizar();
          }).catch(function () { msg("Não consegui limpar o cache agora."); });
        });
    });
  })();
  function buscarMidia(canal, arquivo, tentativa) {
    return client.auth.getSession().then(function (r) {
      var sess = r.data.session;
      var ctrl = ("AbortController" in window) ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 60000) : null;
      return fetch(SUPABASE_URL + "/functions/v1/elma-waha-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json",
          "Authorization": "Bearer " + (sess ? sess.access_token : SUPABASE_KEY),
          "apikey": SUPABASE_KEY },
        body: JSON.stringify({ action: "media", canal: canal, arquivo: arquivo }),
        signal: ctrl ? ctrl.signal : undefined,
      }).then(function (resp) {
        if (timer) clearTimeout(timer);
        if (resp.status === 401 && tentativa < 3) {
          /* Sessão vencida no app instalado: renova e tenta de novo. */
          return client.auth.refreshSession().then(function () {
            return buscarMidia(canal, arquivo, tentativa + 1);
          });
        }
        if (!resp.ok) throw new Error("midia " + resp.status);
        return resp.blob();
      });
    }).catch(function (e) {
      if (tentativa < 3) {
        return new Promise(function (res) { setTimeout(res, 1000 * tentativa); })
          .then(function () { return buscarMidia(canal, arquivo, tentativa + 1); });
      }
      throw e;
    });
  }
  function processarFilaMidia() {
    while (midiaAtivas < 3 && midiaFila.length) {
      var item = midiaFila.shift();
      midiaAtivas++;
      item().then(function () { midiaAtivas--; processarFilaMidia(); });
    }
  }
  window.carregarMidiasPainel = function () {
    document.querySelectorAll("[data-media-arquivo]:not([data-media-ok])").forEach(function (el) {
      el.setAttribute("data-media-ok", "1");
      var canal = el.getAttribute("data-media-canal");
      var arquivo = el.getAttribute("data-media-arquivo");
      var tipo = (el.getAttribute("data-media-tipo") || "").split(";")[0];
      var chave = canal + "|" + arquivo;
      if ((tipo.startsWith("video/") || (!tipo.startsWith("image/") && !tipo.startsWith("audio/"))) && !midiaCache[chave]) {
        el.removeAttribute("data-media-ok");
        el.innerHTML = '<button type="button" class="media-loading" style="background:none;border:0;color:inherit;font:inherit;cursor:pointer">' +
          (tipo.startsWith("video/") ? "▶ Toque para carregar o vídeo" : "Toque para abrir o documento") + "</button>";
        el.onclick = function () {
          el.onclick = null;
          el.innerHTML = '<span class="media-loading">Carregando mídia…</span>';
          el.setAttribute("data-media-forcar", "1");
          window.carregarMidiasPainel();
        };
        if (!el.getAttribute("data-media-forcar")) return;
      }
      midiaFila.push(function () {
        var ehAudio = tipo.startsWith("audio/");
        var categoria = tipo.split("/")[0] || "midia";
        var promessa = midiaCache[chave]
          ? Promise.resolve(midiaCache[chave])
          : (categoria ? audioCacheGet(chave) : Promise.resolve(null)).then(function (salvo) {
              if (salvo) {
                midiaCache[chave] = URL.createObjectURL(salvo);
                return midiaCache[chave];
              }
              return buscarMidia(canal, arquivo, 1).then(function (blob) {
                if (categoria) audioCachePut(chave, blob, categoria);
                midiaCache[chave] = URL.createObjectURL(blob);
                return midiaCache[chave];
              });
            });
        return promessa.then(function (url) {
          if (tipo.startsWith("image/")) el.innerHTML = '<a href="' + url + '" target="_blank" rel="noopener"><img src="' + url + '" alt="Imagem da conversa"></a>';
          else if (tipo.startsWith("audio/")) el.innerHTML = '<audio controls src="' + url + '"></audio>';
          else if (tipo.startsWith("video/")) el.innerHTML = '<video controls src="' + url + '"></video>';
          else el.innerHTML = '<a href="' + url + '" target="_blank" rel="noopener">Abrir documento</a>';
          /* Mídia muda a altura da conversa: se estava no fim, continua no fim. */
          var midiaEl = el.querySelector("img,video,audio");
          if (midiaEl) {
            midiaEl.addEventListener("load", function () { if (window.painelMidiaCarregou) window.painelMidiaCarregou(); });
            midiaEl.addEventListener("loadedmetadata", function () { if (window.painelMidiaCarregou) window.painelMidiaCarregou(); });
          }
          if (window.painelMidiaCarregou) window.painelMidiaCarregou();
        }).catch(function () {
          el.removeAttribute("data-media-ok");
          el.innerHTML = '<span class="media-loading">[mídia não carregou — toque para tentar de novo]</span>';
          el.onclick = function () { el.innerHTML = '<span class="media-loading">Carregando mídia…</span>'; window.carregarMidiasPainel(); };
        });
      });
    });
    processarFilaMidia();
  };

  /* Sessão já aberta entra direto e atualiza a fila. */
  setProgresso(15, "Verificando sua sessão…");
  Promise.resolve(ehRetornoRecuperacao).then(function (eraRecuperacao) {
    if (eraRecuperacao) return null;
    return comTimeout(client.auth.getSession(), 8000, "sessao");
  }).then(async function (r) {
    if (!r) return;
    if (!r.data.session) { encerrarSplash(); return; }
    meuEmail = (r.data.session.user.email || "").toLowerCase();
    if (!(await temAcessoPainel(meuEmail))) { await barrarSemAcesso(); return; }
    document.getElementById("loginScreen").classList.remove("open");
    checarPermissoes(); garantirPush();
    await sincronizar();
  }).catch(function () {
    mostrarErroCarregamento("Não consegui verificar sua sessão. Confira a internet e tente de novo, ou continue para a tela de login.");
    document.getElementById("loadingContinue").onclick = function () {
      esconderErroCarregamento();
      encerrarSplash();
      document.getElementById("loginScreen").classList.add("open");
    };
  });
  /* Trava de segurança: splash nunca fica mais de 25s sem saída. */
  setTimeout(function () {
    var ov = document.getElementById("loadingOverlay");
    var box = document.getElementById("loadingError");
    if (ov && !ov.hidden && box && box.hidden) {
      mostrarErroCarregamento("O carregamento está demorando mais que o normal. Tente de novo ou continue para ver o painel.");
    }
  }, 25000);
  /* Esqueci minha senha: clique, envio e retorno do e-mail.
     Registrado aqui, em captura, para funcionar mesmo se o script
     da página (protótipo) falhar ou estiver em cache antigo. */
  var recuperacaoAtiva = false;
  function erroLogin(id, msg) {
    var caixa = document.getElementById(id);
    if (caixa) { caixa.textContent = msg || ""; caixa.hidden = !msg; }
    if (msg) toast(msg);
  }
  var forgotLink = document.getElementById("forgotLink");
  if (forgotLink) forgotLink.addEventListener("click", function (e) {
    e.preventDefault(); e.stopImmediatePropagation();
    document.getElementById("forgotEmail").value =
      document.getElementById("loginEmail").value.trim();
    erroLogin("forgotError", "");
    document.getElementById("loginScreen").classList.add("open");
    showLoginView("forgot");
    setTimeout(function () { document.getElementById("forgotEmail").focus(); }, 50);
  }, true);

  var forgot = document.getElementById("forgotForm");
  if (forgot) forgot.addEventListener("submit", async function (e) {
    e.preventDefault(); e.stopImmediatePropagation();
    var email = document.getElementById("forgotEmail").value.trim().toLowerCase();
    var btn = document.getElementById("forgotSubmit");
    erroLogin("forgotError", "");
    if (!email) { erroLogin("forgotError", "Informe seu e-mail para receber o link."); return; }
    if (btn) { btn.disabled = true; btn.textContent = "Enviando link…"; }
    try {
      var r = await comTimeout(client.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + window.location.pathname
      }), 20000, "redefinicao");
      if (r.error) throw r.error;
      document.getElementById("forgotSentEmail").textContent = email;
      showLoginView("sent");
      toast("Link de redefinição enviado para " + email + ".");
    } catch (err) {
      var detalhe = (err && err.message) || "";
      erroLogin("forgotError", /rate|limit|seconds/i.test(detalhe)
        ? "Muitos pedidos em pouco tempo. Aguarde um minuto e tente de novo."
        : "Não consegui enviar o e-mail agora" + (detalhe ? " (" + detalhe + ")" : "") + ". Confira a internet e tente de novo.");
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Enviar link de redefinição"; }
    }
  }, true);

  var resetForm = document.getElementById("resetForm");
  if (resetForm) resetForm.addEventListener("submit", async function (e) {
    e.preventDefault(); e.stopImmediatePropagation();
    var senha = document.getElementById("resetPassword").value;
    var confirma = document.getElementById("resetPasswordConfirm").value;
    var btn = document.getElementById("resetSubmit");
    erroLogin("resetError", "");
    if (senha.length < 6) { erroLogin("resetError", "A nova senha precisa ter pelo menos 6 caracteres."); return; }
    if (senha !== confirma) { erroLogin("resetError", "As senhas não coincidem. Confira e tente de novo."); return; }
    if (btn) { btn.disabled = true; btn.textContent = "Salvando nova senha…"; }
    try {
      var r = await comTimeout(client.auth.updateUser({ password: senha }), 20000, "nova-senha");
      if (r.error) throw r.error;
      await client.auth.signOut();
      recuperacaoAtiva = false;
      document.getElementById("resetPassword").value = "";
      document.getElementById("resetPasswordConfirm").value = "";
      history.replaceState(null, "", window.location.pathname);
      showLoginView("main"); showLoginTab(false);
      document.getElementById("loginSuccess").hidden = false;
      document.getElementById("loginScreen").classList.add("open");
      toast("Senha redefinida. Entre com a nova senha.");
    } catch (err) {
      erroLogin("resetError", "Não consegui salvar a nova senha" +
        ((err && err.message) ? " (" + err.message + ")" : "") +
        ". Se o link expirou, volte e peça um novo.");
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Salvar nova senha e voltar ao login"; }
    }
  }, true);

  /* Retorno do link do e-mail: #access_token=...&type=recovery
     (ou ?code=... no fluxo PKCE). Abre direto em "Criar nova senha". */
  async function tratarRetornoRecuperacao() {
    var hash = new URLSearchParams((window.location.hash || "").replace(/^#/, ""));
    var query = new URLSearchParams(window.location.search || "");
    if (!hash.get("type") && !query.get("code") && !hash.get("error_description") && urlRecuperacaoCapturada) {
      try {
        var capturada = new URL(urlRecuperacaoCapturada);
        hash = new URLSearchParams((capturada.hash || "").replace(/^#/, ""));
        query = new URLSearchParams(capturada.search || "");
      } catch (e) {}
    }
    try { sessionStorage.removeItem("painel_recovery_url"); } catch (e) {}
    var tipo = hash.get("type") || query.get("type");
    var erro = hash.get("error_description") || query.get("error_description");
    if (erro) {
      encerrarSplash();
      document.getElementById("loginScreen").classList.add("open");
      showLoginView("main"); showLoginTab(false);
      erroLogin("loginError", "O link de redefinição expirou ou já foi usado. Toque em “Esqueci minha senha” para pedir outro.");
      history.replaceState(null, "", window.location.pathname);
      return true;
    }
    if (tipo !== "recovery" && !query.get("code")) return false;
    recuperacaoAtiva = true;
    try {
      var r;
      if (query.get("code")) {
        r = await comTimeout(client.auth.exchangeCodeForSession(query.get("code")), 20000, "recuperacao");
      } else {
        r = await comTimeout(client.auth.setSession({
          access_token: hash.get("access_token"),
          refresh_token: hash.get("refresh_token")
        }), 20000, "recuperacao");
      }
      if (r.error || !r.data.session) throw (r.error || new Error("sem sessão de recuperação"));
      encerrarSplash();
      history.replaceState(null, "", window.location.pathname);
      document.getElementById("loginScreen").classList.add("open");
      showLoginView("reset");
      setTimeout(function () { document.getElementById("resetPassword").focus(); }, 50);
    } catch (err) {
      recuperacaoAtiva = false;
      encerrarSplash();
      document.getElementById("loginScreen").classList.add("open");
      showLoginView("main"); showLoginTab(false);
      erroLogin("loginError", "O link de redefinição expirou ou já foi usado. Toque em “Esqueci minha senha” para pedir outro.");
      history.replaceState(null, "", window.location.pathname);
    }
    return true;
  }
  window.__painelRecuperacao = tratarRetornoRecuperacao();
})();
