-- Apply after V21. Historical cases have no verified task link and remain unchanged.
begin;
alter table public.emergency_events add column if not exists response_task_id uuid references public.care_tasks(id);
create unique index if not exists emergency_response_task_unique on public.emergency_events(response_task_id) where response_task_id is not null;
create or replace function public.track_case20() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare actor text;
begin
 if tg_op='INSERT' and new.response_task_id is not null then raise exception '任务编号由派发流程生成';end if;
 if tg_op='UPDATE' and new.response_task_id is distinct from old.response_task_id then raise exception '不可修改已关联的处置任务';end if;
 if new.alert_id is null then return new;end if;
 if tg_op='UPDATE' and (old.status='closed' or new.alert_id is distinct from old.alert_id or
    jsonb_array_length(new.timeline)<=jsonb_array_length(old.timeline)) then raise exception '记录已变化，请刷新后再处理';end if;
 if tg_op='UPDATE' and new.volunteer_id is distinct from old.volunteer_id then
  if old.volunteer_id is not null or new.status='closed' then raise exception '不能重复派发';end if;
  select name into strict new.volunteer_name from volunteers where org_id=new.org_id and id=new.volunteer_id and status='active' for share;
  insert into care_tasks(org_id,elder_id,elder_name,type,title,content,service_type,address,contact,status,volunteer_id,volunteer_name,assignee)
  values(new.org_id,new.elder_id,new.elder_name,'volunteer','应急处置：立即上门查看',coalesce(new.trigger_text,'紧急呼救'),'应急处置',new.address,new.contact,'pending',new.volunteer_id,new.volunteer_name,new.volunteer_name)
  returning id into new.response_task_id;
 end if;
 select coalesce(name,id::text) into actor from profiles where id=auth.uid() and org_id=new.org_id;
 update alerts set handler=coalesce(actor,handler),updated_at=now(),status=case when new.status='closed' then 'handled' else 'handling' end
  where id=new.alert_id and org_id=new.org_id and elder_id=new.elder_id and status not in ('handled','resolved','false_alarm');
 if not found then raise exception '报警已结束或归属不匹配';end if;
 return new;
end $$;
commit;
