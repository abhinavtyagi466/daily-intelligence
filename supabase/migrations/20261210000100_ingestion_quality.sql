-- Ingestion quality: research feed records are screened before saving. Runs report what was filtered
-- (with reasons), what was invalid and what failed to save, separately. Saved stories carry an audience
-- label and an optional exclusion reason, and corrections or retractions are recorded as notices on the
-- paper they concern. Additive only: no existing row or column is removed.
begin;

-- 1. Run counts. Old rows keep records_rejected; their invalid and save-failed counts stay null (unknown).
alter table public.ingestion_runs
  add column records_filtered integer not null default 0 check (records_filtered >= 0),
  add column filter_reasons jsonb not null default '{}'::jsonb check (jsonb_typeof(filter_reasons) = 'object'),
  add column records_invalid integer check (records_invalid >= 0),
  add column records_save_failed integer check (records_save_failed >= 0),
  add column records_noticed integer not null default 0 check (records_noticed >= 0);

-- 2. Audience and exclusion live on stories, not research_papers, so list filters are plain column filters
-- and papers saved over MCP without a research_papers row can be labelled too. Null audience = not labelled.
alter table public.stories
  add column audience text check (audience in ('general', 'clinical', 'youth')),
  add column excluded_reason text check (excluded_reason ~ '^[a-z_]{1,40}$');

-- 3. Corrections and retractions published about a saved story.
create table public.story_notices (
  id uuid primary key default gen_random_uuid(),
  story_id uuid not null references public.stories(id) on delete cascade,
  kind text not null check (kind in ('correction', 'retraction')),
  notice_url text not null check (notice_url ~ '^https://' and char_length(notice_url) <= 2048),
  notice_title text check (char_length(notice_title) between 1 and 500),
  noted_at timestamptz not null default now(),
  unique (story_id, notice_url)
);
alter table public.story_notices enable row level security;
revoke all on public.story_notices from public, anon, authenticated, service_role;
grant select on public.story_notices to authenticated;
grant select, insert on public.story_notices to service_role;
create policy dashboard_members_read on public.story_notices
  for select to authenticated using ((select intelligence_private.dashboard_role()) is not null);

-- 4. Finishing a run with the new counts. Same name and leading parameters, so older callers keep working.
drop function public.finish_source_ingestion(uuid, text, text, integer, integer, integer, jsonb);
create function public.finish_source_ingestion(
  p_id uuid, p_actor text, p_status text, p_collected integer, p_created integer, p_rejected integer, p_errors jsonb,
  p_filtered integer default 0, p_filter_reasons jsonb default '{}'::jsonb, p_invalid integer default null,
  p_save_failed integer default null, p_noticed integer default 0
) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  v_source_id uuid;
begin
  if p_status not in ('completed', 'partial', 'failed') then
    raise exception 'Invalid final run status' using errcode = '22023';
  end if;
  update public.ingestion_runs
  set execution_status = p_status, completed_at = now(), records_collected = p_collected,
    records_created = p_created, records_rejected = p_rejected, errors = p_errors,
    records_filtered = coalesce(p_filtered, 0), filter_reasons = coalesce(p_filter_reasons, '{}'::jsonb),
    records_invalid = p_invalid, records_save_failed = p_save_failed, records_noticed = coalesce(p_noticed, 0)
  where id = p_id and execution_status = 'running'
  returning source_id into v_source_id;
  if found then
    -- The feed answered, so it counts as fetched even when some records failed.
    if p_status in ('completed', 'partial') then
      update public.sources set last_successful_fetch = now() where id = v_source_id;
    end if;
    insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
    values (p_actor, 'ingestion.' || p_status, 'ingestion_run', p_id, jsonb_build_object(
      'filtered', coalesce(p_filtered, 0), 'invalid', p_invalid, 'save_failed', p_save_failed, 'noticed', coalesce(p_noticed, 0)));
  end if;
end
$$;

