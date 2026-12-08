-- Refocus the workspace on two areas, AI Frontier (trends, technologies, funded startups)
-- and Human Cognition (neuropsychology findings with practical takeaways), and start
-- from an empty content set. Users, memberships, rate limits and auth are untouched.
begin;

-- 1. Wipe saved content.
truncate public.story_connections, public.story_sources, public.story_domains, public.research_papers,
  public.stories, public.ingestion_runs, public.audit_logs, intelligence_private.idempotency_keys;
delete from public.sources where source_type = 'external';

-- 2. Retire market research methodologies.
drop function public.save_market_research(jsonb, text);
drop table public.market_research;

-- 3. Domains for the new focus.
delete from public.domains where code in ('computing', 'geopolitics');
insert into public.domains (code, name) values ('cognition', 'Human Cognition & Behaviour');

-- 4. Profiles: drop jobs, add startups and cognition insights.
alter table public.stories drop constraint stories_ai_profile_check;
alter table public.stories drop column intelligence_search;
alter table public.stories
  add constraint stories_ai_profile_check check (
    ai_profile is null or (
      jsonb_typeof(ai_profile) = 'object'
      and coalesce(ai_profile->>'kind' in ('trend', 'technology', 'startup', 'cognition', 'paper'), false)
      and (ai_profile->>'kind' <> 'startup' or coalesce(
        jsonb_typeof(ai_profile->'startup') = 'object'
        and jsonb_typeof(ai_profile->'startup'->'company') = 'string'
        and jsonb_typeof(ai_profile->'startup'->'funding') = 'object'
        and coalesce(jsonb_typeof(ai_profile->'startup'->'funding'->'amount_usd'), 'number') = 'number', false
      ))
      and (ai_profile->>'kind' <> 'cognition' or coalesce(
        jsonb_typeof(ai_profile->'cognition') = 'object'
        and jsonb_typeof(ai_profile->'cognition'->'domain') = 'string'
        and jsonb_typeof(ai_profile->'cognition'->'practical_takeaway') = 'string', false
      ))
    )
  ),
  add column funding_usd numeric generated always as (
    case when ai_profile->>'kind' = 'startup' and jsonb_typeof(ai_profile->'startup'->'funding'->'amount_usd') = 'number'
      then (ai_profile->'startup'->'funding'->>'amount_usd')::numeric end
  ) stored,
  add column intelligence_search tsvector generated always as (to_tsvector(
    'pg_catalog.english'::regconfig,
    title || ' ' || summary || ' ' ||
    coalesce(ai_profile->>'topics', '') || ' ' ||
    coalesce(ai_profile->'startup'->>'company', '') || ' ' ||
    coalesce(ai_profile->'startup'->>'sector', '') || ' ' ||
    coalesce(ai_profile->'startup'->>'idea', '') || ' ' ||
    coalesce(ai_profile->'startup'->>'product', '') || ' ' ||
    coalesce(ai_profile->'startup'->>'problem_solved', '') || ' ' ||
    coalesce(ai_profile->'startup'->'funding'->>'lead_investors', '') || ' ' ||
    coalesce(ai_profile->'cognition'->>'finding', '') || ' ' ||
    coalesce(ai_profile->'cognition'->>'practical_takeaway', '') || ' ' ||
    coalesce(ai_profile->'cognition'->>'observable_cues', '') || ' ' ||
    coalesce(replace(ai_profile->'cognition'->>'domain', '_', ' '), '')
  )) stored;

create index stories_intelligence_search on public.stories using gin (intelligence_search);
create index stories_startup_funding on public.stories (funding_usd desc nulls last, intelligence_date desc, id)
  where intelligence_kind = 'startup';

