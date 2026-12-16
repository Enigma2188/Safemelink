-- MUTATING TEST / Development only. Requires isolated runner migration.
-- Only dedicated A/B accounts; no transport/prepare_sos_delivery. ALWAYS ROLLBACK.
begin;
set local statement_timeout='45s';
set local lock_timeout='3s';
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
 if (select count(*) from pilot_test)<>2 or exists(select 1 from public.sos s join pilot_test t on t.id=s.user_id where s.status in ('open','accepted'))
 then raise exception 'Two dedicated idle test accounts required'; end if;
 if has_function_privilege('authenticated','public.process_next_safety_watchdog_v2(uuid)','EXECUTE')
 or has_function_privilege('anon','public.claim_safety_watchdog_outbox_v2(uuid,uuid)','EXECUTE')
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
select w.id,1,'SAFETY_CHECK_DUE','JOURNALED' from public.safety_watchdog_sessions w where w.id<>(select t.id from pilot_test t where t.key='v2');
insert into public.safety_watchdog_deliveries(event_id,recipient_hash,state,lease_until)
select o.id,repeat('b',64),'ATTEMPTED',clock_timestamp()-interval '1 second' from public.safety_watchdog_outbox o;
create temporary table excluded_snapshot on commit drop as
select jsonb_build_object('sessions',(select jsonb_agg(to_jsonb(w) order by w.id) from public.safety_watchdog_sessions w where w.id<>(select t.id from pilot_test t where t.key='v2')),
 'outbox',(select jsonb_agg(to_jsonb(o) order by o.id) from public.safety_watchdog_outbox o),
 'deliveries',(select jsonb_agg(to_jsonb(d) order by d.id) from public.safety_watchdog_deliveries d)) as value;
with d as(select clock_timestamp()-interval '1 second' as t1)
update public.safety_watchdog_sessions w set next_check_at=d.t1,confirmation_deadline_at=d.t1+interval '30 seconds'
from d where w.id=(select t.id from pilot_test t where t.key='v2');
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='a'))->>'outcome'<>'disabled'
 or public.claim_safety_watchdog_outbox_v2((select t.id from pg_temp.pilot_test t where t.key='a'),gen_random_uuid()) is not null
 then raise exception 'Gate OFF effects'; end if;
end $$;
reset role;
update public.safety_watchdog_v2_runner_control set pilot_user_id=(select t.id from pilot_test t where t.key='a'),processor_enabled=true,consumer_enabled=true;
update public.safety_sos_v2_accounts a set enabled=false where a.user_id=(select t.id from pilot_test t where t.key='a');
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='a'))->>'outcome'<>'disabled'
 or public.claim_safety_watchdog_delivery_v2((select t.id from pg_temp.pilot_test t where t.key='a'),gen_random_uuid()) is not null
 then raise exception 'Disabled account effects'; end if;
end $$;
reset role;
update public.safety_sos_v2_accounts a set enabled=true where a.user_id=(select t.id from pilot_test t where t.key='a');
delete from public.safety_sos_v2_accounts a where a.user_id=(select t.id from pilot_test t where t.key='b');
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='b'))->>'outcome'<>'disabled'
 or public.claim_safety_watchdog_outbox_v2((select t.id from pg_temp.pilot_test t where t.key='b'),gen_random_uuid()) is not null
 then raise exception 'Non-allowlisted account effects'; end if;
end $$;
reset role;
insert into public.safety_sos_v2_accounts(user_id,enabled) select t.id,true from pilot_test t where t.key='b';
set local role service_role;
do $$ declare actor uuid:=(select t.id from pg_temp.pilot_test t where t.key='a'); ev jsonb; de jsonb; c uuid:=gen_random_uuid(); dc uuid:=gen_random_uuid(); begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='b'))->>'outcome'<>'disabled' then raise exception 'Different pilot processed'; end if;
 if public.process_next_safety_watchdog_v2(actor)->>'outcome'<>'awaiting_confirmation' then raise exception 'Enabled V2 not processed'; end if;
 ev:=public.claim_safety_watchdog_outbox_v2(actor,c);
 if ev is null or ev->>'sessionId'<>(select t.id::text from pg_temp.pilot_test t where t.key='v2') then raise exception 'Legacy event claimed'; end if;
 if not public.stage_safety_watchdog_deliveries_v2(actor,(ev->>'id')::uuid,c,array[repeat('a',64)]) then raise exception 'Scoped stage failed'; end if;
 de:=public.claim_safety_watchdog_delivery_v2(actor,dc);
 if de is null or de->>'id'<>ev->>'id' then raise exception 'Legacy delivery claimed'; end if;
 if public.finish_safety_watchdog_delivery_v2((select t.id from pg_temp.pilot_test t where t.key='b'),(de->>'deliveryId')::uuid,dc,'attempt') then raise exception 'Cross account mutation'; end if;
 if not public.finish_safety_watchdog_delivery_v2(actor,(de->>'deliveryId')::uuid,dc,'attempt') then raise exception 'Attempt failed'; end if;
 if not public.finish_safety_watchdog_delivery_v2(actor,(de->>'deliveryId')::uuid,dc,'unknown') then raise exception 'Unknown failed'; end if;
 if public.claim_safety_watchdog_delivery_v2(actor,gen_random_uuid()) is not null then raise exception 'Unknown retried'; end if;
 if public.reconcile_safety_watchdog_deliveries_v2(actor)<>1 then raise exception 'Scoped reconciliation failed'; end if;
