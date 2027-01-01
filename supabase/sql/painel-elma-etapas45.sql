-- Painel ELMA — etapas 4 e 5 (31/12/2026)
-- Projeto EVOLUÇÃO ANUAL (vawrdqreibhlfsfvxbpv). NÃO aplicar no RH PRIME.
-- Etapa 4: ELMA lê configurações do painel (direcionamento, setores
--   ativos, pedir nome na abertura). Começa em modo 'teste': só números
--   em etapa4_teste_numeros. Virar 'producao' é decisão do Daniel.
-- Etapa 5: login real — só quem está em elma_usuarios (aprovado pelo
--   administrador, com setor/papel) lê conversas, e só do seu setor.

insert into public.elma_config (chave, valor) values
  ('etapa4_modo', '"teste"'::jsonb),
  ('etapa4_teste_numeros', '["557381941146","5573981941146"]'::jsonb),
  ('pedir_nome_abertura', 'true'::jsonb)
on conflict (chave) do nothing;

-- Nome confirmado do contato: dito pelo próprio cliente na abertura
-- (fonte 'abertura') ou nome de contato salvo na agenda. Pushname
-- nunca entra aqui.
create table if not exists public.elma_contatos_nome (
  telefone text primary key,
  nome text not null default '',
  fonte text not null default 'abertura',
  recusou_em timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.elma_contatos_nome enable row level security;

create or replace function public.elma_painel_cfg(p_chave text)
returns jsonb language sql stable security definer set search_path = public as $$
  select valor from public.elma_config where chave = p_chave;
$$;

create or replace function public.elma_etapa4_aplica(p_telefone text)
returns boolean language sql stable security definer set search_path = public as $$
  select case coalesce(public.elma_painel_cfg('etapa4_modo') #>> '{}', 'teste')
    when 'producao' then true
    when 'teste' then exists (
      select 1 from jsonb_array_elements_text(
        coalesce(public.elma_painel_cfg('etapa4_teste_numeros'), '[]'::jsonb)) n
      where public.elma_phone_key(n) = public.elma_phone_key(coalesce(p_telefone,'')))
    else false end;
$$;

create or replace function public.elma_nome_confirmado(p_telefone text)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select nullif(trim(nome),'') from public.elma_contatos_nome
      where telefone = public.elma_phone_key(coalesce(p_telefone,''))),
    (select nullif(trim(nome),'') from public.elma_chamados
      where canal = 'elma'
        and public.elma_phone_key(telefone) = public.elma_phone_key(coalesce(p_telefone,''))
        and trim(nome) !~ '^[0-9+() .-]+$'
      order by ultima_em desc nulls last limit 1));
$$;

-- Direcionamento do painel: palavra da regra contida no texto
-- (sem acento/caixa), só setor ativo, na ordem das regras.
create or replace function public.elma_direcionar_texto(p_texto text)
returns text language sql stable security definer set search_path = public as $$
  select d.setor
  from public.elma_direcionamento d
  join public.elma_setores s on s.nome = d.setor and s.ativo
  cross join lateral unnest(string_to_array(d.palavras, ',')) palavra
  where trim(palavra) <> ''
    and translate(lower(coalesce(p_texto,'')),
          'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')
        like '%' || translate(lower(trim(palavra)),
          'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') || '%'
  order by d.ordem, length(trim(palavra)) desc
  limit 1;
$$;

create or replace function public.elma_setor_team(p_setor text)
returns text language sql immutable set search_path = pg_catalog as $$
  select case translate(lower(coalesce(p_setor,'')),
      'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')
    when 'rh' then 'RH' when 'comercial' then 'COMERCIAL'
    when 'logistica' then 'LOGISTICA' when 'financeiro' then 'FINANCEIRO'
    else null end;
$$;

create or replace function public.elma_menu_equipes()
returns text language sql stable security definer set search_path = public as $$
  select E'📞 *Falar com uma equipe*\n\n' ||
    string_agg('*' || rn || '* - ' || nome, E'\n' order by rn) ||
    E'\n\nResponda com o número da opção.'
  from (select nome, row_number() over (order by ordem, nome) rn
        from public.elma_setores where ativo) s;
$$;

-- Nome confirmado aparece no painel onde só havia número.
create or replace function public.elma_contato_nome_aplicar()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if trim(new.nome) <> '' then
    update public.elma_chamados set nome = new.nome
    where public.elma_phone_key(telefone) = new.telefone
      and (trim(nome) = '' or trim(nome) ~ '^[0-9+() .-]+$');
  end if;
  return new;
end $$;
drop trigger if exists elma_contatos_nome_aplicar on public.elma_contatos_nome;
create trigger elma_contatos_nome_aplicar
  after insert or update of nome on public.elma_contatos_nome
  for each row execute function public.elma_contato_nome_aplicar();

-- ===== Etapa 5: acesso real por usuário aprovado =====
create or replace function public.elma_eh_painel()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.elma_usuarios u
    where lower(u.email) = lower(coalesce(auth.jwt() ->> 'email','')) and u.ativo);
$$;

create or replace function public.elma_pode_ver(p_canal text, p_setor text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.elma_usuarios u
    where lower(u.email) = lower(coalesce(auth.jwt() ->> 'email','')) and u.ativo
      and (u.papel = 'Administrador'
        or (p_canal = 'rh' and 'RH' = any(u.setores))
        or (p_canal = 'elma' and (p_setor is null or p_setor = any(u.setores)))));
$$;

-- Configuração: leitura só de usuário do painel; escrita só admin
-- (policy *_admin já existe).
do $$
declare t text;
begin
  foreach t in array array['elma_setores','elma_respostas_rapidas','elma_config','elma_direcionamento']
  loop
    execute format('drop policy if exists %I on public.%I', t||'_leitura', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.elma_eh_painel())', t||'_leitura', t);
  end loop;
end $$;

drop policy if exists elma_usuarios_leitura on public.elma_usuarios;
create policy elma_usuarios_leitura on public.elma_usuarios
  for select to authenticated
  using (public.elma_eh_admin()
    or lower(email) = lower(coalesce(auth.jwt() ->> 'email','')));

drop policy if exists elma_chamados_leitura on public.elma_chamados;
create policy elma_chamados_leitura on public.elma_chamados
  for select to authenticated using (public.elma_pode_ver(canal, setor));

drop policy if exists elma_mensagens_leitura on public.elma_mensagens;
create policy elma_mensagens_leitura on public.elma_mensagens
  for select to authenticated using (exists (
    select 1 from public.elma_chamados c
    where c.canal = elma_mensagens.canal and c.chat_id = elma_mensagens.chat_id
      and public.elma_pode_ver(c.canal, c.setor)));

drop policy if exists elma_eventos_leitura on public.elma_eventos;
create policy elma_eventos_leitura on public.elma_eventos
  for select to authenticated using (exists (
    select 1 from public.elma_chamados c
    where c.canal = elma_eventos.canal and c.chat_id = elma_eventos.chat_id
      and public.elma_pode_ver(c.canal, c.setor)));

drop policy if exists elma_painel_pausas_leitura on public.elma_painel_pausas;
create policy elma_painel_pausas_leitura on public.elma_painel_pausas
  for select to authenticated using (public.elma_eh_admin());

drop policy if exists elma_contatos_nome_leitura on public.elma_contatos_nome;
create policy elma_contatos_nome_leitura on public.elma_contatos_nome
  for select to authenticated using (public.elma_eh_painel());
