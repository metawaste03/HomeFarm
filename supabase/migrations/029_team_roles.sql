-- 029: Team roles. Several people, each on their own WhatsApp, share one farm as worker, manager or
-- owner (CEO). Access is decided HERE, so hiding a screen in the app is never the only protection.
-- The bot uses the service role (which skips these rules) and checks the role itself via wa_farms().
--
--   worker : logs deaths/feed/eggs; sees and corrects only own entries of today;
--            health/medicine only if can_log_health is on
--   manager: all production, batches, health, stock, tasks; adds/removes workers;
--            money only if can_see_money is on (only the owner can switch it)
--   owner  : everything. The owner is farms.owner_id.

create schema if not exists private;
grant usage on schema private to authenticated, service_role;

-- ---------- New columns and tables ----------
alter table public.farm_members
    add column if not exists can_see_money boolean not null default false,
    add column if not exists can_log_health boolean not null default false;

-- How long a worker may correct an own entry. Null = until the end of the same day.
alter table public.farms add column if not exists worker_edit_minutes integer
    check (worker_edit_minutes is null or worker_edit_minutes between 0 and 1440);

alter table public.health_schedules
    add column if not exists completed_by uuid references public.users(id) on delete set null,
    add column if not exists completed_at timestamptz;

-- Invites are tied to one WhatsApp number, work once and expire.
create table if not exists public.team_invites (
    id uuid primary key default gen_random_uuid(),
    farm_id uuid not null references public.farms(id) on delete cascade,
    name text not null,
    wa_id text not null,
    role public.farm_role not null check (role in ('manager', 'worker')),
    can_see_money boolean not null default false,
    can_log_health boolean not null default false,
    code text not null unique,
    created_by uuid not null references public.users(id) on delete cascade,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null default now() + interval '7 days',
    accepted_at timestamptz,
    accepted_by uuid references public.users(id) on delete set null
);
create index if not exists team_invites_farm_idx on public.team_invites (farm_id);
alter table public.team_invites enable row level security;

-- What an entry said before and after a change. Written only by the triggers below.
create table if not exists public.record_edits (
    id uuid primary key default gen_random_uuid(),
    farm_id uuid not null references public.farms(id) on delete cascade,
    batch_id uuid,
    record_type text not null check (record_type in ('daily_log', 'health_log')),
    record_id uuid not null,
    record_date date,
    logged_by uuid,
    changed_by uuid,
    action text not null check (action in ('edit', 'delete')),
    before jsonb not null,
    after jsonb,
    created_at timestamptz not null default now()
);
create index if not exists record_edits_farm_idx on public.record_edits (farm_id, created_at desc);
alter table public.record_edits enable row level security;

-- Batch sale money lives apart from the batch, because workers must read batches.
create table if not exists public.batch_finances (
    batch_id uuid primary key references public.batches(id) on delete cascade,
    sale_revenue numeric check (sale_revenue >= 0),
    total_costs numeric check (total_costs >= 0),
    updated_at timestamptz not null default now()
);
alter table public.batch_finances enable row level security;
insert into public.batch_finances (batch_id, sale_revenue, total_costs)
    select id, sale_revenue, total_costs from public.batches
     where sale_revenue is not null or total_costs is not null
    on conflict do nothing;
update public.batches set sale_revenue = null, total_costs = null
 where sale_revenue is not null or total_costs is not null;

create index if not exists farm_members_user_idx on public.farm_members (user_id);

-- ---------- Who is allowed what ----------
create or replace function private.lagos_today() returns date language sql stable set search_path = '' as $$
    select (now() at time zone 'Africa/Lagos')::date $$;

-- 'owner' | 'manager' | 'worker' | null
create or replace function private.role_of(p_user uuid, p_farm uuid) returns text
language sql stable security definer set search_path = '' as $$
    select case
        when p_user is null then null
        when exists (select 1 from public.farms f where f.id = p_farm and f.owner_id = p_user) then 'owner'
        else (select m.role::text from public.farm_members m
               where m.farm_id = p_farm and m.user_id = p_user and m.role in ('manager', 'worker'))
    end $$;