create or replace function public.search_ai_intelligence(
  p_query text, p_domains text[], p_start date, p_end date, p_limit integer, p_kind text
) returns table (
  story_id uuid, title text, summary text, canonical_url text, published_at timestamptz,
  first_seen_at timestamptz, primary_domain text, source_count integer, kind text
)
language sql stable security invoker set search_path = ''
as $$
  with search as (
    select websearch_to_tsquery('pg_catalog.english'::regconfig, coalesce(p_query, '')) as terms
  )
  select s.id, s.title, s.summary, s.canonical_url, s.original_published_at, s.first_seen_at,
    d.code, (select count(*)::integer from public.story_sources ss where ss.story_id = s.id), s.intelligence_kind
  from public.stories s
  join public.domains d on d.id = s.primary_domain_id
  cross join search q
  where (coalesce(btrim(p_query), '') = '' or s.intelligence_search @@ q.terms)
    and (p_kind is null or s.intelligence_kind = p_kind
      or (p_kind = 'technology' and s.intelligence_kind = 'paper' and s.ai_profile->>'technology_method' = 'true'))
    and (coalesce(cardinality(p_domains), 0) = 0 or exists (
      select 1 from public.story_domains sd join public.domains matched on matched.id = sd.domain_id
      where sd.story_id = s.id and matched.code = any(p_domains)
    ))
    and (p_start is null or s.intelligence_date >= (p_start::timestamp at time zone 'Asia/Kolkata'))
    and (p_end is null or s.intelligence_date < ((p_end + 1)::timestamp at time zone 'Asia/Kolkata'))
  order by ts_rank(s.intelligence_search, q.terms) desc,
    s.intelligence_date desc, s.id
  limit greatest(1, least(coalesce(p_limit, 10), 25))
$$;

-- Counts match the dashboard pages: New Technologies also lists papers that introduce a method.
create or replace function public.get_ai_workspace_snapshot(p_days integer default 14) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with tracked as (
    select s.intelligence_kind as kind, s.ai_profile, s.intelligence_date, s.funding_usd
    from public.stories s
    where s.intelligence_kind <> 'development'
  ), counts as (
    select kind, count(*)::integer as count from (
      select kind from tracked
      union all
      select 'technology' from tracked where kind = 'paper' and ai_profile->>'technology_method' = 'true'
    ) k group by kind
  ), recent_startups as (
    select t.* from tracked t
    where t.kind = 'startup' and t.intelligence_date >=
      ((((now() at time zone 'Asia/Kolkata')::date - (greatest(1, least(coalesce(p_days, 14), 30)) - 1))::timestamp)
      at time zone 'Asia/Kolkata')
  ), sectors as (
    select lower(btrim(ai_profile->'startup'->>'sector')) as key, min(btrim(ai_profile->'startup'->>'sector')) as name,
      count(*)::integer as count, coalesce(sum(funding_usd), 0)::float8 as funding_usd
    from recent_startups
    where coalesce(btrim(ai_profile->'startup'->>'sector'), '') <> ''
    group by lower(btrim(ai_profile->'startup'->>'sector'))
    order by funding_usd desc, count desc, key
    limit 8
  ), cognition_domains as (
    select ai_profile->'cognition'->>'domain' as domain, count(*)::integer as count
    from tracked where kind = 'cognition'
    group by ai_profile->'cognition'->>'domain'
  )
  select jsonb_build_object(
    'counts', coalesce((select jsonb_object_agg(kind, count) from counts), '{}'::jsonb),
    'sectors', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'count', count, 'funding_usd', funding_usd)
      order by funding_usd desc, count desc, key) from sectors), '[]'::jsonb),
    'cognition_domains', coalesce((select jsonb_agg(jsonb_build_object('domain', domain, 'count', count)
      order by count desc, domain) from cognition_domains), '[]'::jsonb)
  )
$$;

