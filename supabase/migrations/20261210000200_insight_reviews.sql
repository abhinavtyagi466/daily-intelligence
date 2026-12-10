-- Evidence audit: a second model re-grades saved cognition insights against the abstract,
-- and a dashboard operator later confirms whether a disagreement was a real error.
begin;

-- The exact reviewed text. Listing and submitting both call this, so they always agree.
-- jsonb text output is canonical (sorted keys), so the hash only changes when content does.
create function public.insight_content_revision(p_summary text, p_canonical_url text, p_cognition jsonb)
returns text
language sql immutable security invoker set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_array(
    p_cognition->'finding', p_cognition->'practical_takeaway', p_cognition->'caveats', p_cognition->'study',
    p_canonical_url, p_summary
  )::text, 'UTF8')), 'hex')
$$;

create table public.insight_reviews (
  id uuid primary key default gen_random_uuid(),
  story_id uuid not null references public.stories(id) on delete cascade,
  content_revision text not null check (content_revision ~ '^[0-9a-f]{64}$'),
  source_url text not null check (source_url ~ '^https://' and char_length(source_url) <= 2048),
  reviewer text not null check (char_length(reviewer) between 1 and 200),
  connector text not null check (connector in ('chatgpt', 'claude', 'dashboard')),
  independent_grade text not null check (independent_grade in ('weak', 'moderate', 'strong', 'insufficient_evidence')),
  takeaway_supported text not null check (takeaway_supported in ('yes', 'partly', 'no', 'insufficient_evidence')),
  reason text not null check (char_length(btrim(reason)) between 1 and 1000),
  original_grade text not null check (original_grade in ('weak', 'moderate', 'strong')),
  -- insufficient_evidence is a valid outcome, not a disagreement.
  disagrees boolean generated always as (
    independent_grade <> 'insufficient_evidence' and independent_grade <> original_grade
  ) stored,
  resolution text check (resolution in ('material_error', 'no_error')),
  resolution_note text check (resolution_note is null or char_length(btrim(resolution_note)) between 1 and 1000),
  resolved_by text check (resolved_by is null or char_length(resolved_by) between 1 and 200),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (story_id, content_revision, reviewer, connector),
  check ((resolution is null) = (resolved_at is null) and (resolution is null) = (resolved_by is null))
);
create index insight_reviews_story on public.insight_reviews (story_id, created_at desc);
create index insight_reviews_open on public.insight_reviews (created_at desc) where resolution is null;
alter table public.insight_reviews enable row level security;
revoke all on public.insight_reviews from public, anon, authenticated, service_role;
-- Members read the reviews but not who wrote or resolved them; actors stay server-side, as in audit_logs.
grant select (
  id, story_id, content_revision, source_url, connector, independent_grade, takeaway_supported, reason,
  original_grade, disagrees, resolution, resolution_note, resolved_at, created_at
) on public.insight_reviews to authenticated;
grant select, insert, update on public.insight_reviews to service_role;
create policy dashboard_members_read on public.insight_reviews
  for select to authenticated using ((select intelligence_private.dashboard_role()) is not null);

-- Rates count reviews, not insights: each review is one independent grading, so an insight
-- reviewed by both connectors, or again after an edit, contributes each opinion.
-- reviewed_insights counts distinct insights. Disagreement rate uses decided reviews only
-- (insufficient_evidence excluded); the material error rate uses human-resolved reviews.
create function public.get_insight_review_stats() returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with totals as (
    select count(distinct story_id)::integer as reviewed_insights,
      count(*)::integer as reviews,
      count(*) filter (where independent_grade <> 'insufficient_evidence')::integer as decided_reviews,
      count(*) filter (where disagrees)::integer as disagreements,
      count(*) filter (where independent_grade = 'insufficient_evidence')::integer as insufficient_evidence,
      count(*) filter (where takeaway_supported = 'no')::integer as unsupported_takeaways,
      count(*) filter (where resolution is null and (disagrees or takeaway_supported = 'no'))::integer as needs_human_review,
      count(*) filter (where resolution is not null)::integer as human_reviewed,
      count(*) filter (where resolution = 'material_error')::integer as material_errors
    from public.insight_reviews
  )
  select to_jsonb(t) || jsonb_build_object(
    'disagreement_rate', round(t.disagreements::numeric / nullif(t.decided_reviews, 0), 4),
    'material_error_rate', round(t.material_errors::numeric / nullif(t.human_reviewed, 0), 4)
  )
  from totals t
