-- Ingestion reliability: runs send a heartbeat and save their counts after every page, and each feed reads a
-- fixed date window to the end across as many runs as it takes. The position is stored, so nothing beyond a
-- page limit is silently dropped. Additive only: no row, column or function is removed, and the previous
-- release keeps working. Undo with supabase/rollback/20261216000100_ingestion_reliability.sql.
begin;

-- 1. One sweep is one date window of one feed. At most one sweep per feed is open.
create table public.ingestion_sweeps (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references public.sources(id),
  -- What was searched. A sweep is abandoned when the feed's query changes.
  query_key text not null check (char_length(query_key) between 1 and 128),
  window_start date not null,
  window_end date not null,
  -- Where the next page starts; null means the beginning.
  cursor text check (char_length(cursor) <= 1024),
  matches_total integer check (matches_total >= 0),
  matches_read integer not null default 0 check (matches_read >= 0),
  -- Consecutive runs that could not save every record on the current page.
  stalled_runs integer not null default 0 check (stalled_runs >= 0),
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  superseded boolean not null default false,
  check (window_start <= window_end)
);
create unique index ingestion_sweeps_single_open on public.ingestion_sweeps (source_id) where completed_at is null;
create index ingestion_sweeps_recent on public.ingestion_sweeps (source_id, window_end desc);
alter table public.ingestion_sweeps enable row level security;
revoke all on public.ingestion_sweeps from public, anon, authenticated, service_role;
grant select on public.ingestion_sweeps to authenticated;
grant select, insert, update on public.ingestion_sweeps to service_role;
create policy dashboard_members_read on public.ingestion_sweeps
  for select to authenticated using ((select intelligence_private.dashboard_role()) is not null);

-- 2. Liveness and detail on runs. Null heartbeat = recorded before heartbeats existed.
alter table public.ingestion_runs
  add column heartbeat_at timestamptz,
  add column sweep_id uuid references public.ingestion_sweeps(id),
  add column pages_read integer not null default 0 check (pages_read >= 0),
  -- Up to 50 records that failed, as {"record": DOI or PMID, "stage": "read" or "save"}.
  add column error_detail jsonb not null default '[]'::jsonb check (jsonb_typeof(error_detail) = 'array');
create index ingestion_runs_sweep on public.ingestion_runs (sweep_id);

-- 3. Close runs whose process died. Any feed's next run closes the stale runs of every feed.
create function public.expire_stale_ingestion_runs() returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.ingestion_runs set execution_status = 'failed', completed_at = now(),
    errors = errors || '["Run expired before reporting completion."]'::jsonb
  where execution_status = 'running' and coalesce(heartbeat_at, started_at) < now() - interval '5 minutes';
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- 4. Start a run and return where it should read from, or null when the feed already has a live run.
create function public.begin_source_ingestion(p_source text, p_actor text, p_query_key text, p_days integer) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_source_id uuid;
  v_run_id uuid;
  v_sweep public.ingestion_sweeps;
  v_end date := (now() at time zone 'UTC')::date - 1; -- Only whole days, so a window never changes while it is read.
  v_previous_end date;
begin
  select id into strict v_source_id from public.sources
  where name = p_source and source_type = 'research_registry' and enabled;

  perform pg_advisory_xact_lock(hashtextextended(v_source_id::text, 2));
  perform public.expire_stale_ingestion_runs();

  insert into public.ingestion_runs (source_id, heartbeat_at) values (v_source_id, now())
  on conflict (source_id) where execution_status = 'running' do nothing
  returning id into v_run_id;
  if v_run_id is null then
    return null;
  end if;

  update public.ingestion_sweeps set completed_at = now(), updated_at = now(), superseded = true
  where source_id = v_source_id and completed_at is null and query_key <> p_query_key;

  select * into v_sweep from public.ingestion_sweeps where source_id = v_source_id and completed_at is null;
  if not found then
    select max(window_end) into v_previous_end from public.ingestion_sweeps
    where source_id = v_source_id and query_key = p_query_key and not superseded;
    -- Later windows start three days before the last one ended, to catch records the feed dated late.
    insert into public.ingestion_sweeps (source_id, query_key, window_start, window_end)
    values (v_source_id, p_query_key,
      least(v_end, coalesce(v_previous_end - 3, v_end - greatest(1, least(coalesce(p_days, 30), 366)) + 1)), v_end)
    returning * into v_sweep;
  end if;
  update public.ingestion_runs set sweep_id = v_sweep.id where id = v_run_id;

  insert into public.audit_logs (actor, action, resource_type, resource_id)
  values (p_actor, 'ingestion.started', 'ingestion_run', v_run_id);
  return jsonb_build_object('run_id', v_run_id, 'window_start', v_sweep.window_start, 'window_end', v_sweep.window_end,
    'cursor', v_sweep.cursor, 'matches_read', v_sweep.matches_read, 'stalled_runs', v_sweep.stalled_runs);
end
$$;

-- 5. Save progress after a page: heartbeat, running counts and the next position. Returns false when the run
-- is no longer running (it expired and may have been replaced), so the caller must stop.
create function public.report_ingestion_progress(
  p_id uuid, p_advance boolean, p_cursor text, p_page_matches integer, p_total integer,
  p_collected integer, p_created integer, p_rejected integer, p_filtered integer, p_filter_reasons jsonb,
  p_invalid integer, p_save_failed integer, p_noticed integer, p_error_detail jsonb
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  v_sweep_id uuid;
begin
  update public.ingestion_runs set heartbeat_at = now(), pages_read = pages_read + 1,
    records_collected = p_collected, records_created = p_created, records_rejected = p_rejected,
    records_filtered = p_filtered, filter_reasons = p_filter_reasons, records_invalid = p_invalid,
    records_save_failed = p_save_failed, records_noticed = p_noticed, error_detail = p_error_detail
  where id = p_id and execution_status = 'running'
  returning sweep_id into v_sweep_id;
  if not found then
    return false;
  end if;
  if p_advance then
    update public.ingestion_sweeps set cursor = p_cursor, matches_read = matches_read + p_page_matches,
      matches_total = coalesce(p_total, matches_total), stalled_runs = 0, updated_at = now(),
      completed_at = case when p_cursor is null then now() end
    where id = v_sweep_id and completed_at is null;
  else
    update public.ingestion_sweeps set stalled_runs = stalled_runs + 1, matches_total = coalesce(p_total, matches_total),
      updated_at = now()
    where id = v_sweep_id and completed_at is null;
  end if;
  return true;
end
$$;

revoke all on function public.expire_stale_ingestion_runs(),
  public.begin_source_ingestion(text, text, text, integer),
  public.report_ingestion_progress(uuid, boolean, text, integer, integer, integer, integer, integer, integer, jsonb, integer, integer, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.expire_stale_ingestion_runs(),
  public.begin_source_ingestion(text, text, text, integer),
  public.report_ingestion_progress(uuid, boolean, text, integer, integer, integer, integer, integer, integer, jsonb, integer, integer, integer, jsonb)
  to service_role;

commit;
