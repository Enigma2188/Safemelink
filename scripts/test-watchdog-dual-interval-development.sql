-- MUTATING, isolated Development fixture only. No delivery. Always ROLLBACK.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
lock table public.safety_watchdog_sessions, public.safety_sos_v2_accounts,
 public.safety_sos_v2_operations, public.safety_watchdog_v2_resolutions,
 public.safety_watchdog_outbox, public.safety_watchdog_deliveries in access exclusive mode;
do $$ begin
 if exists(select 1 from public.safety_watchdog_sessions) or exists(select 1 from public.safety_sos_v2_accounts)
 or exists(select 1 from public.safety_sos_v2_operations) then raise exception 'Empty isolated Development required'; end if;
end $$;
create temporary table interval_test(key text primary key,id uuid not null) on commit drop;
insert into interval_test select 'a',u.id from auth.users u join public.profiles p on p.id=u.id where u.email='phase7c-test-a@example.com';
insert into interval_test select 'b',u.id from auth.users u join public.profiles p on p.id=u.id where u.email='phase7c-test-b@example.com';
do $$ begin
 if (select count(*) from interval_test)<>2 then raise exception 'Dedicated test accounts required'; end if;
 if exists(select 1 from public.sos s join interval_test t on t.id=s.user_id where s.status in ('open','accepted')) then raise exception 'Test accounts not idle'; end if;
 if has_function_privilege('anon','public.start_my_safety_watchdog_v2(uuid,text,integer,integer,integer)','EXECUTE')
 or has_function_privilege('anon','public.get_my_safety_watchdog_recovery_v2()','EXECUTE') then raise exception 'Anon RPC exposed'; end if;
end $$;
grant select,insert on interval_test to authenticated;
select set_config('request.jwt.claim.sub',(select t.id::text from interval_test t where t.key='a'),true);
select set_config('request.jwt.claims',jsonb_build_object('sub',(select t.id from interval_test t where t.key='a'),'role','authenticated')::text,true);
set local role authenticated;
do $$ declare w public.safety_watchdog_sessions; begin
 w:=public.start_my_safety_watchdog(gen_random_uuid(),'CHECKPOINT',10,2);
 if w.repeat_interval_minutes<>10 or w.next_check_at-w.created_at<>interval '10 minutes' then raise exception 'Legacy start regression'; end if;
 insert into pg_temp.interval_test values('legacy',w.id);
end $$;
reset role;
-- Use one timestamp to preserve the exact 30-second constraint.
with d as(select clock_timestamp()-interval '1 second' as t1)
update public.safety_watchdog_sessions w set next_check_at=d.t1,confirmation_deadline_at=d.t1+interval '30 seconds' from d where w.id=(select t.id from interval_test t where t.key='legacy');
set local role authenticated;
do $$ declare w public.safety_watchdog_sessions; begin
 w:=public.confirm_my_safety_watchdog((select t.id from pg_temp.interval_test t where t.key='legacy'),1);
 if w.generation<>2 or w.next_check_at-w.confirmed_at<>interval '10 minutes' then raise exception 'Legacy confirm regression'; end if;
 perform public.cancel_my_safety_watchdog(w.id,w.generation);
end $$;
reset role;
insert into public.safety_sos_v2_accounts(user_id,enabled) select t.id,true from interval_test t where t.key in ('a','b');
set local role authenticated;
do $$ declare w public.safety_watchdog_sessions; r public.safety_watchdog_sessions; begin
 w:=public.start_my_safety_watchdog_v2(gen_random_uuid(),'CHECKPOINT',10,30,3);
 if w.next_check_at-w.created_at<>interval '10 minutes' or w.repeat_interval_minutes<>30 then raise exception 'Initial 10/repeat 30 failed'; end if;
 r:=public.start_my_safety_watchdog_v2(w.request_id,'CHECKPOINT',10,30,3);
 if r.id<>w.id or r.created_at<>w.created_at then raise exception 'Start replay changed session'; end if;
 begin perform public.start_my_safety_watchdog_v2(w.request_id,'CHECKPOINT',10,20,3); raise exception 'Config mismatch accepted'; exception when invalid_parameter_value then null; end;
 insert into pg_temp.interval_test values('dual',w.id);
 if public.get_my_safety_watchdog_recovery_v2()->>'id'<>w.id::text then raise exception 'Active discovery failed'; end if;
