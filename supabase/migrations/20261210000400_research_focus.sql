-- Research focus: one pinned question for the week, the owner's current answer, the saved
-- stories that support or conflict with it, and an append-only history of answer changes.
-- Additive only: three new tables and their RPCs.
begin;

create table public.research_questions (
  id uuid primary key default gen_random_uuid(),
  question text not null check (char_length(btrim(question)) between 1 and 300),
  -- Keywords (websearch syntax) used to find related saved stories.
  search_terms text not null check (char_length(btrim(search_terms)) between 1 and 200),
  current_answer text not null default '' check (char_length(current_answer) <= 2000),
  next_test text not null default '' check (char_length(next_test) <= 500),
  status text not null default 'active' check (status in ('active', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  check ((status = 'closed') = (closed_at is not null))
);
-- Only one question can be pinned at a time.
create unique index research_questions_one_active on public.research_questions (status) where status = 'active';

create table public.question_evidence (
  question_id uuid not null references public.research_questions(id) on delete cascade,
  story_id uuid not null references public.stories(id) on delete cascade,
  stance text not null check (stance in ('supports', 'conflicts')),
  note text not null check (char_length(btrim(note)) between 1 and 300),
  added_at timestamptz not null default now(),
  primary key (question_id, story_id)
);
create index question_evidence_story on public.question_evidence (story_id);

create table public.question_revisions (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.research_questions(id) on delete cascade,
  previous_answer text not null,
  new_answer text not null,
  reason text not null check (char_length(btrim(reason)) between 1 and 500),
  story_id uuid references public.stories(id) on delete set null,
  changed_at timestamptz not null default now()
);
create index question_revisions_question on public.question_revisions (question_id, changed_at desc);
create index question_revisions_story on public.question_revisions (story_id) where story_id is not null;

alter table public.research_questions enable row level security;
alter table public.question_evidence enable row level security;
alter table public.question_revisions enable row level security;
revoke all on public.research_questions, public.question_evidence, public.question_revisions
  from public, anon, authenticated, service_role;
grant select on public.research_questions, public.question_evidence, public.question_revisions to authenticated;
grant select, insert, update on public.research_questions to service_role;
grant select, insert, update, delete on public.question_evidence to service_role;
-- Revisions are append-only.
grant select, insert on public.question_revisions to service_role;
create policy dashboard_members_read on public.research_questions
  for select to authenticated using ((select intelligence_private.dashboard_role()) is not null);
create policy dashboard_members_read on public.question_evidence
  for select to authenticated using ((select intelligence_private.dashboard_role()) is not null);
create policy dashboard_members_read on public.question_revisions
  for select to authenticated using ((select intelligence_private.dashboard_role()) is not null);

-- The active question with its evidence and answer history, or null when nothing is pinned.
create function public.get_research_focus() returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'id', q.id, 'question', q.question, 'search_terms', q.search_terms,
    'current_answer', q.current_answer, 'next_test', q.next_test,
    'created_at', q.created_at, 'updated_at', q.updated_at,
    'evidence', coalesce((
      select jsonb_agg(jsonb_build_object(
        'story_id', s.id, 'title', s.title, 'canonical_url', s.canonical_url,
        'date_ist', (s.intelligence_date at time zone 'Asia/Kolkata')::date,
        'stance', e.stance, 'note', e.note, 'added_at', e.added_at
      ) order by e.added_at desc, s.id)
      from public.question_evidence e join public.stories s on s.id = e.story_id
      where e.question_id = q.id
    ), '[]'::jsonb),
    'revisions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'previous_answer', r.previous_answer, 'new_answer', r.new_answer, 'reason', r.reason,
        'story_id', r.story_id, 'story_title', s.title, 'changed_at', r.changed_at
      ) order by r.changed_at desc, r.id)
      from public.question_revisions r left join public.stories s on s.id = r.story_id
      where r.question_id = q.id
    ), '[]'::jsonb)
  )
  from public.research_questions q
  where q.status = 'active'
$$;