$$;

create function public.list_insights_for_review(p_limit integer, p_show_grade boolean) returns jsonb
language sql volatile security invoker set search_path = ''
as $$
  with insights as (
    select s.id, s.title, s.summary, s.canonical_url, s.ai_profile->'cognition' as cognition,
      public.insight_content_revision(s.summary, s.canonical_url, s.ai_profile->'cognition') as revision
    from public.stories s
    where s.intelligence_kind = 'cognition'
      and s.ai_profile->'cognition'->'study'->>'evidence_strength' in ('weak', 'moderate', 'strong')
  ), ranked as (
    select i.*, row_number() over (order by
      exists (select 1 from public.insight_reviews r where r.story_id = i.id and r.content_revision = i.revision),
      (select max(r.created_at) from public.insight_reviews r where r.story_id = i.id) nulls first,
      random()
    ) as position,
      exists (select 1 from public.insight_reviews r where r.story_id = i.id and r.content_revision = i.revision) as reviewed
    from insights i
  )
  select jsonb_build_object(
    'insights', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'story_id', r.id, 'content_revision', r.revision, 'title', r.title, 'summary', r.summary,
      'source_url', r.canonical_url, 'domain', r.cognition->'domain', 'finding', r.cognition->'finding',
      'practical_takeaway', r.cognition->'practical_takeaway', 'caveats', r.cognition->'caveats',
      'observable_cues', r.cognition->'observable_cues',
      'study', case when coalesce(p_show_grade, false) then r.cognition->'study'
        else (r.cognition->'study') - 'evidence_strength' - 'replication' end,
      'already_reviewed', r.reviewed
    )) order by r.position)
    from ranked r where r.position <= greatest(1, least(coalesce(p_limit, 5), 10))), '[]'::jsonb),
    'stats', public.get_insight_review_stats()
  )
$$;