end $$;
reset role;
with d as(select clock_timestamp()-interval '1 second' as t1)
update public.safety_watchdog_sessions w set next_check_at=d.t1,confirmation_deadline_at=d.t1+interval '30 seconds' from d where w.id=(select t.id from interval_test t where t.key='dual');
set local role authenticated;
do $$ declare w public.safety_watchdog_sessions; j jsonb; begin
 w:=public.confirm_my_safety_watchdog((select t.id from pg_temp.interval_test t where t.key='dual'),1);
 if w.generation<>2 or w.repeat_completed<>1 or w.next_check_at-w.confirmed_at<>interval '30 minutes'
 or w.confirmation_deadline_at-w.next_check_at<>interval '30 seconds' then raise exception 'Confirm 10 to 30 failed'; end if;
 begin perform public.confirm_my_safety_watchdog(w.id,1); raise exception 'Stale generation accepted'; exception when serialization_failure then null; end;
 j:=public.create_or_reuse_my_sos_v2(gen_random_uuid());
 if public.get_my_safety_watchdog_recovery_v2()->>'state'<>'ABSORBED' then raise exception 'Absorbed discovery failed'; end if;
 perform public.finish_my_sos_v2((j->>'sos_id')::uuid,'closed');
 if public.get_my_safety_watchdog_recovery_v2()->>'state'<>'ABSORBED' then raise exception 'Terminal rearmed'; end if;
 w:=public.start_my_safety_watchdog_v2(gen_random_uuid(),'HOME_RETURN',20,20,1);
 insert into pg_temp.interval_test values('home',w.id);
end $$;
reset role;
with d as(select clock_timestamp()-interval '31 seconds' as t1)
update public.safety_watchdog_sessions w set next_check_at=d.t1,confirmation_deadline_at=d.t1+interval '30 seconds' from d where w.id=(select t.id from interval_test t where t.key='home');
select public.process_safety_watchdog_v2((select t.id from interval_test t where t.key='home'));
set local role authenticated;
do $$ declare j jsonb; begin
 j:=public.get_my_safety_watchdog_recovery_v2();
 if j->>'state'<>'ESCALATED' then raise exception 'Escalation discovery failed'; end if;
 perform public.finish_my_sos_v2((j->>'sos_id')::uuid,'closed');
end $$;
reset role;
set local role authenticated;
do $$ declare w public.safety_watchdog_sessions; begin
 w:=public.start_my_safety_watchdog_v2(gen_random_uuid(),'CHECKPOINT',1,2,1);
 insert into pg_temp.interval_test values('complete',w.id);
end $$;
reset role;
with d as(select clock_timestamp()-interval '1 second' as t1)
update public.safety_watchdog_sessions w set next_check_at=d.t1,confirmation_deadline_at=d.t1+interval '30 seconds' from d where w.id=(select t.id from interval_test t where t.key='complete');
set local role authenticated;
do $$ declare w public.safety_watchdog_sessions; j jsonb; begin
 w:=public.confirm_my_safety_watchdog((select t.id from pg_temp.interval_test t where t.key='complete'),1);
 j:=public.get_my_safety_watchdog_recovery_v2();
 if w.state<>'COMPLETE' or j->>'state'<>'COMPLETE' then raise exception 'Complete discovery failed'; end if;
 w:=public.start_my_safety_watchdog_v2(gen_random_uuid(),'CHECKPOINT',1,2,1);
 w:=public.cancel_my_safety_watchdog(w.id,1);
 j:=public.get_my_safety_watchdog_recovery_v2();
 if w.state<>'CANCELLED' or j->>'state'<>'CANCELLED' then raise exception 'Cancelled discovery failed'; end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub',(select t.id::text from interval_test t where t.key='b'),true);
set local role authenticated;
do $$ begin
 if public.get_my_safety_watchdog_recovery_v2() is not null then raise exception 'Cross-account discovery'; end if;
 begin perform public.get_my_safety_watchdog((select t.id from pg_temp.interval_test t where t.key='dual')); raise exception 'Cross-account read'; exception when insufficient_privilege then null; end;
end $$;
reset role;
select 'PASS legacy / 10->30 / generation / T2 / cancel / ABSORBED / escalation / discovery / ownership' as result;
rollback;
