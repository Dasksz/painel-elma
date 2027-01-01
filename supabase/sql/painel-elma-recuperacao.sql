-- 31/12/2026: atalho de recuperação de clientes no painel.
-- Fonte: elma_recovery.attempts (tentativas reais, sem testes).
-- Categoria: aberta (em andamento), com_resposta, pendente
-- (enviada sem resposta / sem WhatsApp / erro de validação),
-- finalizada (fechada após resposta ou encerramento).

create or replace function public.elma_recuperacao_painel()
returns table (
  telefone text, codigo_cliente text, status text, categoria text,
  criada_em timestamptz, enviada_em timestamptz,
  respondida_em timestamptz, fechada_em timestamptz
)
language sql stable security definer
set search_path = public, elma_recovery
as $$
  select a.phone, a.codigo_cliente, a.status,
    case
      when a.closed_at is null then 'aberta'
      when a.responded_at is not null then 'finalizada'
      else 'pendente'
    end,
    a.created_at, a.sent_at, a.responded_at, a.closed_at
  from elma_recovery.attempts a
  where coalesce(a.is_test, false) = false
    and public.elma_eh_painel()
  order by a.created_at desc
  limit 400
$$;
revoke all on function public.elma_recuperacao_painel() from public, anon;
grant execute on function public.elma_recuperacao_painel() to authenticated;