-- 5. Patterns across AI and cognition topics, with an optional focus ('all', 'ai' or 'mind').
create function public.get_patterns(p_days integer, p_include_connections boolean, p_focus text) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with settings as (
    select (now() at time zone 'Asia/Kolkata')::date as today,
      greatest(1, least(coalesce(p_days, 7), 30)) as days
  ), bounds as (
    select today, today - (days - 1) as current_start, today - (2 * days - 1) as previous_start
    from settings
  ), classified as (
    select s.*, (s.intelligence_kind = 'cognition' or exists (
        select 1 from public.story_domains sd join public.domains d on d.id = sd.domain_id
        where sd.story_id = s.id and d.code in ('psychology', 'neuroscience', 'cognition')
      )) as is_mind
    from public.stories s
  ), tracked as (
    select s.id, s.title, s.summary, s.canonical_url, s.intelligence_kind, s.intelligence_search,
      s.ai_profile, (s.intelligence_date at time zone 'Asia/Kolkata')::date as day,
      s.intelligence_date >= (b.current_start::timestamp at time zone 'Asia/Kolkata') as is_current
    from classified s cross join bounds b
    where s.intelligence_date >= (b.previous_start::timestamp at time zone 'Asia/Kolkata')
      and s.intelligence_date < ((b.today + 1)::timestamp at time zone 'Asia/Kolkata')
      and (coalesce(p_focus, 'all') = 'all' or (p_focus = 'mind') = s.is_mind)
  ), topics(label, query, aliases) as (
    values
      ('AI agents', '"agentic AI" OR "AI agent" OR "multi-agent" OR "tool calling" OR "model context protocol" OR MCP',
        array['agents', 'agentic ai', 'ai agents', 'mcp', 'tool calling']),
      ('Inference and serving', 'inference OR "LLM serving" OR "KV cache" OR speculative decoding OR quantization',
        array['inference', 'inference optimization', 'llm serving', 'model serving', 'kv cache', 'quantization']),
      ('Retrieval and grounding', '"retrieval-augmented generation" OR RAG OR embedding OR reranking OR "vector search"',
        array['rag', 'retrieval', 'retrieval augmented generation', 'retrieval-augmented generation', 'embeddings', 'vector search']),
      ('Reasoning models', '"reasoning model" OR "test-time compute" OR "chain of thought" OR "reasoning benchmark"',
        array['reasoning', 'reasoning models', 'test-time compute']),
      ('AI evaluation', '"model evaluation" OR "LLM benchmark" OR "evaluation benchmark" OR "model benchmark"',
        array['evaluation', 'ai evaluation', 'benchmarks', 'model evaluation']),
      ('Model training', '"model training" OR fine-tuning OR post-training OR distillation OR "reinforcement learning"',
        array['training', 'model training', 'fine-tuning', 'finetuning', 'post-training', 'distillation']),
      ('Multimodal AI', 'multimodal OR "vision language model" OR "video generation" OR "speech model"',
        array['multimodal', 'multimodal ai', 'vision-language models', 'video generation']),
      ('AI infrastructure', 'GPU OR accelerator OR CUDA OR semiconductor OR "data center" OR "compute cluster"',
        array['ai infrastructure', 'accelerators', 'gpu', 'gpus', 'semiconductors', 'compute']),
      ('Open models', '"open weights" OR "open-weight model" OR "open source model"',
        array['open models', 'open weights', 'open-weight models']),
      ('Startup funding', '"seed round" OR "series a" OR "series b" OR "series c" OR "funding round" OR valuation',
        array['funding', 'startup funding', 'venture capital', 'fundraising']),
      ('Emotion and affect', 'emotion OR emotional OR affective OR "facial expression" OR "emotion recognition"',
        array['emotion', 'emotions', 'affect', 'emotion recognition', 'facial expressions']),
      ('Nonverbal communication', 'nonverbal OR "body language" OR gesture OR gaze OR "eye contact" OR prosody OR "vocal cues"',
        array['nonverbal', 'nonverbal communication', 'body language', 'gaze', 'gestures', 'microexpressions']),
      ('Social cognition and empathy', '"social cognition" OR empathy OR "theory of mind" OR mentalizing OR "perspective taking"',
        array['social_cognition', 'social cognition', 'empathy', 'theory of mind', 'mentalizing']),
      ('Decision-making and bias', '"decision making" OR "decision-making" OR "cognitive bias" OR heuristics OR "risk taking"',
        array['decision_making', 'decision making', 'decision-making', 'cognitive bias', 'biases', 'heuristics']),
      ('Memory and attention', '"working memory" OR "episodic memory" OR "selective attention" OR attentional OR "memory recall"',
        array['memory_attention', 'memory', 'attention', 'working memory']),
      ('Personality', 'personality OR "big five" OR temperament OR narcissism OR "dark triad"',
        array['personality', 'big five', 'personality traits', 'individual differences']),
      ('Deception and trust', 'deception OR lying OR "lie detection" OR trustworthiness OR "interpersonal trust"',
        array['deception_trust', 'deception', 'trust', 'lie detection']),
      ('Stress and wellbeing', 'stress OR anxiety OR burnout OR wellbeing OR "well-being" OR mood',
        array['stress_wellbeing', 'stress', 'anxiety', 'wellbeing', 'mood']),
      ('Brain mechanisms', 'amygdala OR "prefrontal cortex" OR fMRI OR EEG OR neuroimaging OR "neural correlates"',
        array['brain_mechanisms', 'neuroscience', 'neuroimaging', 'fmri', 'eeg', 'brain'])
  ), candidates as (
    select t.id, k.label
    from tracked t join topics k
      on t.intelligence_search @@ websearch_to_tsquery('pg_catalog.english'::regconfig, k.query)
    union all
    select t.id, k.label
    from tracked t join topics k on lower(t.ai_profile->'cognition'->>'domain') = any(k.aliases)
    union all
    select t.id, coalesce(k.label, btrim(tag.value))
    from tracked t
    cross join lateral jsonb_array_elements_text(
      case when jsonb_typeof(t.ai_profile->'topics') = 'array' then t.ai_profile->'topics' else '[]'::jsonb end
    ) as tag(value)
    left join topics k on lower(btrim(tag.value)) = any(k.aliases)
    where char_length(btrim(tag.value)) between 1 and 100
  ), mentions as (
    select id, lower(label) as topic, min(label) as label from candidates group by id, lower(label)
  ), counts as (
    select m.topic, min(m.label) as label,
      count(*) filter (where t.is_current)::integer as current_count,
      count(*) filter (where not t.is_current)::integer as previous_count
    from mentions m join tracked t on t.id = m.id group by m.topic
  ), patterns as (
    select * from counts
    where greatest(current_count, previous_count) >= 2
    order by abs(current_count - previous_count) desc, current_count desc, previous_count desc, topic
    limit 10
  ), results as (
    select p.*,
      coalesce((select jsonb_agg(to_jsonb(e) order by e.is_current desc, e.day desc, e.id)
       from (
         select t.id, t.title, t.canonical_url, t.day, t.intelligence_kind as kind, t.is_current,
           case when char_length(t.summary) <= 320 then t.summary else left(t.summary, 317) || '...' end as summary
         from mentions m join tracked t on t.id = m.id
         where p_include_connections and m.topic = p.topic
         order by t.is_current desc, t.day desc, t.id
         limit 3
       ) e), '[]'::jsonb) as evidence
    from patterns p
  ), co_occurrences as (
    select a.topic as left_key, b.topic as right_key, min(a.label) as left_topic, min(b.label) as right_topic,
      count(*) filter (where t.is_current)::integer as current_count,
      count(*) filter (where not t.is_current)::integer as previous_count
    from mentions a join mentions b on a.id = b.id and a.topic < b.topic
    join tracked t on t.id = a.id
    where p_include_connections
    group by a.topic, b.topic having count(*) >= 2
    order by current_count desc, previous_count desc, a.topic, b.topic limit 8
  ), topic_connections as (
    select c.*,
      (select jsonb_agg(to_jsonb(e) order by e.is_current desc, e.day desc, e.id) from (
        select t.id, t.title, t.canonical_url, t.day, t.intelligence_kind as kind, t.is_current,
          case when char_length(t.summary) <= 320 then t.summary else left(t.summary, 317) || '...' end as summary
        from mentions a join mentions b on a.id = b.id and a.topic = c.left_key and b.topic = c.right_key
        join tracked t on t.id = a.id
        order by t.is_current desc, t.day desc, t.id limit 3
      ) e) as evidence
    from co_occurrences c
  ), story_link_candidates as (
    select c.earlier_story_id as earlier_id, c.later_story_id as later_id,
      c.reason, c.evidence_url, 'source_attributed'::text as relationship
    from public.story_connections c
    join tracked later on later.id = c.later_story_id
    where p_include_connections and later.is_current
    union all
    select earlier.id, t.id, 'The later update links to the original source of the earlier update.',
      ss.source_url, 'cites'
    from tracked t
    join public.story_sources ss on ss.story_id = t.id
    join public.stories earlier on earlier.canonical_url = ss.source_url
    where p_include_connections and t.is_current and earlier.id <> t.id
      and (earlier.intelligence_date at time zone 'Asia/Kolkata')::date <= t.day
  ), distinct_links as (
    select distinct on (earlier_id, later_id) * from story_link_candidates
    order by earlier_id, later_id, (relationship = 'source_attributed') desc, evidence_url
  ), story_connections as (
    select jsonb_build_object(
      'earlier', jsonb_build_object('id', first_story.id, 'title', first_story.title, 'url', first_story.canonical_url),
      'later', jsonb_build_object('id', last_story.id, 'title', last_story.title, 'url', last_story.canonical_url,
        'day', (last_story.intelligence_date at time zone 'Asia/Kolkata')::date),
      'relationship', l.relationship, 'reason', l.reason, 'evidence_url', l.evidence_url
    ) as connection, (last_story.intelligence_date at time zone 'Asia/Kolkata')::date as day,
      l.later_id, l.earlier_id, (l.relationship = 'source_attributed') as attributed
    from distinct_links l join public.stories first_story on first_story.id = l.earlier_id
    join public.stories last_story on last_story.id = l.later_id
    where first_story.intelligence_date <= last_story.intelligence_date
    order by attributed desc, day desc, l.later_id, l.earlier_id limit 12
  )
  select jsonb_build_object(
    'current', jsonb_build_object('from', b.current_start, 'through', b.today,
      'stories', (select count(*)::integer from tracked where is_current)),
    'previous', jsonb_build_object('from', b.previous_start, 'through', b.current_start - 1,
      'stories', (select count(*)::integer from tracked where not is_current)),
    'patterns', coalesce((select jsonb_agg(to_jsonb(r) - 'topic'
      order by abs(r.current_count - r.previous_count) desc, r.current_count desc, r.previous_count desc, r.topic) from results r), '[]'::jsonb),
    'topic_connections', coalesce((select jsonb_agg(to_jsonb(c) - 'left_key' - 'right_key'
      order by c.current_count desc, c.previous_count desc, c.left_key, c.right_key) from topic_connections c), '[]'::jsonb),
    'story_connections', coalesce((select jsonb_agg(c.connection order by c.attributed desc, c.day desc, c.later_id, c.earlier_id)
      from story_connections c), '[]'::jsonb)
  )
  from bounds b