-- 5. Save a screened paper and its audience label in one transaction.
create function public.save_research_paper(p_story jsonb, p_paper jsonb, p_audience text, p_actor text) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if p_audience is null or p_audience not in ('general', 'clinical', 'youth') then
    raise exception 'Invalid audience' using errcode = '22023';
  end if;
  v_result := public.upsert_intelligence_story(p_story, p_actor, null, p_paper);
  -- Labels a paper the first time it is screened. A re-fetched paper keeps the label and any
  -- exclusion it already has, so a later run cannot undo a decision made by the backfill script.
  update public.stories set audience = p_audience
  where id = (v_result->>'story_id')::uuid and audience is null;
  if found and v_result->>'operation' <> 'inserted' then
    insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
    values (p_actor, 'story.classified', 'story', (v_result->>'story_id')::uuid, jsonb_build_object('audience', p_audience));
  end if;
  return v_result;
end
$$;

-- 6. Label or hide a saved story (used by scripts/classify-existing.ts). Never deletes.
create function public.set_story_classification(p_story_id uuid, p_audience text, p_excluded_reason text, p_actor text)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
begin
  if p_audience is not null and p_audience not in ('general', 'clinical', 'youth') then
    raise exception 'Invalid audience' using errcode = '22023';
  end if;
  update public.stories set audience = p_audience, excluded_reason = p_excluded_reason
  where id = p_story_id and (audience, excluded_reason) is distinct from (p_audience, p_excluded_reason);
  if not found then
    return false;
  end if;
  insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
  values (p_actor, 'story.classified', 'story', p_story_id,
    jsonb_strip_nulls(jsonb_build_object('audience', p_audience, 'excluded_reason', p_excluded_reason)));
  return true;
end
$$;

-- 7. Record a correction or retraction on a saved story. Returns false when it was already recorded.
create function public.record_story_notice(
  p_story_id uuid, p_kind text, p_notice_url text, p_notice_title text, p_actor text
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.story_notices (story_id, kind, notice_url, notice_title)
  values (p_story_id, p_kind, p_notice_url, nullif(btrim(p_notice_title), ''))
  on conflict (story_id, notice_url) do nothing
  returning id into v_id;
  if v_id is null then
    return false;
  end if;
  insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
  values (p_actor, 'story.notice_recorded', 'story', p_story_id,
    jsonb_build_object('kind', p_kind, 'notice_url', p_notice_url));
  return true;
end
$$;

-- 8. Find saved stories that notices point at, by DOI, PubMed ID or normalized title
-- (lower-case ASCII letters and digits separated by single spaces, as in classify.ts).
create function public.resolve_notice_targets(p_dois text[], p_doi_urls text[], p_pmids text[], p_titles text[])
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select coalesce(jsonb_agg(distinct jsonb_build_object('key', key, 'story_id', story_id)), '[]'::jsonb)
  from (
    select 'doi:' || t.doi as key, s.id as story_id
    from unnest(coalesce(p_dois, '{}'), coalesce(p_doi_urls, '{}')) as t(doi, url)
    join public.stories s on s.canonical_url = t.url
    union all
    select 'doi:' || p.doi, p.story_id from public.research_papers p where p.doi = any(coalesce(p_dois, '{}'))
    union all
    select 'pmid:' || m.pmid, ss.story_id
    from unnest(coalesce(p_pmids, '{}')) as m(pmid)
    join public.story_sources ss on ss.source_url = 'https://pubmed.ncbi.nlm.nih.gov/' || m.pmid || '/'
    union all
    select 'title:' || t.title, s.id
    from unnest(coalesce(p_titles, '{}')) as t(title)
    join public.stories s on btrim(regexp_replace(lower(s.title), '[^a-z0-9]+', ' ', 'g')) = t.title
    -- Titles are a fallback, so only papers can match; a trend or startup with the same words cannot.
    where exists (select 1 from public.research_papers p where p.story_id = s.id)
  ) matches
$$;

revoke all on function
  public.finish_source_ingestion(uuid, text, text, integer, integer, integer, jsonb, integer, jsonb, integer, integer, integer),
  public.save_research_paper(jsonb, jsonb, text, text),
  public.set_story_classification(uuid, text, text, text),
  public.record_story_notice(uuid, text, text, text, text),
  public.resolve_notice_targets(text[], text[], text[], text[])
  from public, anon, authenticated, service_role;
grant execute on function
  public.finish_source_ingestion(uuid, text, text, integer, integer, integer, jsonb, integer, jsonb, integer, integer, integer),
  public.save_research_paper(jsonb, jsonb, text, text),
  public.set_story_classification(uuid, text, text, text),
  public.record_story_notice(uuid, text, text, text, text),
  public.resolve_notice_targets(text[], text[], text[], text[])
  to service_role;

commit;
