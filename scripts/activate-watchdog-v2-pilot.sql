-- MUTATING / FUTURE EXPLICIT AUTHORIZATION ONLY / Development ONLY.
-- Not executed. Deliberate false guard prevents accidental activation.
-- This configures ONLY the DB processor. The private consumer needs a separately
-- authorized secure host; it is not an existing deployed endpoint.
begin;
set local statement_timeout='15s';
set local lock_timeout='3s';
do $$ declare activation_authorized boolean:=false; actor uuid; begin
 if not activation_authorized then raise exception 'Pilot activation requires separate explicit authorization'; end if;
 select u.id into strict actor from auth.users u join public.profiles p on p.id=u.id where u.email='phase7c-test-a@example.com';
 if exists(select 1 from public.safety_sos_v2_accounts a where a.enabled and a.user_id<>actor)
 or exists(select 1 from public.sos s where s.user_id=actor and s.status in ('open','accepted'))
 or exists(select 1 from cron.job j where j.active and j.command ~ '(process_due_safety_watchdogs|claim_safety_watchdog_outbox\()')
 or exists(select 1 from public.safety_watchdog_sessions w where w.user_id=actor and w.state in ('ACTIVE','AWAITING_CONFIRMATION')
   and not exists(select 1 from public.safety_watchdog_v2_sessions m where m.session_id=w.id and m.user_id=actor))
 then raise exception 'Isolated pilot prerequisites not met'; end if;
 insert into public.safety_sos_v2_accounts(user_id,enabled) values(actor,true)
 on conflict(user_id) do update set enabled=true;
 update public.safety_watchdog_v2_runner_control c set pilot_user_id=actor,processor_enabled=true,consumer_enabled=false where c.singleton;
 if exists(select 1 from cron.job j where j.jobname='safemelink-ios-v2-pilot') then raise exception 'Pilot job already exists'; end if;
 perform cron.schedule('safemelink-ios-v2-pilot','10 seconds',
   format('select public.process_next_safety_watchdog_v2(%L::uuid);',actor));
end $$;
commit;
