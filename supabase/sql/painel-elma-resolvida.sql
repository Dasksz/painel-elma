-- 31/12/2026: marcar resolvida manualmente no painel.
-- resolvida_ate = última mensagem coberta; mensagem nova reabre.
alter table public.elma_chamados add column if not exists resolvida_ate timestamptz;
alter table public.elma_chamados add column if not exists resolvida_por text;
-- 31/12/2026: marcar não resolvida manualmente (volta pra fila).
-- reaberta_ate = última mensagem coberta; mensagem nova volta à regra normal.
alter table public.elma_chamados add column if not exists reaberta_ate timestamptz;
alter table public.elma_chamados add column if not exists reaberta_por text;
