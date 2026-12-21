-- PHASE 8B: MUTATING TEST, NOT A MIGRATION. Default FAIL-CLOSED.
-- BEFORE ANY SQL: authorized executor GETs Management API
-- https://api.supabase.com/v1/projects/lwkxufnbjrpsehdkfmgy
-- Require HTTP 200 and response.id EXACTLY lwkxufnbjrpsehdkfmgy.
-- Never log credentials. No redirects/fallback/project selection.
-- Verify client V2 gate, scheduler, consumer OFF; STOP host including in-flight
-- transport. SQL cannot prove an idle host is stopped. If unverifiable, ABORT.
-- Substitute attestation values IN MEMORY only after independent verification.
-- Attestation records proof; it is not itself proof of project identity.
-- Send WHOLE script in ONE connection/request to fixed Development query API.
-- Never split/autocommit. Require ROLLBACK acknowledgement, then read-only
-- catalog/count postflight. On error ROLLBACK on SAME connection or close it.
-- No HTTP/prepare action/recipient discovery/notifications/SMS/push.
begin;
set local statement_timeout='45s';
set local lock_timeout='3s';
create temporary table phase8b_attestation(project_ref text,verified_at timestamptz,
 identity_verified boolean,client_gate_off boolean,scheduler_off boolean,
 consumer_off boolean,host_stopped boolean) on commit drop;
insert into phase8b_attestation values(null,null,false,false,false,false,false);
do $$ declare p pg_temp.phase8b_attestation%rowtype; begin
 select a.* into strict p from pg_temp.phase8b_attestation a;
 if p.project_ref is distinct from 'lwkxufnbjrpsehdkfmgy' or p.verified_at is null
 or p.verified_at < clock_timestamp()-interval '5 minutes' or p.verified_at>clock_timestamp()
 or p.identity_verified is distinct from true or p.client_gate_off is distinct from true
 or p.scheduler_off is distinct from true or p.consumer_off is distinct from true
 or p.host_stopped is distinct from true then raise exception 'BLOCKER: identity/dormancy/host STOP proofs required'; end if;
 if current_setting('server_version_num')::integer not between 170000 and 179999
 or to_regclass('cron.job') is null
 or to_regprocedure('public.start_my_safety_watchdog_v2(uuid,text,integer,integer,integer)') is null
 or to_regprocedure('public.create_or_reuse_my_sos_v2(uuid,double precision,double precision,double precision,timestamptz)') is null
 or to_regprocedure('public.process_safety_watchdog_v2(uuid)') is null
 or to_regprocedure('public.finish_my_sos_v2(uuid,text)') is null
 then raise exception 'BLOCKER: PostgreSQL 17 / prerequisite migrations required'; end if;
 if to_regclass('public.safety_watchdog_v2_runner_control') is not null
 or to_regclass('public.safety_watchdog_v2_sessions') is not null
 or to_regprocedure('public.process_next_safety_watchdog_v2(uuid)') is not null
 or to_regclass('public.safety_sos_v2_test_fixture') is not null
 then raise exception 'BLOCKER: runner installed / fixture residues'; end if;
 if exists(select 1 from cron.job j where j.active and j.command ~* '(watchdog|safety_sos_v2)')
 then raise exception 'BLOCKER: active safety cron'; end if;
 if exists(select 1 from pg_catalog.pg_stat_activity a where a.pid<>pg_backend_pid()
 and a.datname=current_database() and a.state in ('active','idle in transaction')
 and a.query ~* '(safety_watchdog|safety_sos_v2|create_or_reuse_my_sos_v2)')
 then raise exception 'BLOCKER: in-flight safety operation'; end if;
end $$;
lock table public.safety_watchdog_sessions,public.safety_watchdog_outbox,
 public.safety_watchdog_deliveries,public.safety_sos_v2_accounts,
 public.safety_sos_v2_operations,public.safety_watchdog_v2_resolutions in access exclusive mode;
do $$ begin
 if exists(select 1 from public.safety_watchdog_sessions) or exists(select 1 from public.safety_watchdog_outbox)
 or exists(select 1 from public.safety_watchdog_deliveries) or exists(select 1 from public.safety_sos_v2_accounts)
 or exists(select 1 from public.safety_sos_v2_operations) or exists(select 1 from public.safety_watchdog_v2_resolutions)
 then raise exception 'BLOCKER: nonempty safety state / residual fixture'; end if;
 if exists(select 1 from pg_catalog.pg_trigger t where not t.tgisinternal
 and t.tgrelid in ('public.sos'::regclass,'public.safety_watchdog_sessions'::regclass,
 'public.safety_watchdog_outbox'::regclass,'public.safety_watchdog_deliveries'::regclass,
 'public.safety_sos_v2_accounts'::regclass,'public.safety_sos_v2_operations'::regclass,
 'public.safety_watchdog_v2_resolutions'::regclass)
 and (t.tgfoid not in (
   'public.set_updated_at()'::regprocedure,
   'public.expire_nearby_alerts_on_sos_terminal()'::regprocedure,
   'public.safety_sos_v2_immutable_journal()'::regprocedure)
 or pg_get_functiondef(t.tgfoid) ~* '(http|net[.]|dblink|cron[.])'))
 then raise exception 'BLOCKER: possible external trigger effects'; end if;
