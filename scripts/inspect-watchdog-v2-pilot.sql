-- READ ONLY / Development. No tokens, recipient identity, SQL text or coordinates.
select c.processor_enabled,c.consumer_enabled,c.pilot_user_id is not null as pilot_configured,
 (select count(*) from public.safety_sos_v2_accounts a where a.enabled) as enabled_accounts,
 (select count(*) from public.safety_watchdog_v2_sessions) as v2_sessions,
 (select count(*) from public.safety_watchdog_sessions w join public.safety_watchdog_v2_sessions m on m.session_id=w.id and m.user_id=w.user_id
  join public.safety_sos_v2_accounts a on a.user_id=w.user_id and a.enabled
  where w.user_id=c.pilot_user_id and w.state in ('ACTIVE','AWAITING_CONFIRMATION')
  and greatest(w.retry_after,case when w.state='ACTIVE' then w.next_check_at else w.confirmation_deadline_at end)<clock_timestamp()) as due_sessions,
 (select extract(epoch from clock_timestamp()-min(case when w.state='ACTIVE' then w.next_check_at else w.confirmation_deadline_at end))
  from public.safety_watchdog_sessions w join public.safety_watchdog_v2_sessions m on m.session_id=w.id and m.user_id=w.user_id
  where w.user_id=c.pilot_user_id and w.state in ('ACTIVE','AWAITING_CONFIRMATION')
  and greatest(w.retry_after,case when w.state='ACTIVE' then w.next_check_at else w.confirmation_deadline_at end)<clock_timestamp()) as oldest_due_seconds
from public.safety_watchdog_v2_runner_control c where c.singleton;
select o.state,count(*) as events from public.safety_watchdog_outbox o group by o.state order by o.state;
select d.state,count(*) as deliveries from public.safety_watchdog_deliveries d group by d.state order by d.state;
select j.jobname,j.schedule,j.active from cron.job j where j.jobname='safemelink-ios-v2-pilot';
select r.status,r.start_time,r.end_time from cron.job_run_details r join cron.job j on j.jobid=r.jobid
where j.jobname='safemelink-ios-v2-pilot' order by r.start_time desc limit 20;
