-- V20 requires V9, V17 and V19. Run as migration owner, never as anon.
begin;
alter table elders add column if not exists care_needs text, add column if not exists archive_state text default '在管';
alter table orgs add column if not exists address text;
alter table alerts add column if not exists handler text;
alter table public_sessions add column if not exists issued20 boolean default false, add column if not exists scopes text[] default '{}',
 add column if not exists recipient text, add column if not exists revoked_at timestamptz;
alter table care_tasks add column if not exists workflow boolean not null default false,
 add column if not exists steps jsonb not null default '[]',
 add column if not exists score int check(score between 1 and 5), add column if not exists review text;
alter table daily_records add column if not exists dose_key text;
create unique index if not exists one_dose on daily_records(elder_id,record_date,dose_key) where dose_key is not null;
create table if not exists facility_beds(
 org_id uuid not null references orgs, room text not null check(room=btrim(room) and room<>''), bed text not null check(bed=btrim(bed) and bed<>''),
 enabled boolean not null default true, primary key(org_id,room,bed));
create table if not exists admissions(
 id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, elder_id text not null references elders,
 room text not null, bed text not null, state text not null default 'pending' check(state in ('pending','active','rejected','exited')),
 reason text, created_at timestamptz default now(), reviewed_by uuid, admitted_on date, exited_on date,
 foreign key(org_id,room,bed) references facility_beds);
create unique index if not exists one_active_bed on admissions(org_id,room,bed) where state='active';
create unique index if not exists one_active_resident on admissions(elder_id) where state in ('active','pending');
create unique index if not exists occupied_bed on elders(org_id,btrim(room_no),btrim(bed_no))
 where exit_date is null and (living_type='机构养老' or living='机构养老') and nullif(btrim(bed_no),'') is not null;
insert into facility_beds(org_id,room,bed)
 select distinct org_id,btrim(room_no),btrim(bed_no) from elders where (living_type='机构养老' or living='机构养老')
 and org_id is not null and btrim(room_no)<>'' and btrim(bed_no)<>'' on conflict do nothing;
insert into admissions(org_id,elder_id,room,bed,state,admitted_on)
 select org_id,id,btrim(room_no),btrim(bed_no),'active',admission_date from elders
 where exit_date is null and (living_type='机构养老' or living='机构养老') and org_id is not null and btrim(room_no)<>'' and btrim(bed_no)<>''
 and not exists(select 1 from admissions a where a.elder_id=elders.id and state='active');
create table if not exists access_tickets(
 digest text primary key, org_id uuid not null, elder_id text not null references elders, kind text not null,
 recipient text not null, scopes text[] not null, expires_at timestamptz not null);
revoke all on access_tickets,public_sessions from public,anon,authenticated;
revoke all on family_bindings_safe from public,anon,authenticated;
revoke all on orgs from public,anon;
revoke insert,update,delete on orgs from authenticated;
grant select on profiles,orgs to authenticated;
alter table orgs enable row level security;
alter table profiles enable row level security;
drop policy if exists tenant20 on orgs;
drop policy if exists read20 on orgs;
create policy tenant20 on orgs as restrictive for select to authenticated using(id=public.current_org());
create policy read20 on orgs for select to authenticated using(id=public.current_org());
drop policy if exists tenant20 on profiles;
drop policy if exists read20 on profiles;
create policy tenant20 on profiles as restrictive for select to authenticated using(org_id=public.current_org());
create policy read20 on profiles for select to authenticated using(org_id=public.current_org());
-- A restrictive policy also applies when previous demo policies were permissive.
do $$
declare t text;
begin
 foreach t in array array['elders','alerts','daily_records','medications','vital_signs','care_records','daily_briefs','care_tasks','volunteers','work_orders','emergency_events','devices','medication_plans','care_staff','admissions','facility_beds'] loop
  execute format('revoke all on public.%I from anon,public',t);
  execute format('alter table public.%I enable row level security',t);
  execute format('drop policy if exists tenant20 on public.%I',t);
  execute format('create policy tenant20 on public.%I as restrictive for all to authenticated using(org_id=public.current_org()) with check(org_id=public.current_org())',t);
  execute format('drop policy if exists read20 on public.%I',t);
  execute format('create policy read20 on public.%I for select to authenticated using(org_id=public.current_org())',t);
  execute format('grant select on public.%I to authenticated',t);
  if t not in ('admissions','facility_beds') then
   execute format('drop policy if exists write20 on public.%I',t);
   execute format('create policy write20 on public.%I for all to authenticated using(org_id=public.current_org() and public.current_role()=''admin'') with check(org_id=public.current_org() and public.current_role()=''admin'')',t);
   execute format('grant insert, update on public.%I to authenticated',t);
  end if;
 end loop;