end $$;
-- BEGIN EMBEDDED RUNNER DDL
-- Dormant, additive iOS/V2 pilot. No cron, HTTP or legacy replacement.
create table public.safety_watchdog_v2_runner_control (
 singleton boolean primary key default true check(singleton),
 processor_enabled boolean not null default false,
 consumer_enabled boolean not null default false,
 pilot_user_id uuid references public.safety_sos_v2_accounts(user_id),
 check(not (processor_enabled or consumer_enabled) or pilot_user_id is not null)
);
insert into public.safety_watchdog_v2_runner_control(singleton) values(true);
-- Provenance is recorded ONLY by the dedicated V2 start; no legacy backfill.
create table public.safety_watchdog_v2_sessions (
 session_id uuid primary key references public.safety_watchdog_sessions(id) on delete cascade,
 user_id uuid not null references public.profiles(id) on delete cascade
);
create index safety_watchdog_v2_sessions_owner on public.safety_watchdog_v2_sessions(user_id,session_id);
alter table public.safety_watchdog_v2_runner_control enable row level security;
alter table public.safety_watchdog_v2_sessions enable row level security;
revoke all on public.safety_watchdog_v2_runner_control,public.safety_watchdog_v2_sessions from public,anon,authenticated,service_role;

create or replace function public.start_my_safety_watchdog_v2(p_request_id uuid, p_mode text, p_duration_minutes integer, p_repeat_interval_minutes integer, p_repeat_total integer default 1)
returns public.safety_watchdog_sessions
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_row public.safety_watchdog_sessions%rowtype;
  v_now timestamptz;
begin
  if v_actor is null then raise exception 'Authentication required.' using errcode = '28000'; end if;
  if p_request_id is null or p_mode is null or p_mode not in ('CHECKPOINT', 'HOME_RETURN')
    or p_duration_minutes is null or p_duration_minutes not between 1 and 10080
    or (p_mode = 'CHECKPOINT' and p_duration_minutes > 779)
    or p_repeat_total is null or p_repeat_total not between 1 and 10
    or (p_mode = 'HOME_RETURN' and p_repeat_total <> 1) then
    raise exception 'Invalid watchdog configuration.' using errcode = '22023';
  end if;
  if p_repeat_interval_minutes is null or p_repeat_interval_minutes not between 1 and 10080
    or (p_mode = 'CHECKPOINT' and p_repeat_interval_minutes > 779)
    or (p_mode = 'HOME_RETURN' and p_repeat_interval_minutes <> p_duration_minutes) then
    raise exception 'Invalid repeat interval.' using errcode = '22023';
  end if;
  perform public.safety_sos_v2_lock_account(v_actor);
  select s.* into v_row from public.safety_watchdog_sessions s where s.user_id = v_actor and s.request_id = p_request_id;
  if found then
    if v_row.mode <> p_mode or v_row.duration_minutes <> p_duration_minutes or v_row.repeat_total <> p_repeat_total or v_row.repeat_interval_minutes <> p_repeat_interval_minutes then
      raise exception 'Request identifier reused.' using errcode = '22023';
    end if;
    if not exists(select 1 from public.safety_watchdog_v2_sessions m where m.session_id=v_row.id and m.user_id=v_actor) then
      raise exception 'Legacy session cannot enter V2 runner.' using errcode='55000';
    end if;
    return v_row; -- Even a terminal session is never re-armed by a retry.
  end if;
  if exists (select 1 from public.sos s where s.user_id = v_actor and s.status in ('open', 'accepted')) then
    raise exception 'SOS already active.' using errcode = '55000';
  end if;
  -- Bound start/cancel churn without pruning durable idempotency records.
  if (select count(*) from public.safety_watchdog_sessions s where s.user_id = v_actor and s.created_at > clock_timestamp() - interval '1 hour') >= 30 then
    raise exception 'Watchdog start rate exceeded.' using errcode = '54000';
  end if;
  v_now := clock_timestamp();
  insert into public.safety_watchdog_sessions(user_id, request_id, mode, duration_minutes, repeat_interval_minutes, repeat_total, created_at, updated_at, next_check_at, confirmation_deadline_at)
  values(v_actor, p_request_id, p_mode, p_duration_minutes, p_repeat_interval_minutes, p_repeat_total, v_now, v_now,
    v_now + make_interval(mins => p_duration_minutes), v_now + make_interval(mins => p_duration_minutes) + interval '30 seconds')
  returning * into v_row;
  insert into public.safety_watchdog_v2_sessions(session_id,user_id) values(v_row.id,v_actor);
  return v_row;
end;
$$;

-- Every dedicated worker RPC uses the same control/account scope. Shared row
-- locks make disabling control/account wait for the current DB operation.
create function public.safety_watchdog_v2_runner_scope(p_user_id uuid,p_consumer boolean)
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare c public.safety_watchdog_v2_runner_control%rowtype;
begin
 select x.* into c from public.safety_watchdog_v2_runner_control x where x.singleton for share;
 if not found or p_user_id is null or c.pilot_user_id is distinct from p_user_id
 or not (case when p_consumer then c.consumer_enabled else c.processor_enabled end) then return false; end if;
 if not pg_try_advisory_xact_lock(hashtextextended('watchdog-owner:'||p_user_id::text,0)) then
   raise exception 'Safety account busy; retry transaction.' using errcode='40001';
 end if;
 perform 1 from public.safety_sos_v2_accounts a where a.user_id=p_user_id and a.enabled for share;
 return found;
end;
$$;
create function public.safety_watchdog_v2_event_matches(p_event_id uuid,p_user_id uuid)
returns boolean language sql security definer set search_path=pg_catalog,pg_temp as $$
 select exists(select 1 from public.safety_watchdog_outbox o
 join public.safety_watchdog_sessions w on w.id=o.session_id
 join public.safety_watchdog_v2_sessions m on m.session_id=w.id and m.user_id=w.user_id
 where o.id=p_event_id and w.user_id=p_user_id and (
 o.kind='SAFETY_CHECK_DUE' or exists(
 select 1 from public.safety_watchdog_v2_resolutions r
 join public.safety_sos_v2_operations j on j.operation_id=r.operation_id
 where r.session_id=w.id and r.generation=o.generation and r.user_id=p_user_id
 and r.outcome='ESCALATED' and j.user_id=p_user_id and j.origin='watchdog' and j.result='created'
 and j.canonical_sos_id=r.canonical_sos_id and r.canonical_sos_id=w.sos_id)))
