begin;
-- Draft for an isolated NETWORK 2.0 environment. No pilot or flag changes.
create table public.network_event_info_v2 (
 event_id uuid primary key references public.network_events_v2(public_id) on delete cascade,
 subject text not null check (char_length(btrim(subject)) between 3 and 80),
 place_label text not null check (char_length(btrim(place_label)) between 3 and 120),
 occurred_at timestamptz not null check (isfinite(occurred_at)),
 duration_minutes integer not null check (duration_minutes in (60,180,360,720,1440))
);
alter table public.network_event_info_v2 enable row level security;
revoke all on public.network_event_info_v2 from public,anon,authenticated,service_role;

create function public.network_event_info_json_v2(info public.network_event_info_v2)
returns jsonb language sql stable set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('subject',info.subject,'placeLabel',info.place_label,
  'occurredAt',to_char(info.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'durationMinutes',info.duration_minutes);
$$;
revoke all on function public.network_event_info_json_v2(public.network_event_info_v2) from public,anon,authenticated,service_role;

-- Same RPC name keeps the durable recovery route for both signatures.
create function public.create_network_event_v2(target_operation uuid,target_territory uuid,
 event_latitude double precision,event_longitude double precision,location_selection text,
 target_category text,target_description text,target_subject text,target_place_label text,
 target_occurred_at timestamptz,target_duration_minutes integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp set lock_timeout='3s' as $$
declare receipt jsonb; e public.network_events_v2%rowtype; i public.network_event_info_v2%rowtype;
 subject_value text:=btrim(target_subject); place_value text:=btrim(target_place_label); deadline timestamptz;
begin
 if (char_length(subject_value) between 3 and 80) is not true
  or (char_length(place_value) between 3 and 120) is not true
  or subject_value ~ '[[:cntrl:]]' or place_value ~ '[[:cntrl:]]'
  or target_occurred_at is null or not isfinite(target_occurred_at)
  or target_duration_minutes is null or target_duration_minutes not in (60,180,360,720,1440)
  or target_occurred_at>statement_timestamp()
 then raise exception 'Invalid event metadata' using errcode='22023';end if;
 receipt:=public.create_network_event_v2(target_operation,target_territory,event_latitude,event_longitude,
   location_selection,target_category,target_description);
 select * into strict e from public.network_events_v2 where public_id=(receipt->>'publicId')::uuid and author_user_id=auth.uid();
 if (receipt->>'replayed')::boolean then
  select * into i from public.network_event_info_v2 where event_id=e.public_id;
  if not found or row(i.subject,i.place_label,i.occurred_at,i.duration_minutes)
   is distinct from row(subject_value,place_value,target_occurred_at,target_duration_minutes)
  then raise exception 'Operation payload conflict' using errcode='22023';end if;
 else
  deadline:=least(e.expires_at,target_occurred_at+make_interval(mins=>target_duration_minutes));
  if deadline<=clock_timestamp() then raise exception 'Event has already expired' using errcode='22023';end if;
  insert into public.network_event_info_v2 values(e.public_id,subject_value,place_value,target_occurred_at,target_duration_minutes);
  if deadline<e.expires_at then update public.network_events_v2 set expires_at=deadline where public_id=e.public_id;end if;
 end if;
 return receipt;
end $$;
revoke all on function public.create_network_event_v2(uuid,uuid,double precision,double precision,text,text,text,text,text,timestamptz,integer) from public,anon,authenticated,service_role;
grant execute on function public.create_network_event_v2(uuid,uuid,double precision,double precision,text,text,text,text,text,timestamptz,integer) to authenticated;
create function public.network_event_is_visible_v2(event public.network_events_v2,policy public.network_event_policies_v2, include_archived boolean)
returns boolean language sql stable set search_path=pg_catalog,pg_temp as $$
  select (policy.enabled and event.territory_id=policy.territory_id and event.moderation_state='APPROVED'
    and event.location_policy_version=policy.policy_version and event.generalization_meters=policy.precision_meters
    and (include_archived is true or event.expires_at>statement_timestamp()) and event.purge_after>statement_timestamp()
    and public.network_user_is_eligible(event.author_user_id) is true
    and public.network_user_is_restricted(event.author_user_id,'read') is false
    and public.network_user_is_restricted(event.author_user_id,'publish') is false
    -- Recheck live reader/policy in the SAME final statement, not a saved earlier gate.
    and auth.uid() is not null and public.network_user_is_eligible(auth.uid()) is true
    and public.network_user_is_restricted(auth.uid(),'read') is false
    and exists(select 1 from public.network_event_policies_v2 p
      join public.network_preferences np on np.user_id=auth.uid() and np.accepted_at is not null
        and np.network_terms_version=p.required_terms_version
      where p.territory_id=event.territory_id and p.enabled and p.policy_version=event.location_policy_version
        and p.precision_meters=event.generalization_meters
        and exists(select 1 from public.network_preferences author_terms where author_terms.user_id=event.author_user_id
          and author_terms.accepted_at is not null and author_terms.network_terms_version=p.required_terms_version)
        and (p.access_mode='NETWORK' or exists(select 1 from public.network_event_members_v2 author_member
          where author_member.territory_id=p.territory_id and author_member.user_id=event.author_user_id
            and author_member.policy_version=p.policy_version and author_member.revoked_at is null
            and author_member.valid_until>statement_timestamp()))
        and (p.access_mode='NETWORK' or exists(select 1 from public.network_event_members_v2 m
          where m.territory_id=p.territory_id and m.user_id=auth.uid() and m.policy_version=p.policy_version
            and m.revoked_at is null and m.valid_until>statement_timestamp())))
    and exists(select 1 from public.network_map_zones_v2 z join public.network_map_territories_v2 t on t.id=z.territory_id
      where z.id=event.zone_id and z.territory_id=event.territory_id and z.level_code='BASE'
        and extensions.st_covers(z.geometry,event.public_position) and extensions.st_covers(t.boundary,event.public_position))) is true;
$$;
revoke all on function public.network_event_is_visible_v2(public.network_events_v2,public.network_event_policies_v2,boolean) from public,anon,authenticated,service_role;
create or replace function public.network_event_is_public_v2(event public.network_events_v2,policy public.network_event_policies_v2)
returns boolean language sql stable set search_path=pg_catalog,pg_temp as $$
 select public.network_event_is_visible_v2(event,policy,false);
$$;

create or replace function public.get_network_event_detail_v2(target_public_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare event public.network_events_v2%rowtype; policy public.network_event_policies_v2%rowtype; result jsonb;
begin
  if auth.uid() is null then raise exception 'Event detail unavailable' using errcode='42501'; end if;
  select * into event from public.network_events_v2 where public_id=target_public_id;
  if not found then raise exception 'Event detail unavailable' using errcode='42501'; end if;
  policy:=public.network_event_require_access_v2(event.territory_id,'read');
  perform public.network_event_take_read_v2(policy.read_limit_minute);
  select jsonb_build_object('marker',public.network_event_marker_json_v2(e),'description',e.description,
    'authorNickname',e.author_nickname_snapshot,'confirmations',jsonb_build_object('confirmedCount',0,'noLongerPresentCount',0,'myConfirmation',null),'updates','[]'::jsonb)
    || case when info.event_id is null then '{}'::jsonb
       else jsonb_build_object('eventInfo',public.network_event_info_json_v2(info),
         'isMine',e.author_user_id=auth.uid()) end
    into result from public.network_events_v2 e
    left join public.network_event_info_v2 info on info.event_id=e.public_id where e.public_id=target_public_id and public.network_event_is_public_v2(e,policy);
  if result is null then raise exception 'Event detail unavailable' using errcode='42501'; end if;
  return result;
end; $$;

-- Read-only recent history. No raw point, ids of authors or withdrawn content.
create function public.list_network_recent_history_v2(target_territory uuid,
 center_latitude double precision,center_longitude double precision,radius_meters integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare p public.network_event_policies_v2%rowtype; output jsonb;
begin
 p:=public.network_event_require_access_v2(target_territory,'read');
 if (center_latitude between -85 and 85) is not true or (center_longitude between -180 and 180) is not true
   or radius_meters is null or radius_meters not in (1000,2500,5000,10000)
 then raise exception 'Invalid history query' using errcode='22023';end if;
 perform public.network_event_take_read_v2(p.read_limit_minute);
 select coalesce(jsonb_agg(jsonb_build_object(
   'publicId',a.public_id,'categoryId',a.category_id,'description',a.description,'authorNickname',a.author_nickname_snapshot,
   'state',case when a.status='RESOLVED' then 'RESOLVED' else 'EXPIRED' end,
   'occurredAt',to_char(coalesce(i.occurred_at,a.created_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'hasOccurrenceTime',i.event_id is not null,
   'subject',i.subject,'placeLabel',i.place_label,
   'validUntil',to_char(least(a.purge_after,a.ended+interval '7 days') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'comments',coalesce((select jsonb_agg(jsonb_build_object('publicId',c.public_id,'nickname',c.nickname,'body',c.body)
      order by c.created_at desc,c.public_id) from (
      select c.* from public.network_social_comments_v2 c join public.network_social_policies_v2 sp
       on sp.territory_id=a.territory_id and sp.enabled and sp.policy_version=c.policy_version
      where c.event_id=a.public_id and c.moderation_state='APPROVED' and c.valid_until>statement_timestamp()
        and public.network_social_actor_allowed_v2(c.author_id,a.territory_id)
      order by c.created_at desc,c.public_id limit 20) c),'[]'::jsonb))
   order by a.ended desc,a.public_id),'[]'::jsonb) into output
 from (
  select e.*,case when e.status='RESOLVED' then e.resolved_at else e.expires_at end ended
  from public.network_events_v2 e
  where e.territory_id=target_territory and (e.status='RESOLVED' or e.expires_at<=statement_timestamp())
   and (case when e.status='RESOLVED' then e.resolved_at else e.expires_at end)>statement_timestamp()-interval '7 days'
   and public.network_event_is_visible_v2(e,p,true)
   and extensions.st_dwithin(e.public_position::extensions.geography,
    extensions.st_setsrid(extensions.st_makepoint(center_longitude,center_latitude),4326)::extensions.geography,radius_meters)
  order by ended desc,e.public_id limit 50
 ) a left join public.network_event_info_v2 i on i.event_id=a.public_id;
 return output;
end $$;
revoke all on function public.list_network_recent_history_v2(uuid,double precision,double precision,integer) from public,anon,authenticated,service_role;
grant execute on function public.list_network_recent_history_v2(uuid,double precision,double precision,integer) to authenticated;
create or replace function public.list_network_event_review_queue_v2(target_territory uuid,page_size integer default 50,
  before_created timestamptz default null,before_public_id uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if target_territory is null or page_size is null or page_size not between 1 and 100
    or ((before_created is null) <> (before_public_id is null)) then raise exception 'Invalid review query' using errcode='22023'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('marker',public.network_event_marker_json_v2(e::public.network_events_v2),
    'description',e.description,'authorNickname',e.author_nickname_snapshot,'publicationState',e.moderation_state,
    'cursor',jsonb_build_object('createdAt',e.created_at,'publicId',e.public_id))
    || case when info.event_id is null then '{}'::jsonb else jsonb_build_object('eventInfo',public.network_event_info_json_v2(info)) end
    order by e.created_at desc,e.public_id desc),'[]'::jsonb) from
    (select n.* from public.network_events_v2 n where n.territory_id=target_territory and n.moderation_state='PENDING'
      and n.expires_at>statement_timestamp() and n.purge_after>statement_timestamp()
      and (before_created is null or (n.created_at,n.public_id)<(before_created,before_public_id))
      order by n.created_at desc,n.public_id desc limit page_size) e left join public.network_event_info_v2 info on info.event_id=e.public_id);
end; $$;

commit;
