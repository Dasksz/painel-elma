-- 31/12/2026: marcar resolvida manualmente no painel.
-- resolvida_ate = última mensagem coberta; mensagem nova reabre.
alter table public.elma_chamados add column if not exists resolvida_ate timestamptz;
alter table public.elma_chamados add column if not exists resolvida_por text;