$$;
create function public.process_next_safety_watchdog_v2(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare target uuid;
begin
 if not public.safety_watchdog_v2_runner_scope(p_user_id,false) then return jsonb_build_object('outcome','disabled'); end if;
 select w.id into target from public.safety_watchdog_sessions w
 join public.safety_watchdog_v2_sessions m on m.session_id=w.id and m.user_id=w.user_id
 where w.user_id=p_user_id and w.state in ('ACTIVE','AWAITING_CONFIRMATION')
 and greatest(w.retry_after,case when w.state='ACTIVE' then w.next_check_at else w.confirmation_deadline_at end)<=clock_timestamp()
 order by w.next_check_at,w.id limit 1 for update of w skip locked;
 if not found then return jsonb_build_object('outcome','idle'); end if;
 return public.process_safety_watchdog_v2(target);
end;
$$;

create or replace function public.claim_safety_watchdog_outbox_v2(p_user_id uuid,p_claim_id uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare v_event public.safety_watchdog_outbox%rowtype; v_session public.safety_watchdog_sessions%rowtype;
begin
  if not public.safety_watchdog_v2_runner_scope(p_user_id,true) then return null; end if;
  if p_claim_id is null then raise exception 'Claim required.' using errcode = '22023'; end if;
  -- Bounded recovery/observability for workers that died without calling finish.
  with stale as (
    select o.id from public.safety_watchdog_outbox o
    where public.safety_watchdog_v2_event_matches(o.id,p_user_id) and o.state in ('CLAIMED', 'ATTEMPTED') and o.lease_until < clock_timestamp()
      and (o.state = 'ATTEMPTED' or o.attempts >= 5)
    order by o.lease_until limit 100 for update skip locked
  )
  update public.safety_watchdog_outbox o set state = case when o.state = 'ATTEMPTED' then 'UNKNOWN' else 'FAILED' end
    from stale where o.id = stale.id;
  select o.* into v_event from public.safety_watchdog_outbox o
    where public.safety_watchdog_v2_event_matches(o.id,p_user_id) and o.state in ('PENDING', 'CLAIMED') and o.available_at <= clock_timestamp()
      and (o.lease_until is null or o.lease_until < clock_timestamp()) and o.attempts < 5
    order by o.available_at, o.id limit 1 for update skip locked;
  if not found then return null; end if;
  select s.* into v_session from public.safety_watchdog_sessions s where s.id = v_event.session_id;
  if v_event.kind = 'SAFETY_CHECK_DUE' and (v_session.state <> 'AWAITING_CONFIRMATION' or v_session.generation <> v_event.generation or clock_timestamp() >= v_session.confirmation_deadline_at) then
    update public.safety_watchdog_outbox o set state = 'OBSOLETE' where o.id = v_event.id;
    return null;
  end if;
  update public.safety_watchdog_outbox o set state = 'CLAIMED', claim_id = p_claim_id,
    lease_until = clock_timestamp() + interval '2 minutes', attempts = o.attempts + 1 where o.id = v_event.id;
  return jsonb_build_object('id', v_event.id, 'kind', v_event.kind, 'sessionId', v_session.id,
    'generation', v_event.generation, 'mode', v_session.mode, 'ownerId', v_session.user_id,
    'sosId', v_session.sos_id, 'deadline', v_session.confirmation_deadline_at);
end;
$$;
create or replace function public.claim_safety_watchdog_delivery_v2(p_user_id uuid,p_claim_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare v_d public.safety_watchdog_deliveries%rowtype; v_o public.safety_watchdog_outbox%rowtype; v_s public.safety_watchdog_sessions%rowtype;
begin
  if not public.safety_watchdog_v2_runner_scope(p_user_id,true) then return null; end if;
  if p_claim_id is null then raise exception 'Claim required.' using errcode='22023'; end if;
  with stale as (
    select d.id from public.safety_watchdog_deliveries d
      where public.safety_watchdog_v2_event_matches(d.event_id,p_user_id) and d.state in ('CLAIMED','ATTEMPTED') and d.lease_until<clock_timestamp()
      and (d.state='ATTEMPTED' or d.attempts>=5)
      order by d.lease_until limit 100 for update skip locked
  ) update public.safety_watchdog_deliveries d set state=case when d.state='ATTEMPTED' then 'UNKNOWN' else 'FAILED' end
    from stale where d.id=stale.id;
  select d.* into v_d from public.safety_watchdog_deliveries d
    where public.safety_watchdog_v2_event_matches(d.event_id,p_user_id) and d.state in ('PENDING','CLAIMED') and d.available_at<=clock_timestamp()
      and (d.lease_until is null or d.lease_until<clock_timestamp()) and d.attempts<5
    order by d.available_at,d.id limit 1 for update skip locked;
  if not found then return null; end if;
  select o.* into v_o from public.safety_watchdog_outbox o where o.id=v_d.event_id;
  select s.* into v_s from public.safety_watchdog_sessions s where s.id=v_o.session_id;
  update public.safety_watchdog_deliveries d set state='CLAIMED',claim_id=p_claim_id,
    lease_until=clock_timestamp()+interval '2 minutes',attempts=d.attempts+1 where d.id=v_d.id;
  return jsonb_build_object('deliveryId',v_d.id,'recipientHash',v_d.recipient_hash,'id',v_o.id,
    'kind',v_o.kind,'sessionId',v_s.id,'generation',v_o.generation,'mode',v_s.mode,
    'ownerId',v_s.user_id,'sosId',v_s.sos_id,'deadline',v_s.confirmation_deadline_at);
end;
$$;

-- Explicit event mutation adapters. Revalidate owner/provenance before invoking
-- old SINGLE-ID helpers; NEVER call a legacy global claim/reconcile.
create function public.stage_safety_watchdog_deliveries_v2(p_user_id uuid,p_event_id uuid,p_claim_id uuid,p_hashes text[])
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if not public.safety_watchdog_v2_runner_scope(p_user_id,true)
 or not public.safety_watchdog_v2_event_matches(p_event_id,p_user_id) then return false; end if;
 perform 1 from public.safety_watchdog_sessions w join public.safety_watchdog_outbox o on o.session_id=w.id
 where o.id=p_event_id and w.user_id=p_user_id for update of w;
 return public.stage_safety_watchdog_deliveries(p_event_id,p_claim_id,p_hashes);
end;
$$;
create function public.finish_safety_watchdog_outbox_v2(p_user_id uuid,p_event_id uuid,p_claim_id uuid,p_action text)
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if not public.safety_watchdog_v2_runner_scope(p_user_id,true)
 or not public.safety_watchdog_v2_event_matches(p_event_id,p_user_id) then return false; end if;
 return public.finish_safety_watchdog_outbox(p_event_id,p_claim_id,p_action);
end;
$$;
create function public.finish_safety_watchdog_delivery_v2(p_user_id uuid,p_delivery_id uuid,p_claim_id uuid,p_action text)
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare target uuid;
begin
 if not public.safety_watchdog_v2_runner_scope(p_user_id,true) then return false; end if;
 select d.event_id into target from public.safety_watchdog_deliveries d where d.id=p_delivery_id;
 if not public.safety_watchdog_v2_event_matches(target,p_user_id) then return false; end if;
 return public.finish_safety_watchdog_delivery(p_delivery_id,p_claim_id,p_action);
end;
$$;

create or replace function public.reconcile_safety_watchdog_deliveries_v2(p_user_id uuid)
returns integer language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare v_o public.safety_watchdog_outbox%rowtype; v_sos uuid; v_state text; v_count integer:=0;
begin
  if not public.safety_watchdog_v2_runner_scope(p_user_id,true) then return 0; end if;
  for v_o in select o.* from public.safety_watchdog_outbox o where public.safety_watchdog_v2_event_matches(o.id,p_user_id) and o.state='JOURNALED'
    and not exists(select 1 from public.safety_watchdog_deliveries d where d.event_id=o.id and d.state in ('PENDING','CLAIMED','ATTEMPTED'))
    order by o.created_at limit 100 for update skip locked
  loop
    select case when bool_and(d.state='ACCEPTED') then 'ACCEPTED'
      when bool_or(d.state='UNKNOWN') then 'UNKNOWN' else 'FAILED' end into v_state
      from public.safety_watchdog_deliveries d where d.event_id=v_o.id;
    if v_o.kind='SOS_DISPATCH' and v_state='ACCEPTED' then
      select s.sos_id into v_sos from public.safety_watchdog_sessions s where s.id=v_o.session_id;
      if not public.complete_sos_push_dispatch(v_sos,v_o.claim_id) then continue; end if;
    end if;
    update public.safety_watchdog_outbox o set state=coalesce(v_state,'FAILED') where o.id=v_o.id;
    v_count:=v_count+1;
  end loop;
  return v_count;
end;
$$;

create function public.safety_watchdog_v2_dispatch_action(p_user_id uuid,p_sos_id uuid,p_action text,p_claim_id uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if not public.safety_watchdog_v2_runner_scope(p_user_id,true) then return to_jsonb('unavailable'::text); end if;
 if not exists(select 1 from public.safety_watchdog_outbox o
 join public.safety_watchdog_sessions w on w.id=o.session_id
 where w.sos_id=p_sos_id and o.kind='SOS_DISPATCH'
 and public.safety_watchdog_v2_event_matches(o.id,p_user_id)) then
   raise exception 'V2 dispatch unavailable.' using errcode='42501';
 end if;
 if p_action='claim' then return to_jsonb(public.claim_sos_push_dispatch(p_sos_id,p_claim_id));
 elsif p_action='release' then return to_jsonb(public.release_sos_push_dispatch(p_sos_id,p_claim_id));
 elsif p_action='prepare' then
   return coalesce((select jsonb_agg(to_jsonb(r)) from public.prepare_sos_delivery(p_sos_id) r),'[]'::jsonb);
 else raise exception 'Invalid action.' using errcode='22023'; end if;
end;
$$;
revoke all on function public.safety_watchdog_v2_runner_scope(uuid,boolean),
 public.safety_watchdog_v2_event_matches(uuid,uuid),
 public.process_next_safety_watchdog_v2(uuid),
 public.claim_safety_watchdog_outbox_v2(uuid,uuid),
 public.claim_safety_watchdog_delivery_v2(uuid,uuid),
 public.stage_safety_watchdog_deliveries_v2(uuid,uuid,uuid,text[]),
 public.finish_safety_watchdog_outbox_v2(uuid,uuid,uuid,text),
 public.finish_safety_watchdog_delivery_v2(uuid,uuid,uuid,text),
 public.reconcile_safety_watchdog_deliveries_v2(uuid),
 public.safety_watchdog_v2_dispatch_action(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.process_next_safety_watchdog_v2(uuid),
 public.claim_safety_watchdog_outbox_v2(uuid,uuid),
 public.claim_safety_watchdog_delivery_v2(uuid,uuid),
 public.stage_safety_watchdog_deliveries_v2(uuid,uuid,uuid,text[]),
 public.finish_safety_watchdog_outbox_v2(uuid,uuid,uuid,text),
 public.finish_safety_watchdog_delivery_v2(uuid,uuid,uuid,text),
 public.reconcile_safety_watchdog_deliveries_v2(uuid),
 public.safety_watchdog_v2_dispatch_action(uuid,uuid,text,uuid) to service_role;

-- END EMBEDDED RUNNER DDL
lock table public.safety_watchdog_sessions,public.safety_watchdog_outbox,
 public.safety_watchdog_deliveries,public.safety_sos_v2_accounts,
 public.safety_sos_v2_operations,public.safety_watchdog_v2_resolutions,
 public.safety_watchdog_v2_sessions,public.safety_watchdog_v2_runner_control in access exclusive mode;
do $$ begin
 if exists(select 1 from public.safety_watchdog_sessions) or exists(select 1 from public.safety_sos_v2_accounts)
 or exists(select 1 from public.safety_sos_v2_operations) or exists(select 1 from public.safety_watchdog_outbox)
 or exists(select 1 from public.safety_watchdog_v2_runner_control c where c.processor_enabled or c.consumer_enabled)
 then raise exception 'Empty dormant Development required'; end if;
end $$;
create temporary table pilot_test(key text primary key,id uuid not null) on commit drop;
insert into pilot_test select 'a',u.id from auth.users u join public.profiles p on p.id=u.id where u.email='phase7c-test-a@example.com';
insert into pilot_test select 'b',u.id from auth.users u join public.profiles p on p.id=u.id where u.email='phase7c-test-b@example.com';
do $$ begin
 if (select count(*) from pilot_test) is distinct from 2 or exists(select 1 from public.sos s join pilot_test t on t.id=s.user_id where s.status in ('open','accepted'))
 then raise exception 'Two dedicated idle test accounts required'; end if;
 if has_function_privilege('authenticated','public.process_next_safety_watchdog_v2(uuid)','EXECUTE') is distinct from false
 or has_function_privilege('anon','public.claim_safety_watchdog_outbox_v2(uuid,uuid)','EXECUTE') is distinct from false
 then raise exception 'Worker privilege exposed'; end if;
end $$;
grant select,insert on pilot_test to authenticated,service_role;
insert into public.safety_sos_v2_accounts(user_id,enabled) select t.id,true from pilot_test t;
select set_config('request.jwt.claim.sub',(select t.id::text from pilot_test t where t.key='a'),true);
set local role authenticated;
do $$ declare w public.safety_watchdog_sessions; begin
 w:=public.start_my_safety_watchdog_v2(gen_random_uuid(),'CHECKPOINT',10,30,3);
 insert into pg_temp.pilot_test values('v2',w.id),('operation',w.operation_id);
end $$;
reset role;
-- Same-account LEGACY terminal fixture and unrelated legacy active fixture.
with d as(select clock_timestamp()-interval '1 second' as t1)
insert into public.safety_watchdog_sessions(user_id,request_id,mode,duration_minutes,repeat_interval_minutes,
 state,cancelled_at,next_check_at,confirmation_deadline_at)
select t.id,gen_random_uuid(),'CHECKPOINT',1,1,case when t.key='a' then 'CANCELLED' else 'ACTIVE' end,
 case when t.key='a' then clock_timestamp() else null end,d.t1,d.t1+interval '30 seconds'
from pilot_test t cross join d where t.key in ('a','b');
insert into public.safety_watchdog_outbox(session_id,generation,kind,state)
select w.id,1,'SAFETY_CHECK_DUE','JOURNALED' from public.safety_watchdog_sessions w where w.id is distinct from (select t.id from pilot_test t where t.key='v2');
insert into public.safety_watchdog_deliveries(event_id,recipient_hash,state,lease_until)
select o.id,repeat('b',64),'ATTEMPTED',clock_timestamp()-interval '1 second' from public.safety_watchdog_outbox o;
create temporary table excluded_snapshot on commit drop as
select jsonb_build_object('sessions',(select jsonb_agg(to_jsonb(w) order by w.id) from public.safety_watchdog_sessions w where w.id is distinct from (select t.id from pilot_test t where t.key='v2')),
 'outbox',(select jsonb_agg(to_jsonb(o) order by o.id) from public.safety_watchdog_outbox o),
 'deliveries',(select jsonb_agg(to_jsonb(d) order by d.id) from public.safety_watchdog_deliveries d)) as value;
with d as(select clock_timestamp()-interval '1 second' as t1)
update public.safety_watchdog_sessions w set next_check_at=d.t1,confirmation_deadline_at=d.t1+interval '30 seconds'
from d where w.id=(select t.id from pilot_test t where t.key='v2');
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='a'))->>'outcome' is distinct from 'disabled'
 or public.claim_safety_watchdog_outbox_v2((select t.id from pg_temp.pilot_test t where t.key='a'),gen_random_uuid()) is not null
 then raise exception 'Gate OFF effects'; end if;
end $$;
reset role;
update public.safety_watchdog_v2_runner_control set pilot_user_id=(select t.id from pilot_test t where t.key='a'),processor_enabled=true,consumer_enabled=true;
update public.safety_sos_v2_accounts a set enabled=false where a.user_id=(select t.id from pilot_test t where t.key='a');
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='a'))->>'outcome' is distinct from 'disabled'
 or public.claim_safety_watchdog_delivery_v2((select t.id from pg_temp.pilot_test t where t.key='a'),gen_random_uuid()) is not null
 then raise exception 'Disabled account effects'; end if;
end $$;
reset role;
update public.safety_sos_v2_accounts a set enabled=true where a.user_id=(select t.id from pilot_test t where t.key='a');
delete from public.safety_sos_v2_accounts a where a.user_id=(select t.id from pilot_test t where t.key='b');
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='b'))->>'outcome' is distinct from 'disabled'
 or public.claim_safety_watchdog_outbox_v2((select t.id from pg_temp.pilot_test t where t.key='b'),gen_random_uuid()) is not null
 then raise exception 'Non-allowlisted account effects'; end if;
