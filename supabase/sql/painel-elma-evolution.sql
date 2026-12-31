-- Painel de Atendimento ELMA — etapas 1 e 2 (31/12/2026)
-- ATENÇÃO: este script é do projeto EVOLUÇÃO ANUAL (vawrdqreibhlfsfvxbpv),
-- NÃO do RH PRIME. Não aplicar no banco do RH.
-- Etapa 1: configurações do painel salvas no banco.
-- Etapa 2: chamados lidos do WAHA (somente leitura) pela Edge Function
--          elma-waha-sync. A ELMA/n8n ainda NÃO lê estas tabelas.

create table if not exists public.elma_setores (
  nome text primary key,
  cor text not null default '#159947',
  ordem int not null default 0,
  ativo boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.elma_usuarios (
  email text primary key,
  primeiro_nome text not null,
  sobrenome text not null default '',
  whatsapp text not null default '',
  setores text[] not null default '{}',
  papel text not null default 'Atendente' check (papel in ('Administrador','Atendente')),
  ativo boolean not null default true,
  origem text not null default 'nova' check (origem in ('rh','nova')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.elma_cadastros (
  id uuid primary key default gen_random_uuid(),
  primeiro_nome text not null,
  sobrenome text not null default '',
  email text not null,
  whatsapp text not null default '',
  origem text not null default 'nova' check (origem in ('rh','nova')),
  status text not null default 'pendente' check (status in ('pendente','aprovado','recusado')),
  created_at timestamptz not null default now()
);

create table if not exists public.elma_respostas_rapidas (
  id uuid primary key default gen_random_uuid(),
  texto text not null,
  ordem int not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.elma_config (
  chave text primary key,
  valor jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.elma_direcionamento (
  id uuid primary key default gen_random_uuid(),
  palavras text not null,
  setor text not null references public.elma_setores(nome),
  ordem int not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.elma_chamados (
  chat_id text primary key,
  nome text not null default '',
  telefone text not null default '',
  setor text,
  assunto text not null default '',
  status text not null default 'bot' check (status in ('bot','waiting','human','human-me','closed')),
  responsavel text not null default 'ELMA',
  nao_lidas int not null default 0,
  ultima_mensagem text not null default '',
  ultima_em timestamptz,
  sincronizado_em timestamptz not null default now()
);

create table if not exists public.elma_mensagens (
  id text primary key,
  chat_id text not null references public.elma_chamados(chat_id) on delete cascade,
  de text not null check (de in ('client','elma','human','system')),
  autor text not null default '',
  texto text not null default '',
  enviada_em timestamptz
);
create index if not exists elma_mensagens_chat_idx on public.elma_mensagens(chat_id, enviada_em);

create or replace function public.elma_eh_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.elma_usuarios u
    where lower(u.email) = lower(coalesce(auth.jwt() ->> 'email',''))
      and u.papel = 'Administrador' and u.ativo
  );
$$;

alter table public.elma_setores enable row level security;
alter table public.elma_usuarios enable row level security;
alter table public.elma_cadastros enable row level security;
alter table public.elma_respostas_rapidas enable row level security;
alter table public.elma_config enable row level security;
alter table public.elma_direcionamento enable row level security;
alter table public.elma_chamados enable row level security;
alter table public.elma_mensagens enable row level security;

-- Leitura: qualquer usuário autenticado do painel.
do $$
declare t text;
begin
  foreach t in array array['elma_setores','elma_usuarios','elma_respostas_rapidas','elma_config','elma_direcionamento','elma_chamados','elma_mensagens']
  loop
    execute format('drop policy if exists %I on public.%I', t||'_leitura', t);
    execute format('create policy %I on public.%I for select to authenticated using (true)', t||'_leitura', t);
  end loop;
end $$;

-- Escrita de configuração: só administrador do painel.
do $$
declare t text;
begin
  foreach t in array array['elma_setores','elma_usuarios','elma_respostas_rapidas','elma_config','elma_direcionamento']
  loop
    execute format('drop policy if exists %I on public.%I', t||'_admin', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.elma_eh_admin()) with check (public.elma_eh_admin())', t||'_admin', t);
  end loop;
end $$;

-- Cadastros: solicitação pública (insert), gestão só do administrador.
drop policy if exists elma_cadastros_solicitar on public.elma_cadastros;
create policy elma_cadastros_solicitar on public.elma_cadastros
  for insert to anon, authenticated with check (status = 'pendente');
drop policy if exists elma_cadastros_admin on public.elma_cadastros;
create policy elma_cadastros_admin on public.elma_cadastros
  for all to authenticated using (public.elma_eh_admin()) with check (public.elma_eh_admin());

-- Chamados/mensagens: escrita só da Edge Function (service_role ignora RLS).

insert into public.elma_setores (nome, cor, ordem) values
  ('RH','#159947',1),('Comercial','#175cd3',2),('Logística','#d97706',3),('Financeiro','#7c3aed',4)
on conflict (nome) do nothing;

insert into public.elma_usuarios (email, primeiro_nome, sobrenome, setores, papel, origem) values
  ('danielcezar@primedistribuicaoba.com.br','Daniel','César',array['RH'],'Administrador','rh')
on conflict (email) do nothing;

insert into public.elma_config (chave, valor) values
  ('mensagem_encerramento', '"Atendimento humano encerrado. Se precisar de algo mais, é só chamar por aqui que eu continuo te ajudando."'::jsonb),
  ('retorno_automatico_minutos', '15'::jsonb)
on conflict (chave) do nothing;

insert into public.elma_direcionamento (palavras, setor, ordem)
select v.palavras, v.setor, v.ordem from (values
  ('férias, holerite, atestado, admissão','RH',1),
  ('pedido, preço, cadastro de cliente','Comercial',2),
  ('entrega, rota, avaria, motorista','Logística',3),
  ('boleto, pagamento, cobrança','Financeiro',4)
) as v(palavras,setor,ordem)
where not exists (select 1 from public.elma_direcionamento);

insert into public.elma_respostas_rapidas (texto, ordem)
select v.texto, v.ordem from (values
  ('Bom dia! Aqui é da PRIME, já estou verificando para você.',1),
  ('Pode me confirmar o número do pedido?',2),
  ('Já encaminhei para o setor responsável e te retorno ainda hoje.',3),
  ('Obrigado pela paciência! Mais alguma coisa?',4)
) as v(texto,ordem)
where not exists (select 1 from public.elma_respostas_rapidas);

-- 31/12/2026 (tarde): número do RH no painel (somente leitura).
-- Aba RH = conversas do WAHA do RH (waha_2); aba ELMA = número da ELMA.
-- O mesmo chat_id/mensagem pode existir nos dois canais (histórico
-- espelhado), por isso a chave passa a ser (canal, chat_id)/(canal, id).
alter table public.elma_chamados add column if not exists canal text not null default 'elma' check (canal in ('elma','rh'));
alter table public.elma_mensagens add column if not exists canal text not null default 'elma' check (canal in ('elma','rh'));
alter table public.elma_mensagens add column if not exists midia_tipo text not null default '';
alter table public.elma_mensagens add column if not exists midia_arquivo text not null default '';

alter table public.elma_mensagens drop constraint if exists elma_mensagens_chat_id_fkey;
alter table public.elma_mensagens drop constraint if exists elma_mensagens_de_check;
alter table public.elma_mensagens add constraint elma_mensagens_de_check check (de in ('client','elma','human','rh','system'));
alter table public.elma_chamados drop constraint if exists elma_chamados_pkey;
alter table public.elma_chamados add constraint elma_chamados_pkey primary key (canal, chat_id);
alter table public.elma_mensagens drop constraint if exists elma_mensagens_pkey;
alter table public.elma_mensagens add constraint elma_mensagens_pkey primary key (canal, id);
alter table public.elma_mensagens add constraint elma_mensagens_chat_id_fkey
  foreign key (canal, chat_id) references public.elma_chamados(canal, chat_id) on delete cascade;
alter table public.elma_chamados drop constraint if exists elma_chamados_status_check;
alter table public.elma_chamados add constraint elma_chamados_status_check
  check (status in ('bot','waiting','human','human-me','human-other','closed'));
