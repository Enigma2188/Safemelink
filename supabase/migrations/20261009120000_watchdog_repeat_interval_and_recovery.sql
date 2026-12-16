begin;

-- Additive iOS/V2 interval extension. No Android SOS writer changes, jobs or delivery.
alter table public.safety_watchdog_sessions add column if not exists repeat_interval_minutes integer;
update public.safety_watchdog_sessions w set repeat_interval_minutes = w.duration_minutes
where w.repeat_interval_minutes is null;
alter table public.safety_watchdog_sessions alter column repeat_interval_minutes set not null;
alter table public.safety_watchdog_sessions drop constraint if exists safety_watchdog_repeat_interval_check;
alter table public.safety_watchdog_sessions add constraint safety_watchdog_repeat_interval_check check (
 repeat_interval_minutes between 1 and 10080
 and (mode <> 'CHECKPOINT' or repeat_interval_minutes <= 779)
 and (mode <> 'HOME_RETURN' or repeat_interval_minutes = duration_minutes)
);

create or replace function public.start_my_safety_watchdog(p_request_id uuid, p_mode text, p_duration_minutes integer, p_repeat_total integer default 1)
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
  perform pg_advisory_xact_lock(hashtextextended('watchdog-owner:' || v_actor::text, 0));
  select s.* into v_row from public.safety_watchdog_sessions s where s.user_id = v_actor and s.request_id = p_request_id;
  if found then
    if v_row.mode <> p_mode or v_row.duration_minutes <> p_duration_minutes or v_row.repeat_total <> p_repeat_total then
      raise exception 'Request identifier reused.' using errcode = '22023';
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
  values(v_actor, p_request_id, p_mode, p_duration_minutes, p_duration_minutes, p_repeat_total, v_now, v_now,
    v_now + make_interval(mins => p_duration_minutes), v_now + make_interval(mins => p_duration_minutes) + interval '30 seconds')
  returning * into v_row;
  return v_row;
end;
$$;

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
  return v_row;
end;
$$;

create or replace function public.confirm_my_safety_watchdog(p_session_id uuid, p_generation integer)
returns public.safety_watchdog_sessions
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare v_row public.safety_watchdog_sessions%rowtype; v_now timestamptz;
begin
  if auth.uid() is null then raise exception 'Authentication required.' using errcode = '28000'; end if;
  select s.* into v_row from public.safety_watchdog_sessions s where s.id = p_session_id and s.user_id = auth.uid() for update;
  if not found then raise exception 'Watchdog unavailable.' using errcode = '42501'; end if;
  -- Linearization timestamp AFTER the lock; client/transaction start time cannot backdate consent.
  v_now := clock_timestamp();
  if p_generation is null or p_generation <> v_row.generation then raise exception 'Stale generation.' using errcode = '40001'; end if;
  if v_row.state = 'COMPLETE' then return v_row; end if;
  if v_row.state not in ('ACTIVE', 'AWAITING_CONFIRMATION') or v_now < v_row.next_check_at or v_now >= v_row.confirmation_deadline_at then
    raise exception 'Confirmation window closed.' using errcode = '55000';
  end if;
  update public.safety_watchdog_outbox o set state = 'OBSOLETE'
    where o.session_id = v_row.id and o.generation = v_row.generation and o.kind = 'SAFETY_CHECK_DUE' and o.state in ('PENDING', 'CLAIMED');
  update public.safety_watchdog_sessions s set
    repeat_completed = s.repeat_completed + 1, confirmed_at = v_now, updated_at = v_now,
    state = case when s.repeat_completed + 1 = s.repeat_total then 'COMPLETE' else 'ACTIVE' end,
    generation = case when s.repeat_completed + 1 = s.repeat_total then s.generation else s.generation + 1 end,
    operation_id = case when s.repeat_completed + 1 = s.repeat_total then s.operation_id else gen_random_uuid() end,
    next_check_at = case when s.repeat_completed + 1 = s.repeat_total then s.next_check_at else v_now + make_interval(mins => s.repeat_interval_minutes) end,
    confirmation_deadline_at = case when s.repeat_completed + 1 = s.repeat_total then s.confirmation_deadline_at else v_now + make_interval(mins => s.repeat_interval_minutes) + interval '30 seconds' end
    where s.id = v_row.id returning s.* into v_row;
  return v_row;
end;
$$;


-- Owner-only bounded discovery includes terminal sessions, never arms or creates.
create or replace function public.get_my_safety_watchdog_recovery_v2()
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := auth.uid(); v_session public.safety_watchdog_sessions%rowtype;
begin
 if v_actor is null then raise exception 'Authentication required.' using errcode='28000'; end if;
 if not exists(select 1 from public.safety_sos_v2_accounts a where a.user_id=v_actor and a.enabled) then
   raise exception 'Safety V2 is disabled.' using errcode='55000';
 end if;
 select w.* into v_session from public.safety_watchdog_sessions w where w.user_id=v_actor
 order by (w.state in ('ACTIVE','AWAITING_CONFIRMATION')) desc,w.created_at desc,w.id desc limit 1;
 if not found then return null; end if;
 if v_session.state in ('ESCALATED','ABSORBED') and not exists(
   select 1 from public.safety_watchdog_v2_resolutions r
   join public.safety_sos_v2_operations o on o.operation_id=r.operation_id
   where r.session_id=v_session.id and r.generation=v_session.generation
     and r.user_id=v_actor and o.user_id=v_actor and o.canonical_sos_id=r.canonical_sos_id
     and r.operation_id=v_session.operation_id
 ) then raise exception 'Watchdog journal unavailable.' using errcode='55000'; end if;
 return to_jsonb(v_session);
end;
$$;

revoke all on function public.start_my_safety_watchdog_v2(uuid,text,integer,integer,integer),
 public.get_my_safety_watchdog_recovery_v2() from public,anon,authenticated,service_role;
grant execute on function public.start_my_safety_watchdog_v2(uuid,text,integer,integer,integer),
 public.get_my_safety_watchdog_recovery_v2() to authenticated;
-- CREATE OR REPLACE retains legacy ownership/ACL; explicitly reaffirm least privilege.
revoke all on function public.start_my_safety_watchdog(uuid,text,integer,integer),
 public.confirm_my_safety_watchdog(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.start_my_safety_watchdog(uuid,text,integer,integer),
 public.confirm_my_safety_watchdog(uuid,integer) to authenticated;
notify pgrst, 'reload schema';
commit;