end $$;
reset role;
insert into public.safety_sos_v2_accounts(user_id,enabled) select t.id,true from pilot_test t where t.key='b';
-- A provenance marker with the wrong owner must not authorize processing.
update public.safety_watchdog_v2_sessions m set user_id=(select t.id from pilot_test t where t.key='b')
where m.session_id=(select t.id from pilot_test t where t.key='v2');
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='a'))->>'outcome' is distinct from 'idle'
 then raise exception 'Mismatched provenance owner processed'; end if;
end $$;
reset role;
update public.safety_watchdog_v2_sessions m set user_id=(select t.id from pilot_test t where t.key='a')
where m.session_id=(select t.id from pilot_test t where t.key='v2');
set local role service_role;
do $$ declare actor uuid:=(select t.id from pg_temp.pilot_test t where t.key='a'); ev jsonb; de jsonb; c uuid:=gen_random_uuid(); dc uuid:=gen_random_uuid(); begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='b'))->>'outcome' is distinct from 'disabled' then raise exception 'Different pilot processed'; end if;
 if public.process_next_safety_watchdog_v2(actor)->>'outcome' is distinct from 'awaiting_confirmation' then raise exception 'Enabled V2 not processed'; end if;
 ev:=public.claim_safety_watchdog_outbox_v2(actor,c);
 if ev is null or ev->>'id' is null or ev->>'ownerId' is distinct from actor::text
 or ev->>'generation' is distinct from '1'
 or ev->>'sessionId' is distinct from (select t.id::text from pg_temp.pilot_test t where t.key='v2') then raise exception 'Legacy event claimed'; end if;
 if (public.stage_safety_watchdog_deliveries_v2(actor,(ev->>'id')::uuid,c,array[repeat('a',64)])) is distinct from true then raise exception 'Scoped stage failed'; end if;
 de:=public.claim_safety_watchdog_delivery_v2(actor,dc);
 if de is null or de->>'deliveryId' is null or de->>'ownerId' is distinct from actor::text
 or de->>'id' is distinct from ev->>'id' then raise exception 'Legacy delivery claimed'; end if;
 if (public.finish_safety_watchdog_delivery_v2((select t.id from pg_temp.pilot_test t where t.key='b'),(de->>'deliveryId')::uuid,dc,'attempt')) is distinct from false then raise exception 'Cross account mutation'; end if;
 if (public.finish_safety_watchdog_delivery_v2(actor,(de->>'deliveryId')::uuid,dc,'attempt')) is distinct from true then raise exception 'Attempt failed'; end if;
 if (public.finish_safety_watchdog_delivery_v2(actor,(de->>'deliveryId')::uuid,dc,'unknown')) is distinct from true then raise exception 'Unknown failed'; end if;
 if public.claim_safety_watchdog_delivery_v2(actor,gen_random_uuid()) is not null then raise exception 'Unknown retried'; end if;
 if public.reconcile_safety_watchdog_deliveries_v2(actor) is distinct from 1 then raise exception 'Scoped reconciliation failed'; end if;