create or replace function private.can_manage(p_farm uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(private.role_of(auth.uid(), p_farm) in ('owner', 'manager'), false) $$;

create or replace function private.is_member(p_farm uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select private.role_of(auth.uid(), p_farm) is not null $$;

create or replace function private.can_see_money(p_farm uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select case private.role_of(auth.uid(), p_farm)
        when 'owner' then true
        when 'manager' then (select m.can_see_money from public.farm_members m where m.farm_id = p_farm and m.user_id = auth.uid())
        else false end $$;

create or replace function private.user_can_log_health(p_user uuid, p_farm uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select case private.role_of(p_user, p_farm)
        when 'owner' then true
        when 'manager' then true
        when 'worker' then (select m.can_log_health from public.farm_members m where m.farm_id = p_farm and m.user_id = p_user)
        else false end $$;

create or replace function private.can_log_health(p_farm uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select private.user_can_log_health(auth.uid(), p_farm) $$;

-- Still inside the time a worker may correct an own entry?
create or replace function private.in_edit_window(p_farm uuid, p_date date, p_created timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
    select p_date = private.lagos_today()
       and (p_created at time zone 'Africa/Lagos')::date = private.lagos_today()
       and coalesce((select f.worker_edit_minutes is null or now() <= p_created + make_interval(mins => f.worker_edit_minutes)
                       from public.farms f where f.id = p_farm), false) $$;

create or replace function private.batch_farm(p_batch uuid) returns uuid
language sql stable security definer set search_path = '' as $$ select farm_id from public.batches where id = p_batch $$;
create or replace function private.item_farm(p_item uuid) returns uuid
language sql stable security definer set search_path = '' as $$ select farm_id from public.inventory_items where id = p_item $$;

-- The person acting: the signed-in app user, or the WhatsApp user the bot acts for.
create or replace function private.actor() returns uuid language sql stable set search_path = '' as $$
    select coalesce(auth.uid(), nullif(current_setting('app.actor_id', true), '')::uuid) $$;

-- ---------- Triggers ----------
-- Entries: the author, farm and time cannot be faked or changed, and the batch must be on the same farm.
create or replace function private.guard_entry() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        if auth.uid() is not null then
            new.created_by := auth.uid();
            new.created_at := now();
        end if;
    else
        new.id := old.id;
        new.farm_id := old.farm_id;
        new.created_by := old.created_by;
        new.created_at := old.created_at;
    end if;
    if new.batch_id is not null and (tg_op = 'INSERT' or new.batch_id is distinct from old.batch_id)
       and private.batch_farm(new.batch_id) is distinct from new.farm_id then
        raise exception 'This batch is not on this farm';
    end if;
    return new;
end $$;
drop trigger if exists guard_daily_log on public.daily_logs;
create trigger guard_daily_log before insert or update on public.daily_logs
    for each row execute function private.guard_entry();
drop trigger if exists guard_health_log on public.health_logs;
create trigger guard_health_log before insert or update on public.health_logs
    for each row execute function private.guard_entry();

create or replace function private.record_edit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    v_skip constant text[] := array['id', 'farm_id', 'created_by', 'created_at', 'medication_item_id'];
    v_before jsonb := to_jsonb(old) - v_skip;
    v_after jsonb;
begin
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
drop trigger if exists record_daily_log_edit on public.daily_logs;
create trigger record_daily_log_edit after update or delete on public.daily_logs
    for each row execute function private.record_edit();
drop trigger if exists record_health_log_edit on public.health_logs;
create trigger record_health_log_edit after update or delete on public.health_logs
    for each row execute function private.record_edit();

-- Batch money written to the old columns is moved to batch_finances, and refused without the money right.
create or replace function private.split_batch_money() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if new.sale_revenue is null and new.total_costs is null then return new; end if;
    if auth.uid() is not null and not private.can_see_money(new.farm_id) then
        raise exception 'You do not have access to this farm''s money records';
    end if;
    if tg_op = 'INSERT' then raise exception 'Record sale money when closing the batch'; end if;
    insert into public.batch_finances (batch_id, sale_revenue, total_costs) values (new.id, new.sale_revenue, new.total_costs)
    on conflict (batch_id) do update set
        sale_revenue = coalesce(excluded.sale_revenue, public.batch_finances.sale_revenue),
        total_costs = coalesce(excluded.total_costs, public.batch_finances.total_costs), updated_at = now();
    new.sale_revenue := null;
    new.total_costs := null;
    return new;
end $$;
drop trigger if exists split_batch_money on public.batches;
create trigger split_batch_money before insert or update on public.batches
    for each row execute function private.split_batch_money();

-- Vaccination/medicine plan: note who ticked an item. A worker can only tick, or untick an own tick.
create or replace function private.guard_schedule() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_keep constant text[] := array['completed', 'completed_by', 'completed_at'];
begin
    if auth.uid() is not null and private.role_of(auth.uid(), private.batch_farm(old.batch_id)) = 'worker' then
        if to_jsonb(new) - v_keep <> to_jsonb(old) - v_keep then
            raise exception 'Only a manager or the owner can change the plan';
        end if;
        if old.completed and not coalesce(new.completed, false) and old.completed_by is distinct from auth.uid() then
            raise exception 'Only a manager or the owner can undo this';
        end if;
    end if;
    if coalesce(new.completed, false) is distinct from coalesce(old.completed, false) then
        new.completed_by := case when new.completed then private.actor() end;
        new.completed_at := case when new.completed then now() end;
    elsif auth.uid() is not null then
        new.completed_by := old.completed_by;
        new.completed_at := old.completed_at;
    end if;
    return new;
end $$;
drop trigger if exists guard_schedule on public.health_schedules;
create trigger guard_schedule before update on public.health_schedules
    for each row execute function private.guard_schedule();

-- A user may not change the stored email: the bot looks accounts up by it.
create or replace function private.keep_user_email() returns trigger language plpgsql set search_path = '' as $$
begin
    if auth.uid() is not null then new.email := old.email; end if;
    return new;
end $$;
drop trigger if exists keep_user_email on public.users;
create trigger keep_user_email before update on public.users
    for each row execute function private.keep_user_email();

-- ---------- Row rules ----------
drop policy if exists farms_select_own on public.farms;
drop policy if exists farms_update_own on public.farms;
-- owner_id is checked directly too, so a farm can be read back in the same statement that creates it
create policy farms_select on public.farms for select to authenticated
    using (owner_id = (select auth.uid()) or private.is_member(id));
create policy farms_update_own on public.farms for update to authenticated
    using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

drop policy if exists batches_all_own on public.batches;
create policy batches_select on public.batches for select to authenticated using (private.is_member(farm_id));
create policy batches_insert on public.batches for insert to authenticated with check (private.can_manage(farm_id));
create policy batches_update on public.batches for update to authenticated
    using (private.can_manage(farm_id)) with check (private.can_manage(farm_id));
-- Deleting a batch erases all its records for good, so only the owner can
create policy batches_delete on public.batches for delete to authenticated
    using (private.role_of((select auth.uid()), farm_id) = 'owner');

create policy batch_finances_select on public.batch_finances for select to authenticated
    using (private.can_see_money(private.batch_farm(batch_id)));

drop policy if exists daily_logs_all_own on public.daily_logs;
create policy daily_logs_select on public.daily_logs for select to authenticated
    using (private.can_manage(farm_id)
        or (created_by = (select auth.uid()) and log_date = private.lagos_today() and private.is_member(farm_id)));
create policy daily_logs_insert on public.daily_logs for insert to authenticated
    with check (created_by = (select auth.uid()) and (private.can_manage(farm_id)
        or (log_date = private.lagos_today() and private.is_member(farm_id))));
create policy daily_logs_update on public.daily_logs for update to authenticated
    using (private.can_manage(farm_id) or (created_by = (select auth.uid()) and private.is_member(farm_id)
        and private.in_edit_window(farm_id, log_date, created_at)))
    with check (private.can_manage(farm_id) or (created_by = (select auth.uid()) and private.is_member(farm_id)
        and private.in_edit_window(farm_id, log_date, created_at)));
create policy daily_logs_delete on public.daily_logs for delete to authenticated using (private.can_manage(farm_id));

drop policy if exists health_logs_member_all on public.health_logs;
create policy health_logs_select on public.health_logs for select to authenticated
    using (private.can_manage(farm_id)
        or (created_by = (select auth.uid()) and log_date = private.lagos_today() and private.can_log_health(farm_id)));
create policy health_logs_insert on public.health_logs for insert to authenticated
    with check (created_by = (select auth.uid()) and (private.can_manage(farm_id)
        or (log_date = private.lagos_today() and private.can_log_health(farm_id))));
create policy health_logs_update on public.health_logs for update to authenticated
    using (private.can_manage(farm_id) or (created_by = (select auth.uid()) and private.can_log_health(farm_id)
        and private.in_edit_window(farm_id, log_date, created_at)))
    with check (private.can_manage(farm_id) or (created_by = (select auth.uid()) and private.can_log_health(farm_id)
        and private.in_edit_window(farm_id, log_date, created_at)));
create policy health_logs_delete on public.health_logs for delete to authenticated using (private.can_manage(farm_id));

drop policy if exists health_schedules_select on public.health_schedules;
drop policy if exists health_schedules_insert on public.health_schedules;
drop policy if exists health_schedules_update on public.health_schedules;
drop policy if exists health_schedules_delete on public.health_schedules;
create policy health_schedules_select on public.health_schedules for select to authenticated
    using (is_universal or private.can_log_health(private.batch_farm(batch_id)));
create policy health_schedules_insert on public.health_schedules for insert to authenticated
    with check (is_universal = false and private.can_manage(private.batch_farm(batch_id)));
create policy health_schedules_update on public.health_schedules for update to authenticated
    using (is_universal = false and private.can_log_health(private.batch_farm(batch_id)))
    with check (is_universal = false and private.can_log_health(private.batch_farm(batch_id)));
create policy health_schedules_delete on public.health_schedules for delete to authenticated
    using (is_universal = false and private.can_manage(private.batch_farm(batch_id)));

drop policy if exists inventory_items_all_own on public.inventory_items;
create policy inventory_items_manage on public.inventory_items for all to authenticated
    using (private.can_manage(farm_id)) with check (private.can_manage(farm_id));
drop policy if exists suppliers_all_own on public.suppliers;
create policy suppliers_manage on public.suppliers for all to authenticated
    using (private.can_manage(farm_id)) with check (private.can_manage(farm_id));
drop policy if exists tasks_all_own on public.tasks;
create policy tasks_manage on public.tasks for all to authenticated
    using (private.can_manage(farm_id)) with check (private.can_manage(farm_id));

-- Stock movements that carry a cost are money records
drop policy if exists transactions_all_own on public.transactions;
create policy transactions_manage on public.transactions for all to authenticated
    using (private.can_manage(private.item_farm(item_id)) and (coalesce(cost, 0) = 0 or private.can_see_money(private.item_farm(item_id))))
    with check (private.can_manage(private.item_farm(item_id)) and (coalesce(cost, 0) = 0 or private.can_see_money(private.item_farm(item_id))));

drop policy if exists sales_all_own on public.sales;
create policy sales_money on public.sales for all to authenticated
    using (private.can_see_money(farm_id)) with check (private.can_see_money(farm_id));
drop policy if exists expenses_all_own on public.expenses;
create policy expenses_money on public.expenses for all to authenticated
    using (private.can_see_money(farm_id)) with check (private.can_see_money(farm_id));

drop policy if exists "Users can read triggered actions for their farms" on public.triggered_actions;
drop policy if exists "Users can insert triggered actions for their farms" on public.triggered_actions;
drop policy if exists "Users can update triggered actions for their farms" on public.triggered_actions;
drop policy if exists "Users can delete triggered actions for their farms" on public.triggered_actions;
create policy triggered_actions_manage on public.triggered_actions for all to authenticated
    using (private.can_manage(farm_id)) with check (private.can_manage(farm_id));

-- Members, invites and history are read directly, but changed only through the functions below
drop policy if exists farm_members_manage_own on public.farm_members;
drop policy if exists farm_members_select_own on public.farm_members;
create policy farm_members_select on public.farm_members for select to authenticated
    using (user_id = (select auth.uid()) or private.can_manage(farm_id));
create policy team_invites_select on public.team_invites for select to authenticated using (private.can_manage(farm_id));
create policy record_edits_select on public.record_edits for select to authenticated using (private.can_manage(farm_id));

-- The old email invites never worked; close them
drop policy if exists "Farm managers can create invites" on public.invites;
drop policy if exists "Farm managers can update invites" on public.invites;
drop policy if exists "Farm members can view own farm invites" on public.invites;
drop policy if exists "Users can accept own invites" on public.invites;
drop policy if exists "Users can view own email invites" on public.invites;

-- Health photos: "<farm id>/<file>"
drop policy if exists health_photos_member_read on storage.objects;
drop policy if exists health_photos_member_insert on storage.objects;
drop policy if exists health_photos_member_delete on storage.objects;
create policy health_photos_read on storage.objects for select to authenticated
    using (bucket_id = 'health-photos' and (private.can_manage(((storage.foldername(name))[1])::uuid)
        or (owner_id = (select auth.uid())::text and private.can_log_health(((storage.foldername(name))[1])::uuid))));
create policy health_photos_insert on storage.objects for insert to authenticated
    with check (bucket_id = 'health-photos' and private.can_log_health(((storage.foldername(name))[1])::uuid));
create policy health_photos_delete on storage.objects for delete to authenticated
    using (bucket_id = 'health-photos' and private.can_manage(((storage.foldername(name))[1])::uuid));

drop function if exists public.is_farm_member(uuid);
drop function if exists public.user_has_farm_access(uuid);

-- ---------- Team functions for the app ----------
-- "0803 123 4567" / "+234 803 123 4567" -> 2348031234567
create or replace function private.normal_phone(p text) returns text language plpgsql immutable set search_path = '' as $$
declare v text := regexp_replace(coalesce(p, ''), '\D', '', 'g');
begin
    if v like '00%' then v := substr(v, 3); end if;
    if v ~ '^2340\d{10}$' then v := '234' || substr(v, 5); end if;
    if v ~ '^0[789]\d{9}$' then v := '234' || substr(v, 2); end if;
    if v ~ '^[789]\d{9}$' then v := '234' || v; end if;
    if v !~ '^[1-9]\d{9,14}$' or (v like '234%' and v !~ '^234[789]\d{9}$') then
        raise exception 'Please check the WhatsApp number, e.g. 0803 123 4567';
    end if;
    return v;
end $$;

create or replace function public.create_team_invite(p_farm uuid, p_name text, p_phone text, p_role text,
    p_money boolean default false, p_health boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    v_me uuid := auth.uid();
    v_role text := private.role_of(v_me, p_farm);
    v_wa text;
    v_code text;
    v_bytes bytea;
    v_chars constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
begin
    if p_role is null or p_role not in ('manager', 'worker') then raise exception 'Choose worker or manager'; end if;
    if v_role is null or v_role = 'worker' then raise exception 'You cannot add people to this farm'; end if;
    if v_role = 'manager' and p_role <> 'worker' then raise exception 'Managers can only add workers'; end if;
    if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Please enter the person''s name'; end if;
    v_wa := private.normal_phone(p_phone);
    if exists (select 1 from public.wa_contacts c where c.wa_id = v_wa and private.role_of(c.user_id, p_farm) is not null) then
        raise exception 'This number is already on the team';
    end if;
    if v_role = 'manager' and exists (select 1 from public.team_invites
        where farm_id = p_farm and wa_id = v_wa and role = 'manager' and accepted_at is null and expires_at > now()) then
        raise exception 'The owner has already invited this number';
    end if;
    delete from public.team_invites where farm_id = p_farm and wa_id = v_wa and accepted_at is null;
    if (select count(*) from public.team_invites where farm_id = p_farm and accepted_at is null and expires_at > now()) >= 50 then
        raise exception 'Too many open invites. Cancel some first';
    end if;
    v_bytes := extensions.gen_random_bytes(10);
    select string_agg(substr(v_chars, 1 + get_byte(v_bytes, i) % length(v_chars), 1), '') into v_code from generate_series(0, 9) i;
    insert into public.team_invites (farm_id, name, wa_id, role, can_see_money, can_log_health, code, created_by)
    values (p_farm, left(trim(p_name), 60), v_wa, p_role::public.farm_role,
            p_role = 'manager' and coalesce(p_money, false), p_role = 'worker' and coalesce(p_health, false), v_code, v_me);
    return jsonb_build_object('code', v_code, 'wa_id', v_wa);
end $$;

create or replace function public.cancel_team_invite(p_invite uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.team_invites;
begin
    select * into v from public.team_invites where id = p_invite and accepted_at is null;
    if not found or not private.can_manage(v.farm_id) then raise exception 'Invite not found'; end if;
    if v.role = 'manager' and private.role_of(auth.uid(), v.farm_id) <> 'owner' then
        raise exception 'Only the owner can cancel a manager''s invite';
    end if;
    delete from public.team_invites where id = p_invite;
end $$;

create or replace function public.update_team_member(p_member uuid, p_role text, p_money boolean, p_health boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v public.farm_members;
    v_role text;
    v_target text;
begin
    select * into v from public.farm_members where id = p_member for update;
    v_role := private.role_of(auth.uid(), v.farm_id);
    v_target := private.role_of(v.user_id, v.farm_id);
    if v_role is null or v_role = 'worker' then raise exception 'Person not found'; end if;
    if v_target = 'owner' then raise exception 'The owner''s role cannot be changed'; end if;
    if p_role is null or p_role not in ('manager', 'worker') then raise exception 'Choose worker or manager'; end if;
    if v_role = 'manager' and (v_target is distinct from 'worker' or p_role <> 'worker') then
        raise exception 'Managers can only change workers';
    end if;
    update public.farm_members set role = p_role::public.farm_role,
        can_see_money = p_role = 'manager' and coalesce(p_money, false),
        can_log_health = p_role = 'worker' and coalesce(p_health, false)
     where id = p_member;
end $$;

create or replace function private.drop_member(p_user uuid, p_farm uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
    delete from public.farm_members where user_id = p_user and farm_id = p_farm;
    update public.wa_contacts set farm_id = null, batch_id = null, updated_at = now() where user_id = p_user and farm_id = p_farm;
end $$;

-- Their past entries stay on the farm.
create or replace function public.remove_team_member(p_member uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v public.farm_members;
    v_role text;
    v_target text;
begin
    select * into v from public.farm_members where id = p_member;
    v_role := private.role_of(auth.uid(), v.farm_id);
    v_target := private.role_of(v.user_id, v.farm_id);
    if v_role is null then raise exception 'Person not found'; end if;
    if v_target = 'owner' then raise exception 'The owner cannot be removed'; end if;
    if v.user_id <> auth.uid() and not (v_role = 'owner' or (v_role = 'manager' and v_target = 'worker')) then
        raise exception 'You cannot remove this person';
    end if;
    perform private.drop_member(v.user_id, v.farm_id);
end $$;

create or replace function public.set_worker_edit_window(p_farm uuid, p_minutes integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
    if not private.can_manage(p_farm) then raise exception 'You cannot change this'; end if;
    update public.farms set worker_edit_minutes = p_minutes where id = p_farm;
end $$;

-- Everyone on the farm, plus people who left but have entries (so old entries still show a name).
create or replace function public.farm_team(p_farm uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not private.can_manage(p_farm) then raise exception 'You cannot see this team'; end if;
    return (
        with people as (
            select user_id from public.farm_members where farm_id = p_farm
            union select created_by from public.daily_logs where farm_id = p_farm
            union select created_by from public.health_logs where farm_id = p_farm
            union select changed_by from public.record_edits where farm_id = p_farm and changed_by is not null
        )
        select coalesce(jsonb_agg(jsonb_build_object(
            'member_id', m.id, 'user_id', p.user_id,
            'name', coalesce(nullif(u.full_name, ''), w.name, 'Unnamed'),
            'role', private.role_of(p.user_id, p_farm),
            'can_see_money', coalesce(m.can_see_money, false), 'can_log_health', coalesce(m.can_log_health, false),
            'phone', case when w.wa_id is not null then '+' || left(w.wa_id, 3) || ' ••• ' || right(w.wa_id, 4) end,
            'joined_at', m.joined_at) order by m.joined_at), '[]'::jsonb)
        from people p
        left join public.farm_members m on m.farm_id = p_farm and m.user_id = p.user_id
        left join public.users u on u.id = p.user_id
        left join lateral (select c.wa_id, c.name from public.wa_contacts c where c.user_id = p.user_id order by c.updated_at desc limit 1) w on true
    );
end $$;

-- A person's farms with role and switches (the app uses it to pick screens, the bot to check rights).
create or replace function private.farms_of(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'location', f.location, 'role', r.role,
        'can_see_money', r.role = 'owner' or (r.role = 'manager' and m.can_see_money),
        'can_log_health', r.role in ('owner', 'manager') or m.can_log_health,
        'worker_edit_minutes', f.worker_edit_minutes) order by (r.role = 'owner') desc, f.created_at), '[]'::jsonb)
    from public.farms f
    left join public.farm_members m on m.farm_id = f.id and m.user_id = p_user
    cross join lateral (select private.role_of(p_user, f.id) as role) r
    where (f.owner_id = p_user or m.user_id is not null) and r.role is not null $$;

create or replace function public.my_farms() returns jsonb
language sql stable security definer set search_path = '' as $$ select private.farms_of(auth.uid()) $$;

-- ---------- Functions for the bot (service role only) ----------
create or replace function public.wa_farms(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$ select private.farms_of(p_user) $$;

-- Returns status: invalid | wrong_number | already | joined
create or replace function public.accept_team_invite(p_wa_id text, p_code text, p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.team_invites; v_by text; v_status text := 'joined';
begin
    select * into v from public.team_invites where code = upper(p_code) and accepted_at is null and expires_at > now() for update;
    if not found then return jsonb_build_object('status', 'invalid'); end if;
    if v.wa_id <> p_wa_id then return jsonb_build_object('status', 'wrong_number'); end if;
    -- The invite is only as good as the inviter's rights today
    v_by := coalesce(private.role_of(v.created_by, v.farm_id), 'none');
    if not (v_by = 'owner' or (v_by = 'manager' and v.role = 'worker')) then
        return jsonb_build_object('status', 'invalid');
    end if;
    if private.role_of(p_user, v.farm_id) is not null then
        v_status := 'already';
    else
        insert into public.farm_members (farm_id, user_id, role, can_see_money, can_log_health)
        values (v.farm_id, p_user, v.role, v.can_see_money, v.can_log_health)
        on conflict (farm_id, user_id) do update set role = excluded.role,
            can_see_money = excluded.can_see_money, can_log_health = excluded.can_log_health;
    end if;
    update public.team_invites set accepted_at = now(), accepted_by = p_user where id = v.id;
    update public.wa_contacts set user_id = p_user, name = coalesce(name, v.name), farm_id = v.farm_id, batch_id = null,
        step = 'active', updated_at = now() where wa_id = p_wa_id;
    update public.consents set user_id = p_user where wa_id = p_wa_id and user_id is null;
    return jsonb_build_object('status', v_status, 'farm_id', v.farm_id);
end $$;

-- Correct an entry on behalf of a WhatsApp user, under the same rules as the app. False = not allowed (any more).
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

create or replace function public.complete_health_task_as(p_user uuid, p_schedule uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
    if not exists (select 1 from public.health_schedules s where s.id = p_schedule and s.is_universal = false
                     and private.user_can_log_health(p_user, private.batch_farm(s.batch_id))) then return false; end if;
    perform set_config('app.actor_id', p_user::text, true);
    update public.health_schedules set completed = true where id = p_schedule and not coalesce(completed, false);
    perform set_config('app.actor_id', '', true);
    return true;
end $$;

-- Leave every team (DELETE MY DATA). Farms the person owns are not touched.
create or replace function public.leave_teams_as(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare f uuid;
begin
    for f in select m.farm_id from public.farm_members m join public.farms x on x.id = m.farm_id
              where m.user_id = p_user and x.owner_id <> p_user loop
        perform private.drop_member(p_user, f);
    end loop;
end $$;

-- Connecting WhatsApp to an app account now also carries team memberships over (replaces 027's version).
create or replace function public.link_wa_account(p_wa_id text, p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
    v_code wa_link_codes;
    v_c wa_contacts;
    v_old uuid;
    v_old_email text;
    v_new uuid;
    v_farm_id uuid;
    v_farms jsonb;
    v_status text;
    v_step text;
begin
    select * into v_code from wa_link_codes
     where code = upper(p_code) and used_at is null and expires_at > now() for update;
    if not found then return jsonb_build_object('status', 'invalid'); end if;
    select * into v_c from wa_contacts where wa_id = p_wa_id for update;
    if not found or v_c.step = 'deletion_requested' then return jsonb_build_object('status', 'invalid'); end if;

    v_new := v_code.user_id;
    v_old := v_c.user_id;
    if v_old = v_new then
        update wa_link_codes set used_at = now(), used_by_wa_id = p_wa_id where code = v_code.code;
        return jsonb_build_object('status', 'already');
    end if;
    -- Only a WhatsApp-only account can be moved; switching between two real accounts is done by hand.
    if v_old is not null then
        select email into v_old_email from auth.users where id = v_old;
        if v_old_email is null or v_old_email not like '%@wa.bonchieagro.com' then
            return jsonb_build_object('status', 'other_account');
        end if;
        -- Move owned farms and team memberships; where both accounts are on a farm, the app account's row stays
        delete from farm_members m where m.user_id = v_old
           and exists (select 1 from farm_members m2 where m2.farm_id = m.farm_id and m2.user_id = v_new);
        update farm_members set user_id = v_new where user_id = v_old;
        update farms set owner_id = v_new where owner_id = v_old;
        update farm_members m set role = 'owner' from farms f where f.id = m.farm_id and m.user_id = v_new and f.owner_id = v_new;
    end if;

    v_step := v_c.step;
    v_farm_id := v_c.farm_id;
    if v_farm_id is not null then
        v_status := 'merged';
    else
        -- No farm on WhatsApp yet: use the app account's farm(s), owned or as team member
        v_farms := private.farms_of(v_new);
        if jsonb_array_length(v_farms) = 1 then
            v_farm_id := (v_farms -> 0 ->> 'id')::uuid;
            v_status := 'attached'; v_step := 'active';
        elsif jsonb_array_length(v_farms) = 0 then
            v_status := 'no_farm'; v_step := 'farm_name';
        else
            v_status := 'choose_farm'; v_step := 'choose_farm';
        end if;
    end if;

    update wa_contacts set
        user_id = v_new, farm_id = v_farm_id, step = v_step,
        name = coalesce(name, (select full_name from users where id = v_new)),
        draft = (draft - 'linkConfirm') || jsonb_build_object('linkedFrom',
                    jsonb_build_object('whatsappUserId', v_old, 'at', now(), 'code', v_code.code)),
        updated_at = now()
     where wa_id = p_wa_id;
    update consents set user_id = v_new where wa_id = p_wa_id and (user_id is null or user_id = v_old);
    update wa_link_codes set used_at = now(), used_by_wa_id = p_wa_id where code = v_code.code;

    return jsonb_build_object('status', v_status, 'farm_id', v_farm_id, 'farms', v_farms);
end $$;

-- ---------- Who may call what ----------
revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated, service_role;
revoke execute on function private.drop_member(uuid, uuid), private.farms_of(uuid) from authenticated;

do $$
declare f text;
begin
    foreach f in array array['create_team_invite(uuid,text,text,text,boolean,boolean)', 'cancel_team_invite(uuid)',
        'update_team_member(uuid,text,boolean,boolean)', 'remove_team_member(uuid)', 'set_worker_edit_window(uuid,integer)',
        'farm_team(uuid)', 'my_farms()'] loop
        execute format('revoke all on function public.%s from public, anon', f);
        execute format('grant execute on function public.%s to authenticated', f);
    end loop;
    foreach f in array array['wa_farms(uuid)', 'accept_team_invite(text,text,uuid)', 'edit_daily_log_as(uuid,uuid,jsonb)',
        'complete_health_task_as(uuid,uuid)', 'leave_teams_as(uuid)', 'link_wa_account(text,text)'] loop
        execute format('revoke all on function public.%s from public, anon, authenticated', f);
        execute format('grant execute on function public.%s to service_role', f);
    end loop;
end $$;
