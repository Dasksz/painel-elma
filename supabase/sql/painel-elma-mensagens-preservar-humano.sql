-- Painel ELMA: a cópia externa do WAHA (webhook/sync) pode chegar depois
-- da gravação feita pelo envio do painel. Sem esta trava, o upsert
-- rebaixava de='human'/autor para o rótulo do canal (RH/ELMA), o que
-- também fazia a próxima mensagem assinar de novo. Ack e arquivo de
-- mídia igualmente nunca regridem.
create or replace function public.elma_mensagens_preservar_humano()
returns trigger
language plpgsql
as $$
begin
  if old.de = 'human' and new.de <> 'human' then
    new.de := old.de;
    new.autor := old.autor;
  end if;
  new.ack := greatest(coalesce(new.ack, 0), coalesce(old.ack, 0));
  if coalesce(new.midia_arquivo, '') = '' then
    new.midia_arquivo := old.midia_arquivo;
  end if;
  return new;
end;
$$;

drop trigger if exists elma_mensagens_preservar_humano on public.elma_mensagens;
create trigger elma_mensagens_preservar_humano
before update on public.elma_mensagens
for each row
execute function public.elma_mensagens_preservar_humano();

-- Registros já rebaixados pela corrida: a assinatura no texto prova a
-- autoria humana (Assistente RH/ELMA continuam como canal).
update public.elma_mensagens
set de = 'human',
    autor = substring(texto from '^\*([^*]+):\*')
where de in ('rh', 'elma')
  and texto ~ '^\*[^*]+:\*'
  and substring(texto from '^\*([^*]+):\*') not in ('Assistente RH', 'Assistente ELMA', 'RH', 'ELMA');