end $$;
reset role;
do $$ begin
 if not exists(select 1 from public.safety_watchdog_outbox o join public.safety_watchdog_deliveries d on d.event_id=o.id
 where o.session_id=(select t.id from pilot_test t where t.key='v2') and o.state='UNKNOWN' and d.state='UNKNOWN')
 then raise exception 'UNKNOWN journal result missing'; end if;
end $$;
-- Prove ALL excluded stale deliveries/events/session rows remained byte-identical.
do $$ declare actual jsonb; begin
 actual:=jsonb_build_object('sessions',(select jsonb_agg(to_jsonb(w) order by w.id) from public.safety_watchdog_sessions w where w.id is distinct from (select t.id from pilot_test t where t.key='v2')),
 'outbox',(select jsonb_agg(to_jsonb(o) order by o.id) from public.safety_watchdog_outbox o where o.session_id is distinct from (select t.id from pilot_test t where t.key='v2')),
 'deliveries',(select jsonb_agg(to_jsonb(d) order by d.id) from public.safety_watchdog_deliveries d join public.safety_watchdog_outbox o on o.id=d.event_id where o.session_id is distinct from (select t.id from pilot_test t where t.key='v2')));
 if actual is distinct from (select s.value from excluded_snapshot s) then raise exception 'Legacy rows modified'; end if;