create function public.submit_insight_review(
  p_story_id uuid, p_content_revision text, p_source_url text, p_independent_grade text,
  p_takeaway_supported text, p_reason text, p_actor text, p_connector text
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_revision text;
  v_grade text;
  v_review public.insight_reviews;
  v_changed boolean;
begin
  -- Hold the story so an edit cannot land between the revision check and the insert.
  select public.insight_content_revision(s.summary, s.canonical_url, s.ai_profile->'cognition'),
    s.ai_profile->'cognition'->'study'->>'evidence_strength'
  into v_revision, v_grade
  from public.stories s
  where s.id = p_story_id and s.intelligence_kind = 'cognition'
  for share;
  if v_revision is null or v_grade is null or v_grade not in ('weak', 'moderate', 'strong') then
    return jsonb_build_object('status', 'not_found', 'changed', false);
  end if;
  if v_revision is distinct from p_content_revision then
    return jsonb_build_object('status', 'stale', 'changed', false);
  end if;

  insert into public.insight_reviews (
    story_id, content_revision, source_url, reviewer, connector, independent_grade, takeaway_supported, reason, original_grade
  ) values (
    p_story_id, p_content_revision, p_source_url, p_actor, p_connector, p_independent_grade, p_takeaway_supported,
    btrim(p_reason), v_grade
  )
  on conflict (story_id, content_revision, reviewer, connector) do nothing
  returning * into v_review;
  v_changed := found;

  if v_changed then
    insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
    values (p_actor, 'insight_review.submitted', 'insight_review', v_review.id, jsonb_build_object(
      'story_id', p_story_id, 'connector', p_connector,
      'independent_grade', p_independent_grade, 'original_grade', v_grade
    ));
  else
    select * into v_review from public.insight_reviews r
    where r.story_id = p_story_id and r.content_revision = p_content_revision
      and r.reviewer = p_actor and r.connector = p_connector;
  end if;

  return jsonb_build_object(
    'status', case when v_changed then 'saved' else 'existing' end,
    'changed', v_changed,
    'review', to_jsonb(v_review) - 'reviewer' - 'resolved_by'
  );
end
$$;

create function public.resolve_insight_review(p_review_id uuid, p_resolution text, p_note text, p_actor text)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_story_id uuid;
  v_changed boolean;
begin
  if p_resolution is null or p_resolution not in ('material_error', 'no_error') then
    raise exception 'Resolve a review as material_error or no_error' using errcode = '22023';
  end if;

  update public.insight_reviews r
  set resolution = p_resolution, resolution_note = v_note, resolved_by = p_actor, resolved_at = now()
  where r.id = p_review_id and (r.resolution, r.resolution_note) is distinct from (p_resolution, v_note)
  returning r.story_id into v_story_id;
  v_changed := found;

  if v_changed then
    insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
    values (p_actor, 'insight_review.resolved', 'insight_review', p_review_id,
      jsonb_build_object('story_id', v_story_id, 'resolution', p_resolution));
  else
    select r.story_id into v_story_id from public.insight_reviews r where r.id = p_review_id;
    if v_story_id is null then
      return jsonb_build_object('status', 'not_found', 'changed', false);
    end if;
  end if;

  return jsonb_build_object('status', 'resolved', 'review_id', p_review_id, 'story_id', v_story_id,
    'resolution', p_resolution, 'changed', v_changed);
end
$$;

-- Reviews for the dashboard: one story's reviews, or every unresolved review that needs a human look.
create function public.get_insight_reviews(p_story_id uuid, p_open_only boolean, p_limit integer) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select coalesce(jsonb_agg(item order by created_at desc, id), '[]'::jsonb)
  from (
    select r.created_at, r.id, jsonb_build_object(
      'id', r.id, 'story_id', r.story_id, 'story_title', s.title,
      'content_revision', r.content_revision,
      'is_current', r.content_revision = public.insight_content_revision(s.summary, s.canonical_url, s.ai_profile->'cognition'),
      'source_url', r.source_url, 'connector', r.connector,
      'independent_grade', r.independent_grade, 'original_grade', r.original_grade,
      'takeaway_supported', r.takeaway_supported, 'reason', r.reason, 'disagrees', r.disagrees,
      'resolution', r.resolution, 'resolution_note', r.resolution_note, 'resolved_at', r.resolved_at,
      'created_at', r.created_at
    ) as item
    from public.insight_reviews r join public.stories s on s.id = r.story_id
    where (p_story_id is null or r.story_id = p_story_id)
      and (not coalesce(p_open_only, false) or (r.resolution is null and (r.disagrees or r.takeaway_supported = 'no')))
    order by r.created_at desc, r.id
    limit greatest(1, least(coalesce(p_limit, 20), 50))
  ) reviews
$$;

revoke all on function public.insight_content_revision(text, text, jsonb),
  public.get_insight_review_stats(),
  public.list_insights_for_review(integer, boolean),
  public.submit_insight_review(uuid, text, text, text, text, text, text, text),
  public.resolve_insight_review(uuid, text, text, text),
  public.get_insight_reviews(uuid, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.insight_content_revision(text, text, jsonb),
  public.get_insight_review_stats(),
  public.get_insight_reviews(uuid, boolean, integer) to authenticated, service_role;
grant execute on function public.list_insights_for_review(integer, boolean),
  public.submit_insight_review(uuid, text, text, text, text, text, text, text),
  public.resolve_insight_review(uuid, text, text, text) to service_role;

commit;