end $$;
reset role;
-- Prove ALL excluded stale deliveries/events/session rows remained byte-identical.
do $$ declare actual jsonb; begin
 actual:=jsonb_build_object('sessions',(select jsonb_agg(to_jsonb(w) order by w.id) from public.safety_watchdog_sessions w where w.id<>(select t.id from pilot_test t where t.key='v2')),
 'outbox',(select jsonb_agg(to_jsonb(o) order by o.id) from public.safety_watchdog_outbox o where o.session_id<>(select t.id from pilot_test t where t.key='v2')),
 'deliveries',(select jsonb_agg(to_jsonb(d) order by d.id) from public.safety_watchdog_deliveries d join public.safety_watchdog_outbox o on o.id=d.event_id where o.session_id<>(select t.id from pilot_test t where t.key='v2')));
 if actual<>(select s.value from excluded_snapshot s) then raise exception 'Legacy rows modified'; end if;
end $$;
with d as(select clock_timestamp()-interval '31 seconds' as t1)
update public.safety_watchdog_sessions w set next_check_at=d.t1,confirmation_deadline_at=d.t1+interval '30 seconds'
from d where w.id=(select t.id from pilot_test t where t.key='v2');
set local role service_role;
do $$ declare actor uuid:=(select t.id from pg_temp.pilot_test t where t.key='a'); j jsonb; begin
 j:=public.process_next_safety_watchdog_v2(actor);
 if j->>'outcome'<>'created' then raise exception 'T2 not created'; end if;
 insert into pg_temp.pilot_test values('sos',(j->>'sos_id')::uuid);
 if public.process_next_safety_watchdog_v2(actor)->>'outcome'<>'idle' then raise exception 'Terminal session retried'; end if;
end $$;
reset role;
do $$ begin
 if (select count(*) from public.sos s where s.user_id=(select t.id from pilot_test t where t.key='a') and s.status in ('open','accepted'))<>1
 or (select count(*) from public.safety_watchdog_outbox o where o.kind='SOS_DISPATCH')<>1 then raise exception 'Duplicate SOS/dispatch'; end if;
end $$;
set local role authenticated;
do $$ declare j jsonb; w public.safety_watchdog_sessions; begin
 j:=public.create_or_reuse_my_sos_v2((select t.id from pg_temp.pilot_test t where t.key='operation'));
 if j->>'outcome'<>'replayed' or j->>'sos_id'<>(select t.id::text from pg_temp.pilot_test t where t.key='sos') then raise exception 'Canonical replay failed'; end if;
 perform public.finish_my_sos_v2((j->>'sos_id')::uuid,'closed');
 w:=public.start_my_safety_watchdog_v2(gen_random_uuid(),'CHECKPOINT',10,30,3);
 insert into pg_temp.pilot_test values('absorbed',w.id);
 j:=public.create_or_reuse_my_sos_v2(gen_random_uuid());
 perform public.finish_my_sos_v2((j->>'sos_id')::uuid,'closed');
end $$;
reset role;
set local role service_role;
do $$ begin
 if public.process_next_safety_watchdog_v2((select t.id from pg_temp.pilot_test t where t.key='a'))->>'outcome'<>'idle' then raise exception 'ABSORBED escalated'; end if;
end $$;
reset role;
do $$ begin
 if not exists(select 1 from public.safety_watchdog_sessions w where w.id=(select t.id from pilot_test t where t.key='absorbed') and w.state='ABSORBED')
 or (select count(*) from public.safety_watchdog_outbox o where o.kind='SOS_DISPATCH')<>1 then raise exception 'ABSORBED duplicate dispatch'; end if;
end $$;
select 'PASS V2 enabled / disabled / absent / cross-account / gate OFF / legacy untouched / journal / UNKNOWN / retry / ABSORBED' as result;
rollback;