end $$;
with d as(select clock_timestamp()-interval '31 seconds' as t1)
update public.safety_watchdog_sessions w set next_check_at=d.t1,confirmation_deadline_at=d.t1+interval '30 seconds'
from d where w.id=(select t.id from pilot_test t where t.key='v2');
set local role service_role;
do $$ declare actor uuid:=(select t.id from pg_temp.pilot_test t where t.key='a'); j jsonb; begin
 j:=public.process_next_safety_watchdog_v2(actor);
 if j->>'outcome' is distinct from 'created' then raise exception 'T2 not created'; end if;
 insert into pg_temp.pilot_test values('sos',(j->>'sos_id')::uuid);
 if public.process_next_safety_watchdog_v2(actor)->>'outcome' is distinct from 'idle' then raise exception 'Terminal session retried'; end if;
end $$;
reset role;
do $$ begin
 if (select count(*) from public.sos s where s.user_id=(select t.id from pilot_test t where t.key='a') and s.status in ('open','accepted')) is distinct from 1
 or (select count(*) from public.safety_watchdog_outbox o where o.kind='SOS_DISPATCH') is distinct from 1 then raise exception 'Duplicate SOS/dispatch'; end if;
end $$;
-- Synthetic SOS dispatch journal, never real transport.
set local role service_role;
do $$ declare actor uuid:=(select t.id from pg_temp.pilot_test t where t.key='a');
 target_sos uuid:=(select t.id from pg_temp.pilot_test t where t.key='sos');
 ev jsonb; de jsonb; c uuid:=gen_random_uuid(); dc uuid:=gen_random_uuid(); begin
 ev:=public.claim_safety_watchdog_outbox_v2(actor,c);
 if ev is null or ev->>'id' is null or ev->>'kind' is distinct from 'SOS_DISPATCH'
 or ev->>'ownerId' is distinct from actor::text or ev->>'sosId' is distinct from target_sos::text
 or ev->>'generation' is distinct from '1' then raise exception 'Dispatch identity mismatch'; end if;
 if public.safety_watchdog_v2_dispatch_action((select t.id from pg_temp.pilot_test t where t.key='b'),target_sos,'claim',c)
 is distinct from to_jsonb('unavailable'::text) then raise exception 'Cross-account dispatch'; end if;
 if public.safety_watchdog_v2_dispatch_action(actor,target_sos,'claim',c) is distinct from to_jsonb('claimed'::text)
 then raise exception 'Reservation failed'; end if;
 if public.stage_safety_watchdog_deliveries_v2(actor,(ev->>'id')::uuid,c,array[repeat('c',64)]) is distinct from true
 or public.stage_safety_watchdog_deliveries_v2(actor,(ev->>'id')::uuid,c,array[repeat('c',64)]) is distinct from true
 then raise exception 'Stage/replay failed'; end if;
 if public.finish_safety_watchdog_outbox_v2(actor,(ev->>'id')::uuid,gen_random_uuid(),'accepted') is distinct from false
 then raise exception 'Wrong outbox claim accepted'; end if;
 de:=public.claim_safety_watchdog_delivery_v2(actor,dc);
 if de is null or de->>'deliveryId' is null or de->>'id' is distinct from ev->>'id'
 or de->>'ownerId' is distinct from actor::text then raise exception 'Delivery identity mismatch'; end if;
 if public.finish_safety_watchdog_delivery_v2(actor,(de->>'deliveryId')::uuid,gen_random_uuid(),'attempt') is distinct from false
 then raise exception 'Wrong delivery claim accepted'; end if;
 if public.finish_safety_watchdog_delivery_v2(actor,(de->>'deliveryId')::uuid,dc,'attempt') is distinct from true
 or public.finish_safety_watchdog_delivery_v2(actor,(de->>'deliveryId')::uuid,dc,'accepted') is distinct from true
 then raise exception 'Synthetic attempt/ACK failed'; end if;
 if public.reconcile_safety_watchdog_deliveries_v2(actor) is distinct from 1
 or public.reconcile_safety_watchdog_deliveries_v2(actor) is distinct from 0
 or public.claim_safety_watchdog_delivery_v2(actor,gen_random_uuid()) is not null
 then raise exception 'Reconciliation/replay duplicate'; end if;
