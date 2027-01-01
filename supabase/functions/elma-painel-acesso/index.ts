// Painel ELMA — etapa 5: login real e liberação da equipe.
// Só administrador aprova/recusa cadastro e direciona setor/papel.
// Quem se cadastra cria a conta com a própria senha (signUp no painel);
// se a conta ainda não existir, a aprovação manda convite por e-mail
// para a pessoa criar a senha. Sem aprovação, RLS não mostra conversa.
// Deploy: projeto EVOLUÇÃO ANUAL (vawrdqreibhlfsfvxbpv), não o RH PRIME.
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), {
    status, headers: { ...cors, "Content-Type": "application/json" },
  });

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
  if (userErr || !userData.user?.email) return json({ error: "não autenticado" }, 401);
  const meuEmail = userData.user.email.toLowerCase();

  const { data: eu } = await supabase.from("elma_usuarios")
    .select("*").ilike("email", meuEmail).eq("ativo", true).maybeSingle();
  if (!eu || eu.papel !== "Administrador") {
    return json({ error: "só o administrador gerencia acessos" }, 403);
  }

  const body = await req.json().catch(() => ({}));
  const action = String(body?.action ?? "");

  if (action === "aprovar" || action === "recusar") {
    const cadastroId = String(body?.cadastro_id ?? "");
    const { data: cad } = await supabase.from("elma_cadastros")
      .select("*").eq("id", cadastroId).maybeSingle();
    if (!cad) return json({ error: "solicitação não encontrada" }, 404);
    if (cad.status !== "pendente") {
      return json({ error: "solicitação já decidida" }, 409);
    }
    if (action === "recusar") {
      await supabase.from("elma_cadastros")
        .update({ status: "recusado" }).eq("id", cadastroId);
      return json({ ok: true, status: "recusado" });
    }
    const setores: string[] = Array.isArray(body?.setores)
      ? body.setores.map(String) : [];
    const papel = body?.papel === "Administrador" ? "Administrador" : "Atendente";
    if (!setores.length && papel !== "Administrador") {
      return json({ error: "direcione para um setor antes de aprovar" }, 400);
    }
    const { data: validos } = await supabase.from("elma_setores")
      .select("nome").eq("ativo", true).in("nome", setores);
    if ((validos ?? []).length !== setores.length) {
      return json({ error: "setor inválido ou desativado" }, 400);
    }
    // Conta de login: criada no cadastro (senha da pessoa) ou convite.
    let conviteEnviado = false;
    const { data: lista } = await supabase.auth.admin.listUsers({ perPage: 200 });
    const conta = (lista?.users ?? []).find(
      (u) => (u.email ?? "").toLowerCase() === cad.email.toLowerCase());
    if (conta && !conta.email_confirmed_at) {
      // Aprovação do administrador confirma a conta: a pessoa entra
      // com a senha que criou no cadastro, sem depender do e-mail.
      await supabase.auth.admin.updateUserById(conta.id, { email_confirm: true });
    }
    if (!conta) {
      const { error: invErr } = await supabase.auth.admin.inviteUserByEmail(
        cad.email,
        { redirectTo: "https://dasksz.github.io/painel-elma/" },
      );
      if (invErr) {
        return json({ error: "não consegui enviar o convite: " + invErr.message }, 502);
      }
      conviteEnviado = true;
    }
    const { error: upErr } = await supabase.from("elma_usuarios").upsert({
      email: cad.email.toLowerCase(),
      primeiro_nome: cad.primeiro_nome,
      sobrenome: cad.sobrenome ?? "",
      whatsapp: cad.whatsapp ?? "",
      setores, papel, ativo: true, origem: cad.origem ?? "nova",
      updated_at: new Date().toISOString(),
    }, { onConflict: "email" });
    if (upErr) return json({ error: upErr.message }, 500);
    await supabase.from("elma_cadastros")
      .update({ status: "aprovado" }).eq("id", cadastroId);
    return json({ ok: true, status: "aprovado", convite_enviado: conviteEnviado });
  }

  if (action === "ativo") {
    const email = String(body?.email ?? "").toLowerCase();
    const ativo = body?.ativo !== false;
    if (!email) return json({ error: "e-mail inválido" }, 400);
    if (email === meuEmail && !ativo) {
      return json({ error: "você não pode desativar o próprio acesso" }, 400);
    }
    const { data, error } = await supabase.from("elma_usuarios")
      .update({ ativo, updated_at: new Date().toISOString() })
      .ilike("email", email).select("email").maybeSingle();
    if (error || !data) return json({ error: "usuário não encontrado" }, 404);
    return json({ ok: true, email, ativo });
  }

  return json({ error: "ação inválida" }, 400);
});
