-- MUTATING / Development ONLY / operational emergency stop; NOT EXECUTED.
-- In-flight external sends cannot be recalled. Reconcile before allowlist removal.
begin;
set local statement_timeout='15s';
set local lock_timeout='3s';
update public.safety_watchdog_v2_runner_control c set processor_enabled=false,consumer_enabled=false where c.singleton;
select cron.unschedule(j.jobid) from cron.job j where j.jobname='safemelink-ios-v2-pilot';
commit;
select c.processor_enabled,c.consumer_enabled from public.safety_watchdog_v2_runner_control c where c.singleton;