end $$;
reset role;
do $$ begin
 if (select count(*) from public.safety_watchdog_deliveries d join public.safety_watchdog_outbox o on o.id=d.event_id where o.kind='SOS_DISPATCH') is distinct from 1
 or not exists(select 1 from public.sos s where s.id=(select t.id from pilot_test t where t.key='sos') and s.push_dispatched_at is not null and s.push_dispatch_claim_id is null)
 or not exists(select 1 from public.safety_watchdog_outbox o where o.kind='SOS_DISPATCH' and o.state='ACCEPTED')
 then raise exception 'Dispatch journal uniqueness/persistence failed'; end if;
end $$;
set local role authenticated;
do $$ declare j jsonb; w public.safety_watchdog_sessions; begin
 j:=public.create_or_reuse_my_sos_v2((select t.id from pg_temp.pilot_test t where t.key='operation'));
 if j->>'outcome' is distinct from 'replayed' or j->>'sos_id' is distinct from (select t.id::text from pg_temp.pilot_test t where t.key='sos') then raise exception 'Canonical replay failed'; end if;
 j:=public.finish_my_sos_v2((j->>'sos_id')::uuid,'closed');
 if j->>'sos_id' is distinct from (select t.id::text from pg_temp.pilot_test t where t.key='sos')
 or j->>'status' is distinct from 'closed' or j->>'lifecycle' is distinct from 'terminal'
 then raise exception 'Closure result missing or inconsistent'; end if;
 w:=public.start_my_safety_watchdog_v2(gen_random_uuid(),'CHECKPOINT',10,30,3);
 insert into pg_temp.pilot_test values('absorbed',w.id);
 j:=public.create_or_reuse_my_sos_v2(gen_random_uuid());
 if j->>'outcome' is distinct from 'created' or j->>'sos_id' is null
 or j->>'lifecycle' is distinct from 'active' then raise exception 'ABSORBED canonical SOS result missing'; end if;
 insert into pg_temp.pilot_test values('absorbed_sos',(j->>'sos_id')::uuid);
 j:=public.finish_my_sos_v2((j->>'sos_id')::uuid,'closed');
 if j->>'sos_id' is distinct from (select t.id::text from pg_temp.pilot_test t where t.key='absorbed_sos')
 or j->>'status' is distinct from 'closed' or j->>'lifecycle' is distinct from 'terminal'
 then raise exception 'ABSORBED closure result missing'; end if;
end $$;
reset role;
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='a'))->>'outcome' is distinct from 'idle' then raise exception 'ABSORBED escalated'; end if;
end $$;
reset role;
do $$ begin
 if not exists(select 1 from public.safety_watchdog_sessions w where w.id=(select t.id from pilot_test t where t.key='absorbed') and w.state='ABSORBED')
 or (select count(*) from public.safety_watchdog_outbox o where o.kind='SOS_DISPATCH') is distinct from 1 then raise exception 'ABSORBED duplicate dispatch'; end if;
end $$;

