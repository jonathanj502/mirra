-- Restrict by the verified owner before reading long transcripts. Return only
-- a short context window. No separate history, embeddings or transcript copies.
create index debriefs_owner_search_cursor on public.debriefs (user_id, created_at desc, id desc);

create function public.search_conversations(
  owner_id uuid, terms text[], source_filter text, since_at timestamptz,
  before_at timestamptz, before_id uuid
) returns table (
  id uuid, created_at timestamptz, title text, source text,
  excerpt text, match_start integer, match_length integer, passage integer
)
language sql stable security invoker set search_path = '' as $$
  with candidates as (
    select d.id, d.created_at, d.observation, d.pattern_to_reduce, d.thing_to_try_next,
           nullif(nullif(btrim(d.stats #>> '{metadata,title}'), ''), 'Recorded conversation') as original,
           case when source_filter <> 'debrief' then d.transcript end as words
    from public.debriefs d
    where d.user_id = owner_id
      and (since_at is null or d.created_at >= since_at)
      and (before_at is null or (d.created_at, d.id) < (before_at, before_id))
  ), hits as (
    select c.id, c.created_at,
           left(coalesce(c.original, nullif(c.observation, ''), 'Conversation'), 110) as title,
           best.label, best.body, best.pos, best.len
    from candidates c
    cross join lateral (
      -- An exact phrase wins. Otherwise require every word in the conversation
      -- and show the most informative matching field. All symbols are literal.
      with fields as materialized (
        select f.*, lower(f.body) as folded
        from (values (1,'title',c.original), (2,'observation',c.observation),
                     (3,'pattern',c.pattern_to_reduce), (4,'next',c.thing_to_try_next),
                     (5,'transcript',c.words)) f(priority,label,body)
        where f.body is not null and (source_filter <> 'transcript' or f.priority = 5)
      ), matches as materialized (
        select f.priority, t.word, strpos(f.folded, lower(t.word)) as pos
        from fields f cross join unnest(terms) t(word)
      )
      select f.label, f.body,
             coalesce(p.phrase, m.first_pos) as pos,
             case when p.phrase is not null then length(array_to_string(terms, ' ')) else m.len end as len
      from fields f
      join (select priority, count(distinct lower(word)) as score, min(pos) as first_pos,
                   (array_agg(length(word) order by pos, length(word) desc))[1] as len
            from matches where pos > 0 group by priority) m using (priority)
      cross join lateral (select nullif(strpos(f.folded, lower(array_to_string(terms, ' '))), 0) as phrase) p
      where not exists (select 1 from unnest(terms) t(word)
                        where not exists (select 1 from matches x where x.word = t.word and x.pos > 0))
      order by (p.phrase is not null) desc, m.score desc, f.priority
      limit 1
    ) best
    order by c.created_at desc, c.id desc
    limit 21
  )
  select h.id, h.created_at, h.title, h.label,
         substr(h.body, greatest(1, h.pos - 58), 140 + h.len),
         least(h.pos - 1, 58), h.len,
         case when h.label = 'transcript' then h.pos - 1 end
  from hits h order by h.created_at desc, h.id desc;
$$;

revoke all on function public.search_conversations(uuid,text[],text,timestamptz,timestamptz,uuid)
  from public, anon, authenticated;
grant execute on function public.search_conversations(uuid,text[],text,timestamptz,timestamptz,uuid)
  to service_role;
