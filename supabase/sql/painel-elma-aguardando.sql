-- 31/12/2026: "aguardando humano" só com transferência confirmada.
-- Antes: última mensagem do cliente => waiting, mesmo sem transferência
-- (ex.: colaborador respondendo aviso de pedido entregue, servidor fora).
-- Agora: sem transferência é 'unanswered' (sem resposta), fila separada.
-- Transferência confirmada na ELMA = sessão em rb_handoff_waiting
-- (cliente pediu equipe, confirmou o resumo e foi encaminhado).

alter table public.elma_chamados drop constraint if exists elma_chamados_status_check;
alter table public.elma_chamados add constraint elma_chamados_status_check
  check (status in ('bot','waiting','unanswered','human','human-me','human-other','closed'));

create or replace function public.elma_handoffs_aguardando()
returns table (chat_id text, team text)
language sql stable security definer set search_path = public, elma_reports
as $$
  select s.chat_id, s.robot_data->>'team'
  from elma_reports.sessions s
  where s.nav_context = 'rb_handoff_waiting'
$$;
revoke all on function public.elma_handoffs_aguardando() from public, anon, authenticated;
grant execute on function public.elma_handoffs_aguardando() to service_role;

-- Backfill: waiting da ELMA sem transferência vira sem resposta.
update public.elma_chamados c
set status = 'unanswered', responsavel = 'ELMA'
where c.canal = 'elma' and c.status = 'waiting'
  and c.assumido_email is null
  and not exists (
    select 1 from elma_reports.sessions s
    where s.nav_context = 'rb_handoff_waiting' and s.chat_id = c.chat_id
  );