-- Repeat generation, stale rejection, terminal start replay.
set local role authenticated;
do $$ declare w public.safety_watchdog_sessions; begin
 w:=public.start_my_safety_watchdog_v2(gen_random_uuid(),'CHECKPOINT',10,30,3);
 insert into pg_temp.pilot_test values('repeat',w.id),('repeat_old_operation',w.operation_id),('repeat_request',w.request_id);
end $$;
reset role;
with d as(select clock_timestamp()-interval '1 second' as t1)
update public.safety_watchdog_sessions w set next_check_at=d.t1,confirmation_deadline_at=d.t1+interval '30 seconds'
from d where w.id=(select t.id from pilot_test t where t.key='repeat');
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='a'))->>'outcome' is distinct from 'awaiting_confirmation'
 then raise exception 'Repeat T1 failed'; end if;
end $$;
reset role;
-- Bounded pre-attempt retries: positive finish/release, wrong claim rejection,
-- persisted attempt count, terminal FAILED after the fifth claim.
-- Only fixture available_at is moved; production retry semantics are unchanged.
do $$ declare actor uuid:=(select t.id from pg_temp.pilot_test t where t.key='a');
 ev jsonb; claim uuid; event_id uuid; attempt_number integer; begin
 for attempt_number in 1..5 loop
  claim:=gen_random_uuid();
  set local role service_role;
  ev:=public.claim_safety_watchdog_outbox_v2(actor,claim);
  if ev is null or ev->>'id' is null
  or ev->>'sessionId' is distinct from (select t.id::text from pg_temp.pilot_test t where t.key='repeat')
  then raise exception 'Retry claim identity missing'; end if;
  event_id:=(ev->>'id')::uuid;
  if public.finish_safety_watchdog_outbox_v2(actor,event_id,gen_random_uuid(),'release') is distinct from false
  then raise exception 'Stale claim released event'; end if;
  if public.finish_safety_watchdog_outbox_v2(actor,event_id,claim,'release') is distinct from true
  then raise exception 'Positive outbox finish failed'; end if;
  reset role;
  if (select o.attempts from public.safety_watchdog_outbox o where o.id=event_id) is distinct from attempt_number
  or (select o.state from public.safety_watchdog_outbox o where o.id=event_id)
     is distinct from case when attempt_number=5 then 'FAILED' else 'PENDING' end
  then raise exception 'Bounded retry journal mismatch'; end if;
  update public.safety_watchdog_outbox o set available_at=clock_timestamp()-interval '1 second' where o.id=event_id;
 end loop;
 set local role service_role;
 if public.claim_safety_watchdog_outbox_v2(actor,gen_random_uuid()) is not null
 then raise exception 'FAILED outbox retried'; end if;
 reset role;
end $$;
set local role authenticated;
do $$ declare w public.safety_watchdog_sessions; begin
 w:=public.confirm_my_safety_watchdog((select t.id from pg_temp.pilot_test t where t.key='repeat'),1);
 if w.id is distinct from (select t.id from pg_temp.pilot_test t where t.key='repeat')
 or w.generation is distinct from 2 or w.state is distinct from 'ACTIVE' or w.operation_id is null
 or w.operation_id is not distinct from (select t.id from pg_temp.pilot_test t where t.key='repeat_old_operation')
 or w.confirmation_deadline_at is distinct from w.next_check_at+interval '30 seconds'
 or w.next_check_at is distinct from w.confirmed_at+interval '30 minutes'
 then raise exception 'Generation/operation/interval contract broken'; end if;
 begin
 perform public.confirm_my_safety_watchdog(w.id,1);
 raise exception 'Stale generation accepted';
 exception when serialization_failure then null; end;
 w:=public.cancel_my_safety_watchdog(w.id,2);
 if w.state is distinct from 'CANCELLED' then raise exception 'Cancel failed'; end if;
 w:=public.start_my_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='repeat_request'),'CHECKPOINT',10,30,3);
 if w.state is distinct from 'CANCELLED' or w.generation is distinct from 2 then raise exception 'Terminal replay rearmed'; end if;
end $$;
reset role;
set local role service_role;
do $$ declare actor uuid:=(select t.id from pg_temp.pilot_test t where t.key='a'); begin
 if public.process_next_safety_watchdog_v2(actor)->>'outcome' is distinct from 'idle'
 or public.claim_safety_watchdog_outbox_v2(actor,gen_random_uuid()) is not null
 or public.claim_safety_watchdog_delivery_v2(actor,gen_random_uuid()) is not null
 then raise exception 'Terminal/generation replay produced work'; end if;
end $$;
reset role;
do $$ declare signature text; begin
 foreach signature in array array[
 'public.process_next_safety_watchdog_v2(uuid)',
 'public.claim_safety_watchdog_outbox_v2(uuid,uuid)',
 'public.claim_safety_watchdog_delivery_v2(uuid,uuid)',
 'public.stage_safety_watchdog_deliveries_v2(uuid,uuid,uuid,text[])',
 'public.finish_safety_watchdog_outbox_v2(uuid,uuid,uuid,text)',
 'public.finish_safety_watchdog_delivery_v2(uuid,uuid,uuid,text)',
 'public.reconcile_safety_watchdog_deliveries_v2(uuid)',
 'public.safety_watchdog_v2_dispatch_action(uuid,uuid,text,uuid)'] loop
 if has_function_privilege('authenticated',signature,'EXECUTE') is distinct from false
 or has_function_privilege('anon',signature,'EXECUTE') is distinct from false
 or has_function_privilege('service_role',signature,'EXECUTE') is distinct from true
 then raise exception 'Worker ACL mismatch: %',signature; end if;
 end loop;
end $$;
select 'PASS assertions; require ROLLBACK acknowledgement and read-only postflight before declaring reversibility verified' as result;
rollback;