$$;

create or replace function public.get_ai_patterns(p_days integer, p_include_connections boolean) returns jsonb
language sql stable security invoker set search_path = ''
as $$ select public.get_patterns(p_days, p_include_connections, 'all') $$;

-- 6. Ingestion from any registered research feed (Crossref journals and PubMed).
insert into public.sources (name, base_url, source_type, enabled)
values ('PubMed', 'https://pubmed.ncbi.nlm.nih.gov', 'research_registry', true);

create function public.start_source_ingestion(p_source text, p_actor text) returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  v_source_id uuid;
  v_run_id uuid;
begin
  select id into strict v_source_id from public.sources
  where name = p_source and source_type = 'research_registry' and enabled;

  perform pg_advisory_xact_lock(hashtextextended(v_source_id::text, 2));
  update public.ingestion_runs set execution_status = 'failed', completed_at = now(),
    errors = '["Run expired before reporting completion."]'::jsonb
  where source_id = v_source_id and execution_status = 'running' and started_at < now() - interval '5 minutes';

  insert into public.ingestion_runs (source_id) values (v_source_id)
  on conflict (source_id) where execution_status = 'running' do nothing
  returning id into v_run_id;

  if v_run_id is not null then
    insert into public.audit_logs (actor, action, resource_type, resource_id)
    values (p_actor, 'ingestion.started', 'ingestion_run', v_run_id);
  end if;
  return v_run_id;
