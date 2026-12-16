-- 034: (1) A corrected or deleted daily entry moves the stock, wherever it was corrected: app or WhatsApp.
-- (2) The founder's medicine and vaccine program (2026-12-16) as the ready-made plan, a plan per farm that
-- starts from it, and items that last several days or repeat. Needs 033.

-- ---------- 1. Stock follows the daily entries ----------
create or replace function private.json_amount(p jsonb) returns numeric language sql immutable set search_path = '' as $$
    select case when p #>> '{}' ~ '^\d+(\.\d+)?$' then (p #>> '{}')::numeric else 0 end $$;

-- What an entry did to the stock: eggs in (+), feed out (-). Only for items it is known to have moved.
create or replace function private.log_stock(p_farm uuid, a jsonb) returns table (item uuid, amount numeric)
language sql stable security definer set search_path = '' as $$
    select i.id, -private.json_amount(a #> '{feed,kg}') from public.inventory_items i
     where i.farm_id = p_farm and i.id::text = a #>> '{feed,itemId}'
    union all
    select g.id, case when b.value ? 'subTotal' then private.json_amount(b.value -> 'subTotal')
                      else private.json_amount(b.value -> 'crates') * 30 + private.json_amount(b.value -> 'eggs') end
      from jsonb_each(case when jsonb_typeof(a #> '{eggCollection,breakdown}') = 'object' then a #> '{eggCollection,breakdown}' else '{}' end) b
      join lateral (select i.id from public.inventory_items i where i.farm_id = p_farm and lower(trim(i.name)) = lower(trim(b.key)) || ' eggs'
                     order by i.created_at desc limit 1) g on true
    union all
    select i.id, private.json_amount(a #> '{eggCollection,total}') from public.inventory_items i
     where i.farm_id = p_farm and i.id::text = a #>> '{eggCollection,itemId}' and coalesce(a #> '{eggCollection,breakdown}', '{}') = '{}' $$;

create or replace function private.sync_log_stock() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
    if current_setting('app.stock_mark', true) = '1' then return null; end if; -- stock_from_log_as has just moved it
    if not exists (select 1 from public.farms where id = old.farm_id) then return null; end if;
    if tg_op = 'DELETE' and old.batch_id is not null and not exists (select 1 from public.batches where id = old.batch_id) then
        return null; -- the batch was deleted, not this entry: the feed was still eaten
    end if;
    for r in select x.item, sum(x.amount) as diff from (
                 select s.item, s.amount from private.log_stock(old.farm_id, case when tg_op = 'UPDATE' then new.activities end) s
                 union all select s.item, -s.amount from private.log_stock(old.farm_id, old.activities) s) x
              group by x.item having sum(x.amount) <> 0 loop
        if r.diff > 0 then perform private.add_stock(r.item, r.diff, 'Correction - ' || old.log_date, old.log_date);
        else perform private.take_stock(r.item, -r.diff, 'Correction - ' || old.log_date, old.log_date); end if;
    end loop;
    return null;
end $$;
drop trigger if exists sync_log_stock on public.daily_logs;
create trigger sync_log_stock after update of activities or delete on public.daily_logs
    for each row execute function private.sync_log_stock();

-- The trigger does the stock now: back to the plain version of 029
create or replace function public.edit_daily_log_as(p_user uuid, p_log uuid, p_activities jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v public.daily_logs; v_role text;
begin
    select * into v from public.daily_logs where id = p_log for update;
    v_role := private.role_of(p_user, v.farm_id);
    if v_role is null or (v_role = 'worker' and not (v.created_by = p_user and private.in_edit_window(v.farm_id, v.log_date, v.created_at))) then
        return false;
    end if;
    perform set_config('app.actor_id', p_user::text, true);
    update public.daily_logs set activities = p_activities where id = p_log;
    perform set_config('app.actor_id', '', true);
    return true;
end $$;

-- As in 032, but the mark also counts when the app makes it
create or replace function private.record_edit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    v_skip constant text[] := array['id', 'farm_id', 'created_by', 'created_at', 'medication_item_id'];
    v_before jsonb := to_jsonb(old) - v_skip;
    v_after jsonb;
begin
    if current_setting('app.stock_mark', true) = '1' then return null; end if; -- only set inside stock_from_log_as
    if not exists (select 1 from public.farms where id = old.farm_id) then
        return null; -- the whole farm is being deleted
    end if;
    if tg_op = 'UPDATE' then
        v_after := to_jsonb(new) - v_skip;
        if v_after = v_before then return null; end if;
        -- only the batch went away (batch deleted): not a correction
        if new.batch_id is null and v_after - 'batch_id' = v_before - 'batch_id' then return null; end if;
    end if;
    insert into public.record_edits (farm_id, batch_id, record_type, record_id, record_date, logged_by, changed_by, action, before, after)
    values (old.farm_id, old.batch_id, case tg_table_name when 'daily_logs' then 'daily_log' else 'health_log' end,
            old.id, old.log_date, old.created_by, private.actor(), case tg_op when 'UPDATE' then 'edit' else 'delete' end, v_before, v_after);
    return null;
end $$;

-- The same stock step for entries made in the app. Returns the feeds to choose from when there are several.
create or replace function public.stock_from_log(p_log uuid, p_item uuid default null) returns jsonb
language sql security definer set search_path = '' as $$ select public.stock_from_log_as(auth.uid(), p_log, p_item) $$;

-- Add to or take from stock as it is now, not as the screen last saw it. The row rules decide who may.
create or replace function public.adjust_stock(p_item uuid, p_delta numeric) returns numeric
language sql security invoker set search_path = '' as $$
    update public.inventory_items set quantity = greatest(coalesce(quantity, 0) + p_delta, 0) where id = p_item returning quantity $$;

-- ---------- 2. Medicine and vaccine plans ----------
alter table public.health_schedules
    add column if not exists duration_days integer not null default 1 check (duration_days between 1 and 60),
    add column if not exists repeat_days integer check (repeat_days between 1 and 730),
    add column if not exists previous_id uuid references public.health_schedules(id) on delete set null;

-- The founder's program. Kinds of medicine only: which product and how much is for a vet.
delete from public.health_schedules where is_universal;
insert into public.health_schedules (vaccine_name, day_number, duration_days, is_universal, sector, is_compulsory, notes)
select p.name, p.day, p.days, true, s.sector::public.sector, p.must, p.note
  from (values ('Layer'), ('Broiler')) s(sector), (values
    ('Glucose or vitamins', 1, 1, false, null),
    ('Antibiotics + vitamins', 2, 4, false, 'Ask a vet which one and how much.'),
    ('Anticocci', 8, 5, true, 'Ask a vet which one and how much.'),
    ('1st Gumboro vaccine (IBD)', 10, 1, false, null),
    ('1st Lasota vaccine (ND)', 15, 1, false, null),
    ('2nd Gumboro vaccine (IBD)', 20, 1, false, null),
    ('Anticocci + antibiotics + CRD drugs (repeat)', 24, 5, false, 'Ask a vet which ones and how much.'),
    ('2nd Lasota vaccine (ND)', 30, 1, false, null),
    ('Pox vaccine', 35, 1, false, 'Week 5. For cockerels, turkeys and pullets.'),
    ('Anticocci + antibiotics + vitamins (repeat)', 40, 1, false, 'Ask a vet which ones and how much.'),
    ('3rd Lasota vaccine (ND)', 45, 1, false, null),
    ('Deworm', 50, 1, false, 'Week 7. Ask a vet which one and how much.'),
    ('Vitamins', 51, 2, false, null),
    ('Anticocci + antibiotics + CRD drugs (repeat)', 53, 5, false, 'Ask a vet which ones and how much.')) p(name, day, days, must, note)
 where not (s.sector = 'Broiler' and p.name = 'Pox vaccine');

-- A farm's own plan, for its next batches. No rows = the farm uses the ready-made plan.
create table if not exists public.farm_plan_items (
    id uuid primary key default gen_random_uuid(),
    farm_id uuid not null references public.farms(id) on delete cascade,
    vaccine_name text not null check (length(trim(vaccine_name)) between 1 and 200),
    day_number integer not null check (day_number between 1 and 1000),
    duration_days integer not null default 1 check (duration_days between 1 and 60),
    repeat_days integer check (repeat_days between 1 and 730),
    sector public.sector, -- null = all birds
    is_compulsory boolean not null default false,
    notes text,
    created_at timestamptz not null default now()
);
create index if not exists idx_farm_plan_items_farm on public.farm_plan_items(farm_id);
alter table public.farm_plan_items enable row level security;
revoke all on public.farm_plan_items from anon;
grant select, insert, update, delete on public.farm_plan_items to authenticated, service_role;
drop policy if exists farm_plan_items_manage on public.farm_plan_items;
create policy farm_plan_items_manage on public.farm_plan_items for all to authenticated
    using (private.can_manage(farm_id)) with check (private.can_manage(farm_id));

-- Give the farm its own copy of the ready-made plan, to change. Does nothing when it already has a plan.
create or replace function public.start_farm_plan_as(p_user uuid, p_farm uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
    if coalesce(private.role_of(p_user, p_farm), '') not in ('owner', 'manager') then return false; end if;
    perform 1 from public.farms where id = p_farm for update; -- one at a time
    if exists (select 1 from public.farm_plan_items where farm_id = p_farm) then return true; end if;
    insert into public.farm_plan_items (farm_id, vaccine_name, day_number, duration_days, sector, is_compulsory, notes)
    select p_farm, u.vaccine_name, u.day_number, u.duration_days,
           case when count(distinct u.sector) = 1 then min(u.sector::text)::public.sector end, bool_or(u.is_compulsory), min(u.notes)
      from public.health_schedules u where u.is_universal group by 2, 3, 4;
    return true;
end $$;

-- Put the farm's plan (or the ready-made one) on a batch, from its age. Days that are over are left out, and
-- so is anything already open on the batch. Returns how many items were added; null = not allowed.
create or replace function public.apply_plan_as(p_user uuid, p_batch uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare b public.batches; v_own boolean; v_count integer;
begin
    select * into b from public.batches where id = p_batch for update;
    if b.id is null or coalesce(private.role_of(p_user, b.farm_id), '') not in ('owner', 'manager') then return null; end if;
    if b.start_date is null then raise exception 'This batch has no start date yet'; end if;
    v_own := exists (select 1 from public.farm_plan_items f where f.farm_id = b.farm_id);
    insert into public.health_schedules (batch_id, vaccine_name, scheduled_date, day_number, duration_days, repeat_days, is_universal, sector, is_compulsory, notes, completed)
    select b.id, p.vaccine_name, b.start_date + p.day_number - 1, p.day_number, p.duration_days, p.repeat_days, false, b.sector::text::public.sector, p.is_compulsory, p.notes, false
      from (select f.vaccine_name, f.day_number, f.duration_days, f.repeat_days, f.is_compulsory, f.notes from public.farm_plan_items f
             where v_own and f.farm_id = b.farm_id and (f.sector is null or f.sector::text = b.sector::text)
            union all
            select u.vaccine_name, u.day_number, u.duration_days, null, u.is_compulsory, u.notes from public.health_schedules u
             where not v_own and u.is_universal and u.sector::text = b.sector::text) p
     where b.start_date + p.day_number - 1 + p.duration_days - 1 >= private.lagos_today()
       and not exists (select 1 from public.health_schedules h where h.batch_id = b.id and h.vaccine_name = p.vaccine_name
                         and h.scheduled_date = b.start_date + p.day_number - 1);
    get diagnostics v_count = row_count;
    return v_count;
end $$;

create or replace function public.start_farm_plan(p_farm uuid) returns boolean
language sql security definer set search_path = '' as $$ select public.start_farm_plan_as(auth.uid(), p_farm) $$;
create or replace function public.apply_plan(p_batch uuid) returns integer
language sql security definer set search_path = '' as $$ select public.apply_plan_as(auth.uid(), p_batch) $$;

-- "Every 8 weeks": ticking one adds the next, counted from the day it was given. Unticking takes it away again.
create or replace function private.repeat_schedule() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if coalesce(new.completed, false) and not coalesce(old.completed, false) then
        if not exists (select 1 from public.health_schedules where previous_id = new.id) then
            insert into public.health_schedules (batch_id, vaccine_name, scheduled_date, duration_days, repeat_days, is_universal, sector, is_compulsory, dosage, administration_method, notes, completed, previous_id)
            values (new.batch_id, new.vaccine_name, private.lagos_today() + new.repeat_days, new.duration_days, new.repeat_days, false, new.sector,
                    new.is_compulsory, new.dosage, new.administration_method, new.notes, false, new.id);
        end if;
    elsif coalesce(old.completed, false) and not coalesce(new.completed, false) then
        delete from public.health_schedules where previous_id = new.id and not coalesce(completed, false);
    end if;
    return null;
end $$;
drop trigger if exists repeat_schedule on public.health_schedules;
create trigger repeat_schedule after update of completed on public.health_schedules
    for each row when (new.repeat_days is not null and new.batch_id is not null) execute function private.repeat_schedule();

-- ---------- Who may call what ----------
revoke all on function private.json_amount(jsonb), private.log_stock(uuid, jsonb), private.sync_log_stock(), private.repeat_schedule() from public, anon, authenticated;
revoke all on function public.start_farm_plan_as(uuid, uuid), public.apply_plan_as(uuid, uuid), public.edit_daily_log_as(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.start_farm_plan_as(uuid, uuid), public.apply_plan_as(uuid, uuid), public.edit_daily_log_as(uuid, uuid, jsonb) to service_role;
revoke all on function public.stock_from_log(uuid, uuid), public.adjust_stock(uuid, numeric), public.start_farm_plan(uuid), public.apply_plan(uuid) from public, anon;
grant execute on function public.stock_from_log(uuid, uuid), public.adjust_stock(uuid, numeric), public.start_farm_plan(uuid), public.apply_plan(uuid) to authenticated;