end $$;
revoke insert,update,delete on admissions,facility_beds from authenticated;
revoke all on profiles from public,anon;
revoke insert,update,delete on profiles from authenticated;
create or replace function public.resident_guard() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.exit_date is not null then
  update admissions set state='exited',exited_on=new.exit_date where elder_id=new.id and state='active';
  new.archive_state='已退住';
 elsif (new.living_type='机构养老' or new.living='机构养老') and
   (tg_op='INSERT' or (new.room_no,new.bed_no,new.living_type,new.exit_date) is distinct from (old.room_no,old.bed_no,old.living_type,old.exit_date)) then
   if not exists(select 1 from admissions a where a.elder_id=new.id and a.org_id=new.org_id and a.room=new.room_no and a.bed=new.bed_no and state='active')
    then raise exception '请先在入住管理审核床位'; end if;
 elsif new.living_type='居家养老' and new.living='居家养老' and exists(select 1 from admissions where elder_id=new.id and state='active') then
  raise exception '请先办理退住';
 end if;
 return new;
end $$;
drop trigger if exists resident_guard20 on elders;
create trigger resident_guard20 before insert or update on elders for each row execute function resident_guard();

create or replace function public.manage20(op text,p jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare o uuid:=public.current_org(); e elders; a admissions; t care_tasks; v volunteers; token text; info jsonb; b facility_beds;
begin
 if o is null or public.current_role() is distinct from 'admin' then raise exception '仅机构管理员可操作'; end if;
 if op='facility' then
  if p?'name' then
   if coalesce(trim(p->>'name'),'')='' then raise exception '请填写机构名称'; end if;
   update orgs set name=p->>'name',contact=p->>'contact',address=p->>'address' where id=o;
  end if;
  return (select to_jsonb(x) from orgs x where id=o);
 elsif op='bed' then
  insert into facility_beds(org_id,room,bed) values(o,trim(p->>'room'),trim(p->>'bed')) on conflict do nothing;
  select * into strict b from facility_beds where org_id=o and room=trim(p->>'room') and bed=trim(p->>'bed') for update;
  if p?'enabled' then
   if exists(select 1 from admissions where org_id=o and room=b.room and bed=b.bed and state='active') then raise exception '床位已占用'; end if;
   update facility_beds set enabled=(p->>'enabled')::boolean where org_id=o and room=b.room and bed=b.bed;
  end if;
 elsif op='apply' then
  select * into strict e from elders where org_id=o and id=p->>'elderId' for update;
  if not exists(select 1 from facility_beds where org_id=o and room=p->>'room' and bed=p->>'bed' and enabled) then raise exception '床位不可用';end if;
  insert into admissions(org_id,elder_id,room,bed,reason) values(o,e.id,p->>'room',p->>'bed',p->>'reason');
 elsif op in ('admit','reject') then
  select * into strict a from admissions where org_id=o and id=(p->>'id')::uuid and state='pending' for update;
  if op='reject' then
   update admissions set state='rejected',reason=p->>'reason',reviewed_by=auth.uid() where id=a.id;
  else
   perform 1 from facility_beds where org_id=o and room=a.room and bed=a.bed and enabled for update;
   if not found then raise exception '床位已停用';end if;
   update admissions set state='active',reviewed_by=auth.uid(),admitted_on=current_date where id=a.id;
   update elders set living_type='机构养老', living='机构养老',room=a.room,room_no=a.room,bed_no=a.bed,exit_date=null,
    admission_date=current_date,archive_state='在管',updated_at=now() where id=a.elder_id and org_id=o;
   if not found then raise exception '档案已变更';end if;
  end if;
 elsif op='ticket' then
  select * into strict e from elders where org_id=o and id=p->>'elderId';
  if p->>'kind' not in ('elder','family') or coalesce(trim(p->>'recipient'),'')='' then raise exception '请选择授权对象'; end if;
  token=replace(gen_random_uuid()::text,'-','');
  insert into access_tickets values(encode(sha256(token::bytea),'hex'),o,e.id,p->>'kind',p->>'recipient',
   array(select jsonb_array_elements_text(p->'scopes')),now()+interval '30 minutes');
  return to_jsonb(token);
 elsif op='grants' then
  select jsonb_agg(jsonb_build_object('id',s.id,'elder_name',person.name,'family',s.recipient,'phone',person.phone,'scopes',s.scopes,'expires_at',s.expires_at,'revoked_at',s.revoked_at,'created_at',s.created_at) order by s.created_at desc)
   into info from public_sessions s join elders person on person.id=s.elder_id where s.org_id=o and s.role in ('elder','family');
  return coalesce(info,'[]');
 elsif op='revoke' then
  update public_sessions set revoked_at=now(),expires_at=now() where org_id=o and id=(p->>'id')::uuid;
 elsif op='order' then
  select * into strict t from care_tasks where org_id=o and id=(p->>'id')::uuid and workflow for update;
  if t.status='review' and p->>'next' in ('approved','rejected') then
   update care_tasks set status=p->>'next',exception=nullif(p->>'reason','') where id=t.id;
  elsif t.status in ('approved','exception') and p->>'next'='pending' then
   select * into strict v from volunteers where org_id=o and id=p->>'volunteer' and status='active';
   update care_tasks set status='pending',volunteer_id=v.id,volunteer_name=v.name,accepted_at=null where id=t.id;
  elsif t.status in ('review','approved','pending','exception') and p->>'next'='cancelled' then
   update care_tasks set status='cancelled',exception=p->>'reason' where id=t.id;
  else raise exception '订单状态已改变，请刷新'; end if;
 else raise exception '不支持的操作';end if;
 return 'true';
end $$;
revoke all on function manage20(text,jsonb) from public,anon;
grant execute on function manage20(text,jsonb) to authenticated;
create or replace function public.order_guard20() returns trigger language plpgsql as $$
begin
 if tg_op='UPDATE' and old.workflow and not new.workflow then raise exception '不可移除审核流程'; end if;
 if not new.workflow then return new; end if;
 if tg_op='INSERT' then
  if new.status is distinct from 'review' then raise exception '需先审核'; end if;
 elsif new.status is not distinct from old.status then return new;
 elsif not coalesce((old.status='review' and new.status in ('approved','rejected','cancelled')) or
   (old.status in ('approved','exception') and new.status in ('pending','cancelled')) or
   (old.status='pending' and new.status in ('accepted','cancelled')) or
   (old.status='accepted' and new.status in ('done','exception')),false) then raise exception '不允许跳过订单环节'; end if;
 if new.status in ('pending','accepted','done') and new.volunteer_id is null then raise exception '未分配人员';end if;
 if new.status in ('exception','rejected','cancelled') and coalesce(trim(new.exception),'')='' then raise exception '需要原因';end if;
 new.steps=coalesce(new.steps,'[]')||jsonb_build_array(jsonb_build_object('at',now(),'status',new.status,'by',coalesce(auth.uid()::text,new.volunteer_name),'reason',new.exception));
 return new;
end $$;
drop trigger if exists order_guard20 on care_tasks;
create trigger order_guard20 before insert or update on care_tasks for each row execute function order_guard20();

create or replace function public.session20(kind text,credential text,identity_key text default '') returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare k access_tickets; v volunteers; e elders; token text:=gen_random_uuid()::text||gen_random_uuid()::text; deadline timestamptz:=now()+interval '30 days';
begin
 if kind='volunteer' then
  select * into v from volunteers where (id=identity_key or phone=identity_key) and access_code=credential and status='active';
  if not found then raise exception '志愿者编号、机构口令或在岗状态有误';end if;
  k.org_id=v.org_id;
 else
  delete from access_tickets where digest=encode(sha256(credential::bytea),'hex') and session20.kind=access_tickets.kind and expires_at>now() returning * into k;
  if k.kind is distinct from kind or k.elder_id is null then raise exception '授权码无效、已使用或已过期';end if;
  select * into strict e from elders where id=k.elder_id and org_id=k.org_id;
 end if;
 insert into public_sessions(issued20,token_hash,role,org_id,elder_id,volunteer_id,expires_at,scopes,recipient)
 values(true,encode(sha256(token::bytea),'hex'),kind,k.org_id,k.elder_id,v.id,deadline,k.scopes,k.recipient);
 return jsonb_build_object('token',token,'expiresAt',deadline,'role',kind,'scopes',k.scopes);
end $$;

create or replace function public.portal20(ticket text,op text,p jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare s public_sessions; e elders; v volunteers; t care_tasks; result jsonb; m medications; required_scope text;
 n int:=least(500,greatest(1,coalesce((p->>'limit')::int,100))); dt date:=(now() at time zone 'Asia/Shanghai')::date;
begin
 select * into s from public_sessions where issued20 and token_hash=encode(sha256(ticket::bytea),'hex') and expires_at>now() and revoked_at is null;
 if not found then raise exception '授权失效，请重新绑定' using errcode='28000';end if;
 if op='logout' then update public_sessions set revoked_at=now(),expires_at=now() where id=s.id;return 'true';end if;
 if s.role='volunteer' then
  select * into strict v from volunteers where id=s.volunteer_id and org_id=s.org_id and status='active';
  if op='volunteer.me' then return to_jsonb(v)-'access_code';
  elsif op='care_task.list' then
   select jsonb_agg(q) into result from (select * from care_tasks where org_id=s.org_id and type='volunteer'
    and (volunteer_id=v.id or (volunteer_id is null and status='pending' and not workflow)) order by created_at desc limit 200) q;
  elsif op in ('care_task.accept','care_task.update') then
   select * into strict t from care_tasks where org_id=s.org_id and id=(p->>'id')::uuid and type='volunteer' for update;
   if op='care_task.accept' and t.status='pending' and (t.volunteer_id=v.id or (t.volunteer_id is null and not t.workflow)) then
    update care_tasks set status='accepted',volunteer_id=v.id,volunteer_name=v.name,accepted_at=now() where id=t.id returning * into t;
   elsif op='care_task.update' and t.status='accepted' and t.volunteer_id=v.id then
    if nullif(trim(p->>'exception'),'') is not null then
     update care_tasks set exception=p->>'exception',status=case when workflow then 'exception' else status end where id=t.id returning * into t;
    elsif p->>'status'='done' and nullif(trim(p->>'recordContent'),'') is not null and (p->>'durationMin')::int between 1 and 1440 then
     update care_tasks set status='done',completed_at=now(),completed_by=v.name,record_content=p->>'recordContent',record_photos=p->>'recordPhotos',duration_min=(p->>'durationMin')::int where id=t.id returning * into t;
     insert into work_orders(id,org_id,volunteer_id,volunteer_name,task_id,elder_name,service_type,duration_min,amount,period)
     values('WO'||t.id::text,s.org_id,v.id,v.name,t.id::text,t.elder_name,t.service_type,t.duration_min,round(t.duration_min*0.5+10),to_char(now(),'YYYY-MM'));
     update volunteers set total_orders=coalesce(total_orders,0)+1 where id=v.id;
    else raise exception '请填写服务记录和实际时长';end if;
   else raise exception '任务归属或状态不允许此操作';end if;
   return to_jsonb(t);
  elsif op='work_order.list' then select jsonb_agg(w) into result from work_orders w where org_id=s.org_id and volunteer_id=v.id;
  elsif op='emergency.list' then select jsonb_agg(x) into result from emergency_events x where org_id=s.org_id and volunteer_id=v.id;
  else raise exception '操作未授权';end if;
  return coalesce(result,'[]');
 end if;
 select * into strict e from elders where id=s.elder_id and org_id=s.org_id;
 if p?'elderId' and (p->>'elderId') is distinct from e.id then raise exception '老人授权不匹配';end if;
 if op='elder.get' then
  if s.role='elder' then return to_jsonb(e)-'invite_code'; end if;
  return jsonb_build_object('id',e.id,'name',e.name,'org_id',s.org_id,'living',e.living,'living_type',e.living_type,'family',s.recipient,'scopes',s.scopes,
   'history',case when 'health'=any(s.scopes) then e.history end,
   'allergy',case when 'health'=any(s.scopes) then e.allergy end,
   'ability',case when 'care'=any(s.scopes) then e.ability end,
   'room',case when 'care'=any(s.scopes) then e.room_no end,
   'community',case when 'service'=any(s.scopes) then e.community end,
   'phone',case when 'risk'=any(s.scopes) then e.phone end,
   'address',case when 'service'=any(s.scopes) then e.address end,
   'nursing_level',case when 'care'=any(s.scopes) then e.nursing_level end);
 end if;
 if s.role='family' then
  required_scope=case when op in ('alert.list','emergency.list') then 'risk'
   when op in ('vital.list','daily.list','medication.list','brief.list') then 'health'
   when op='care.list' then 'care'
   when op in ('care_task.list','order.create','order.change') then 'service' else null end;
  if not coalesce(required_scope=any(s.scopes),false) then
   if right(op,5)='.list' then return '[]';end if;
   raise exception '未获此项授权';
  end if;
 end if;
 case op
 when 'vital.list' then
  select jsonb_agg(q) into result from (select elder_id,recorded_at,metric,value,unit,is_simulated,source,id from vital_signs
   where org_id=s.org_id and elder_id=e.id and not is_simulated and value is not null and source is distinct from 'simulator'
   and (not p?'metric' or metric=p->>'metric') and (not p?'since' or recorded_at>=(p->>'since')::timestamptz)
   order by recorded_at desc limit n) q;
 when 'care.list' then
  select jsonb_agg(q) into result from (select id,elder_id,recorded_at,record_type,content,recorded_by,value,unit from care_records
   where org_id=s.org_id and elder_id=e.id and not is_simulated order by recorded_at desc limit n) q;
 when 'brief.list' then
  if s.role='family' and not (s.scopes @> array['health','risk','care','service']) then return '[]';end if;
  select jsonb_agg(q) into result from (select id,elder_id,brief_date,family_version,created_at,kind from daily_briefs where org_id=s.org_id and elder_id=e.id and kind='daily' order by created_at desc limit n) q;
 when 'daily.list' then
  select jsonb_agg(q) into result from (select * from daily_records where org_id=s.org_id and elder_id=e.id and (s.role='elder' or type in ('med','medication','meal','health','symptom','checkin','sleep'))
   and (not p?'type' or type=p->>'type') and (not p?'date' or record_date=(p->>'date')::date) order by created_at desc limit n) q;
 when 'daily.insert' then
  if p->>'type' not in ('meal','health','symptom','chat','checkin','sleep') then raise exception '记录类型不正确';end if;
  insert into daily_records(org_id,elder_id,type,title,content,record_date) values(s.org_id,e.id,p->>'type',p->>'title',p->>'content',dt) returning to_jsonb(daily_records) into result;
 when 'medication.list' then
  select jsonb_agg(x) into result from medications x where org_id=s.org_id and elder_id=e.id and active;
 when 'medication.take' then
  select * into strict m from medications where org_id=s.org_id and elder_id=e.id and id=p->>'id' and active for update;
  if not coalesce((p->>'time')=any(regexp_split_to_array(m.times,'[,， ]+')),false) then raise exception '不在用药计划内';end if;
  insert into daily_records(org_id,elder_id,type,title,content,record_date,dose_key)
   values(s.org_id,e.id,'med','服药打卡','['||(p->>'time')||'] '||m.name,dt,m.id||'/'||(p->>'time'));
  update medications set stock=greatest(stock-1,0) where id=m.id returning to_jsonb(medications) into result;
 when 'alert.insert' then
  if nullif(p->>'code','') is null then raise exception '缺少事件码';end if;
  insert into alerts(id,org_id,elder_id,elder_name,type,source,level,text,code,ts)
   values('sos-'||e.id||'-'||(p->>'code'),s.org_id,e.id,e.name,'emergency',p->>'source','critical',p->>'text',p->>'code',coalesce((p->>'ts')::bigint,(extract(epoch from now())*1000)::bigint))
   on conflict(id) do nothing;
  select to_jsonb(x) into result from alerts x where x.id='sos-'||e.id||'-'||(p->>'code') and x.elder_id=e.id;
 when 'alert.list' then
  select jsonb_agg(q) into result from (select * from alerts where org_id=s.org_id and elder_id=e.id and not is_simulated order by created_at desc limit n) q;
 when 'emergency.list' then
  select jsonb_agg(q) into result from (select id,elder_id,alert_id,status,timeline,called_120,ambulance_no,created_at,updated_at,video_room from emergency_events where org_id=s.org_id and elder_id=e.id order by created_at desc limit n) q;
 when 'care_task.list' then
  select jsonb_agg(q) into result from (select id,elder_id,type,service_type,status,content,title,address,scheduled_at,created_at,volunteer_name,exception,record_content,steps,workflow,score,review,note
    from care_tasks where org_id=s.org_id and elder_id=e.id and type='volunteer' and service_type is distinct from '应急处置' order by created_at desc limit n) q;
 when 'order.create' then
   if e.archive_state is distinct from '在管' or coalesce(e.living_type,e.living)='机构养老' then raise exception '当前档案不可预约居家服务';end if;
   if not coalesce(p->>'serviceType' in ('买菜代购','打扫卫生','上门理发','代买药品','其他生活服务') and (p->>'scheduledAt')::timestamptz>now() and trim(p->>'address')<>'',false)
    then raise exception '请选择服务、未来时间和地址';end if;
   insert into care_tasks(org_id,elder_id,elder_name,type,title,content,service_type,address,contact,scheduled_at,status,workflow,note)
    values(s.org_id,e.id,e.name,'volunteer',p->>'serviceType',p->>'content',p->>'serviceType',p->>'address',e.phone,(p->>'scheduledAt')::timestamptz,'review',true,case s.role when 'family' then '家属代下单' else '老人语音叫单' end) returning * into t;
  return to_jsonb(t);
 when 'order.change' then
  if not coalesce((p->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false) then
   raise exception '订单编号无效' using errcode='22023';
  end if;
  select * into t from care_tasks where org_id=s.org_id and elder_id=e.id and id=(p->>'id')::uuid and workflow for update;
  if not found then raise exception '订单不存在或不可访问' using errcode='P0002';end if;
  if p->>'action'='cancel' and t.status in ('review','approved','pending') then
   update care_tasks set status='cancelled',exception=p->>'reason' where id=t.id;
  elsif p->>'action'='edit' and t.status='review' and (p->>'scheduledAt')::timestamptz>now() and trim(p->>'address')<>'' then
   update care_tasks set scheduled_at=(p->>'scheduledAt')::timestamptz,address=p->>'address',content=p->>'content' where id=t.id;
  elsif p->>'action'='rate' and t.status='done' and t.score is null and (p->>'score')::int between 1 and 5 then
   update care_tasks set score=(p->>'score')::int,review=p->>'review' where id=t.id;
  else raise exception '不允许此操作或状态已更新';end if;
  return 'true';
 else raise exception '不支持的操作';
 end case;
 return coalesce(result,'[]');
end $$;
create unique index if not exists one_open_case on emergency_events(org_id,alert_id) where status<>'closed' and alert_id is not null;
create or replace function public.track_case20() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare actor text;
begin
 if new.alert_id is null then return new;end if;
 if tg_op='UPDATE' and (old.status='closed' or new.alert_id is distinct from old.alert_id or
    jsonb_array_length(new.timeline)<=jsonb_array_length(old.timeline)) then raise exception '记录已变化，请刷新后再处理';end if;
 if tg_op='UPDATE' and new.volunteer_id is distinct from old.volunteer_id then
  if old.volunteer_id is not null or new.status='closed' then raise exception '不能重复派发';end if;
  select name into strict new.volunteer_name from volunteers where org_id=new.org_id and id=new.volunteer_id and status='active' for share;
  insert into care_tasks(org_id,elder_id,elder_name,type,title,content,service_type,address,contact,status,volunteer_id,volunteer_name,assignee)
  values(new.org_id,new.elder_id,new.elder_name,'volunteer','应急处置：立即上门查看',coalesce(new.trigger_text,'紧急呼救'),'应急处置',new.address,new.contact,'pending',new.volunteer_id,new.volunteer_name,new.volunteer_name);
 end if;
 select coalesce(name,id::text) into actor from profiles where id=auth.uid() and org_id=new.org_id;
 update alerts set handler=coalesce(actor,handler),updated_at=now(),status=case when new.status='closed' then 'handled' else 'handling' end
  where id=new.alert_id and org_id=new.org_id and elder_id=new.elder_id and status not in ('handled','resolved','false_alarm');
 if not found then raise exception '报警已结束或归属不匹配';end if;
 return new;
end $$;
drop trigger if exists case20 on emergency_events;
create trigger case20 before insert or update on emergency_events for each row execute function track_case20();
create or replace function public.nursing20(task uuid,details text,reading numeric,shift_name text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare t care_tasks; actor text;
begin
 select coalesce(name,id::text) into strict actor from profiles where id=auth.uid() and role in ('admin','nurse');
 select * into strict t from care_tasks where org_id=public.current_org() and id=task and type in ('round','turnover','vital_check','medication') and status='pending' for update;
 if coalesce(trim(details),'')='' or not exists(select 1 from elders where id=t.elder_id and org_id=t.org_id and exit_date is null and archive_state='在管') then raise exception '缺少内容或老人已暂停护理';end if;
 insert into care_records(org_id,elder_id,elder_name,task_id,record_type,content,value,unit,recorded_by,shift,raw)
 values(t.org_id,t.elder_id,t.elder_name,t.id,t.type,details,reading,case when t.type='vital_check' then 'mmHg' end,actor,shift_name,jsonb_build_object('source','admin_nursing_checkin','assignee',t.assignee));
 update care_tasks set status='done',completed_by=actor,completed_at=now() where id=t.id;
end $$;
revoke all on function nursing20(uuid,text,numeric,text) from public,anon;
grant execute on function nursing20(uuid,text,numeric,text) to authenticated;
revoke all on function session20(text,text,text),portal20(text,text,jsonb) from public;
grant execute on function session20(text,text,text),portal20(text,text,jsonb) to anon,authenticated;
notify pgrst,'reload schema';
commit;