-- Creates a question (closing any active one) or updates the active one.
-- Null arguments keep the stored value. Changing the answer needs a reason and writes a revision.
create function public.save_research_focus(
  p_new boolean, p_question text, p_search_terms text, p_answer text, p_next_test text,
  p_reason text, p_story_id uuid, p_actor text, p_question_id uuid default null
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_active public.research_questions%rowtype;
  v_id uuid;
  v_closed uuid;
  v_question text := btrim(replace(p_question, E'\r\n', E'\n'));
  v_terms text := btrim(replace(p_search_terms, E'\r\n', E'\n'));
  v_answer text;
  v_next text;
  v_answer_changed boolean := false;
  v_changed boolean;
begin
  if v_question = '' or v_terms = '' then
    raise exception 'The question and its search terms cannot be blank' using errcode = '22023';
  end if;
  if p_story_id is not null and not exists (select 1 from public.stories where id = p_story_id) then
    raise exception 'Use the ID of a saved story' using errcode = '22023';
  end if;

  -- Browsers send textarea line breaks as CRLF; store one form so an untouched answer compares equal.
  p_answer := replace(p_answer, E'\r\n', E'\n');
  p_next_test := replace(p_next_test, E'\r\n', E'\n');

  select * into v_active from public.research_questions where status = 'active' for update;

  -- An edit names the question it was made against. If that question was closed or replaced since,
  -- refuse, so a stale form cannot revive a closed question or overwrite a newly pinned one.
  if not coalesce(p_new, false) and p_question_id is not null and v_active.id is distinct from p_question_id then
    raise exception 'The pinned question has changed. Reload and try again.' using errcode = '22023';
  end if;

  if coalesce(p_new, false) or v_active.id is null then
    if v_question is null or v_terms is null then
      raise exception 'A new question needs the question and its search terms' using errcode = '22023';
    end if;
    if v_active.id is not null then
      update public.research_questions set status = 'closed', closed_at = now(), updated_at = now()
      where id = v_active.id;
      v_closed := v_active.id;
      insert into public.audit_logs (actor, action, resource_type, resource_id)
      values (p_actor, 'research_focus.closed', 'research_question', v_closed);
    end if;
    insert into public.research_questions (question, search_terms, current_answer, next_test)
    values (v_question, v_terms, coalesce(btrim(p_answer), ''), coalesce(btrim(p_next_test), ''))
    returning id into v_id;
    insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
    values (p_actor, 'research_focus.created', 'research_question', v_id,
      jsonb_build_object('closed_question_id', v_closed));
    return jsonb_build_object('question_id', v_id, 'created', true, 'changed', true,
      'answer_changed', false, 'closed_question_id', v_closed);
  end if;

  v_answer := coalesce(btrim(p_answer), v_active.current_answer);
  v_next := coalesce(btrim(p_next_test), v_active.next_test);
  v_answer_changed := v_answer is distinct from v_active.current_answer;
  if v_answer_changed and coalesce(btrim(p_reason), '') = '' then
    raise exception 'Give a reason when you change the answer' using errcode = '22023';
  end if;

  update public.research_questions set
    question = coalesce(v_question, question), search_terms = coalesce(v_terms, search_terms),
    current_answer = v_answer, next_test = v_next, updated_at = now()
  where id = v_active.id
    and (question, search_terms, current_answer, next_test) is distinct from
      (coalesce(v_question, question), coalesce(v_terms, search_terms), v_answer, v_next);
  v_changed := found;

  if v_answer_changed then
    insert into public.question_revisions (question_id, previous_answer, new_answer, reason, story_id)
    values (v_active.id, v_active.current_answer, v_answer, btrim(p_reason), p_story_id);
  end if;
  if v_changed then
    insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
    values (p_actor, 'research_focus.updated', 'research_question', v_active.id,
      jsonb_build_object('answer_changed', v_answer_changed, 'story_id', case when v_answer_changed then p_story_id end));
  end if;

  return jsonb_build_object('question_id', v_active.id, 'created', false, 'changed', v_changed,
    'answer_changed', v_answer_changed, 'closed_question_id', null);
end
$$;

-- Attaches a saved story to the active question. Re-linking updates its stance and note.
create function public.link_focus_evidence(p_story_id uuid, p_stance text, p_note text, p_actor text)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_question uuid;
  v_changed boolean;
begin
  select id into v_question from public.research_questions where status = 'active';
  if v_question is null then
    raise exception 'Pin a research question before linking evidence' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stories where id = p_story_id) then
    raise exception 'Use the ID of a saved story' using errcode = '22023';
  end if;
  if p_stance is null or p_stance not in ('supports', 'conflicts') then
    raise exception 'Stance must be supports or conflicts' using errcode = '22023';
  end if;

  insert into public.question_evidence as evidence (question_id, story_id, stance, note)
  values (v_question, p_story_id, p_stance, btrim(p_note))
  on conflict (question_id, story_id) do update
    set stance = excluded.stance, note = excluded.note
    where (evidence.stance, evidence.note) is distinct from (excluded.stance, excluded.note);
  v_changed := found;
  if v_changed then
    insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
    values (p_actor, 'research_focus.evidence_linked', 'research_question', v_question,
      jsonb_build_object('story_id', p_story_id, 'stance', p_stance));
  end if;

  return jsonb_build_object('question_id', v_question, 'story_id', p_story_id, 'stance', p_stance, 'changed', v_changed);
end
$$;

create function public.remove_focus_evidence(p_question_id uuid, p_story_id uuid, p_actor text)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_removed boolean;
begin
  delete from public.question_evidence where question_id = p_question_id and story_id = p_story_id;
  v_removed := found;
  if v_removed then
    insert into public.audit_logs (actor, action, resource_type, resource_id, metadata)
    values (p_actor, 'research_focus.evidence_removed', 'research_question', p_question_id,
      jsonb_build_object('story_id', p_story_id));
  end if;
  return jsonb_build_object('removed', v_removed);
end
$$;

create function public.close_research_question(p_question_id uuid, p_actor text)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_closed boolean;
begin
  update public.research_questions set status = 'closed', closed_at = now(), updated_at = now()
  where id = p_question_id and status = 'active';
  v_closed := found;
  if v_closed then
    insert into public.audit_logs (actor, action, resource_type, resource_id)
    values (p_actor, 'research_focus.closed', 'research_question', p_question_id);
  end if;
  return jsonb_build_object('closed', v_closed);
end
$$;

revoke all on function public.get_research_focus(),
  public.save_research_focus(boolean, text, text, text, text, text, uuid, text, uuid),
  public.link_focus_evidence(uuid, text, text, text),
  public.remove_focus_evidence(uuid, uuid, text),
  public.close_research_question(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_research_focus() to authenticated, service_role;
grant execute on function public.save_research_focus(boolean, text, text, text, text, text, uuid, text, uuid),
  public.link_focus_evidence(uuid, text, text, text),
  public.remove_focus_evidence(uuid, uuid, text),
  public.close_research_question(uuid, text)
  to service_role;

commit;
