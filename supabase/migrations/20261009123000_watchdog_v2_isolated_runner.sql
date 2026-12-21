begin;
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
notify pgrst,'reload schema';
commit;

