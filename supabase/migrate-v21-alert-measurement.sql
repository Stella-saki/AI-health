-- Apply after V20. Existing alerts and SOS requests may omit a measurement.
begin;
alter table public.alerts add column if not exists measurement_id uuid references public.vital_signs(id);
create unique index if not exists alerts_one_active_measurement
 on public.alerts(org_id, measurement_id)
 where measurement_id is not null and status not in ('handled','resolved','false_alarm');
create or replace function public.validate_alert_measurement() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if tg_op='UPDATE' and new.measurement_id is not distinct from old.measurement_id
   and new.org_id is not distinct from old.org_id and new.elder_id is not distinct from old.elder_id then
  return new;
 end if;
 if new.measurement_id is null then return new; end if;
 if new.type is distinct from 'health' or new.is_simulated is distinct from false or not exists (
  select 1 from vital_signs v where v.id=new.measurement_id and v.org_id=new.org_id and v.elder_id=new.elder_id
   and not v.is_simulated and v.source is distinct from 'simulator' and v.value is not null
 ) then raise exception '测量记录不存在或不属于当前老人' using errcode='23514'; end if;
 return new;
end $$;
revoke all on function public.validate_alert_measurement() from public,anon,authenticated;
drop trigger if exists validate_alert_measurement on public.alerts;
create trigger validate_alert_measurement before insert or update of measurement_id,org_id,elder_id on public.alerts
 for each row execute function public.validate_alert_measurement();
commit;