end
$$;

create or replace function public.start_crossref_ingestion(p_actor text) returns uuid
language sql security invoker set search_path = ''
as $$ select public.start_source_ingestion('Crossref', p_actor) $$;

create function public.finish_source_ingestion(
  p_id uuid, p_actor text, p_status text, p_collected integer, p_created integer, p_rejected integer, p_errors jsonb
) returns void
language sql security invoker set search_path = ''
as $$ select public.finish_crossref_ingestion(p_id, p_actor, p_status, p_collected, p_created, p_rejected, p_errors) $$;

-- 7. Expire consumed idempotency keys so the table does not grow without bound.
create function public.prune_idempotency_keys(p_days integer default 30) returns integer
language sql security invoker set search_path = ''
as $$
  with removed as (
    delete from intelligence_private.idempotency_keys
    where created_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 7))
    returning 1
  )
  select count(*)::integer from removed
$$;
grant delete on intelligence_private.idempotency_keys to service_role;

-- 8. Record deletion without market research.
create or replace function public.mcp_workspace_delete(
  p_kind text, p_id uuid, p_related_id uuid, p_actor text, p_revision text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row jsonb;
  v_title text;
  v_url text;
  v_story_id uuid;
  v_source_count integer;
  v_revision text;
  v_dependents jsonb := '{}'::jsonb;
begin
  if p_kind = 'story' then
    select canonical_url into v_url from public.stories where id = p_id;
    if p_revision is not null and v_url is not null then
      perform pg_advisory_xact_lock(hashtextextended(v_url, 1));
    end if;
    select to_jsonb(s), s.title into v_row, v_title from public.stories s where s.id = p_id for update;
    if found then
      v_dependents := jsonb_build_object(
        'source_links', (select count(*) from public.story_sources where story_id = p_id),
        'paper_metadata', (select count(*) from public.research_papers where story_id = p_id),
        'domain_assignments', (select count(*) from public.story_domains where story_id = p_id),
        'story_connections', (select count(*) from public.story_connections where earlier_story_id = p_id or later_story_id = p_id)
      );
    end if;
  elsif p_kind = 'story_connection' then
    select to_jsonb(c), earlier.title || ' → ' || later.title into v_row, v_title
    from public.story_connections c
    join public.stories earlier on earlier.id = c.earlier_story_id
    join public.stories later on later.id = c.later_story_id
    where c.earlier_story_id = p_id and c.later_story_id = p_related_id
    for update of c;
  elsif p_kind = 'story_source' then
    select story_id into v_story_id from public.story_sources where id = p_id;
    if v_story_id is not null then
      -- Serialize with story deletion and other removals on the same story.
      perform 1 from public.stories where id = v_story_id for update;
    end if;
    select to_jsonb(ss), ss.source_title into v_row, v_title from public.story_sources ss where ss.id = p_id for update;
    if found then
      select count(*)::integer into v_source_count from public.story_sources where story_id = v_story_id;
      if v_source_count <= 1 then
        return jsonb_build_object('status', 'blocked', 'reason', 'Keep at least one source citation on a saved story.');
      end if;
    end if;
  elsif p_kind = 'submitted_source' then
    select to_jsonb(s), s.name into v_row, v_title from public.sources s where s.id = p_id for update;
    if found and (v_row->>'source_type' <> 'external' or (v_row->>'enabled')::boolean
      or exists (select 1 from public.story_sources where source_id = p_id)
      or exists (select 1 from public.ingestion_runs where source_id = p_id)) then
      return jsonb_build_object('status', 'blocked', 'reason', 'Only unused submitted sources can be deleted.');
    end if;
  else
    raise exception 'Unsupported delete target' using errcode = '22023';
  end if;

  if v_row is null then
    return jsonb_build_object('status', 'not_found');
  end if;
  v_revision := encode(sha256(convert_to(jsonb_build_array(p_kind, v_row, v_title, v_dependents)::text, 'UTF8')), 'hex');

  if p_revision is null then
    return jsonb_build_object('status', 'ready', 'title', v_title, 'revision', v_revision, 'dependents', v_dependents);
  end if;
  if p_revision <> v_revision then
    return jsonb_build_object('status', 'changed', 'reason', 'The record changed. Preview it again.');
  end if;

  if p_kind = 'story' then
    delete from public.story_sources where story_id = p_id;
    delete from public.research_papers where story_id = p_id;
    delete from public.story_domains where story_id = p_id;
    delete from public.stories where id = p_id;
    update intelligence_private.idempotency_keys set payload = '{"deleted":true}'::jsonb
    where result->>'story_id' = p_id::text;
  elsif p_kind = 'story_connection' then
    delete from public.story_connections where earlier_story_id = p_id and later_story_id = p_related_id;
  elsif p_kind = 'story_source' then
    delete from public.story_sources where id = p_id;
    -- Discard replay payloads bearing the removed citation while retaining their consumed keys.
    update intelligence_private.idempotency_keys set payload = '{"citation_removed":true}'::jsonb
    where result->>'story_id' = v_story_id::text;
  elsif p_kind = 'submitted_source' then
    delete from public.sources where id = p_id;
  end if;

  insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
  values (p_actor, 'workspace.record_deleted', p_kind, p_id,
    jsonb_strip_nulls(jsonb_build_object('related_id', p_related_id, 'dependents', v_dependents)));
  return jsonb_build_object('status', 'deleted', 'title', v_title, 'dependents', v_dependents);
end
$$;

revoke all on function public.get_patterns(integer, boolean, text),
  public.start_source_ingestion(text, text),
  public.finish_source_ingestion(uuid, text, text, integer, integer, integer, jsonb),
  public.prune_idempotency_keys(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.get_patterns(integer, boolean, text) to authenticated, service_role;
grant execute on function public.start_source_ingestion(text, text),
  public.finish_source_ingestion(uuid, text, text, integer, integer, integer, jsonb),
  public.prune_idempotency_keys(integer) to service_role;

commit;
