-- 030: Tasks belong to a person (not a typed name), that person can see and finish them, and repeating
-- tasks really repeat. Also lets the bot create team invites for the WhatsApp user it acts for.
-- Needs 029.

-- ---------- Tasks ----------
alter table public.tasks
    add column if not exists assignee_id uuid references public.users(id) on delete set null,
    add column if not exists completed_by uuid references public.users(id) on delete set null,
    add column if not exists completed_at timestamptz,
    -- the next round of a repeating task, made when this one was finished
    add column if not exists next_id uuid references public.tasks(id) on delete set null;
create index if not exists tasks_farm_idx on public.tasks (farm_id, status);
create index if not exists tasks_assignee_idx on public.tasks (assignee_id);

create or replace function private.guard_task() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    v_step interval;
    v_due date;
    v_n integer := 0;
begin
    if pg_trigger_depth() > 1 then return new; end if; -- our own follow-up changes, not a person's
    if tg_op = 'INSERT' then
        if auth.uid() is not null then
            new.created_by := auth.uid();
            new.created_at := now();
        end if;
        new.status := 'pending';
        new.completed_by := null;
        new.completed_at := null;
        new.next_id := null;
    else
        new.farm_id := old.farm_id;
        new.created_by := old.created_by;
        new.created_at := old.created_at;
        new.completed_by := old.completed_by;
        new.completed_at := old.completed_at;
        new.next_id := old.next_id;
    end if;
    if new.assignee_id is not null and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id)
       and private.role_of(new.assignee_id, new.farm_id) is null then
        raise exception 'This person is not on this farm';
    end if;
    if tg_op = 'INSERT' or new.status is not distinct from old.status then return new; end if;

    if new.status = 'completed' then
        new.completed_by := private.actor();
        new.completed_at := now();
        v_step := case new.recurring when 'Daily' then interval '1 day' when 'Weekly' then interval '7 days' when 'Monthly' then interval '1 month' end;
        if v_step is not null and new.next_id is null then
            -- The first round after today, so a late tick does not leave a pile of old ones
            loop
                v_n := v_n + 1;
                v_due := (coalesce(new.due_date, private.lagos_today()) + v_step * v_n)::date;
                exit when v_due > private.lagos_today();
            end loop;
            insert into public.tasks (farm_id, title, assignee_id, due_date, recurring, notes, status, created_by)
            values (new.farm_id, new.title, new.assignee_id, v_due, new.recurring, new.notes, 'pending', new.created_by)
            returning id into new.next_id;
        end if;
    else
        -- Undone: take back the next round, unless that one is finished already
        new.completed_by := null;
        new.completed_at := null;
        if old.next_id is not null then
            new.next_id := (select id from public.tasks where id = old.next_id and status = 'completed');
        end if;
    end if;
    return new;
end $$;
drop trigger if exists guard_task on public.tasks;
create trigger guard_task before insert or update on public.tasks
    for each row execute function private.guard_task();

create or replace function private.drop_next_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    delete from public.tasks where id = old.next_id and status = 'pending';
    return null;
end $$;
drop trigger if exists drop_next_task on public.tasks;
create trigger drop_next_task after update on public.tasks
    for each row when (old.status = 'completed' and new.status = 'pending' and old.next_id is not null and new.next_id is null)
    execute function private.drop_next_task();

-- Someone leaves: open tasks become unassigned. An account is connected to another: tasks move along.
create or replace function private.follow_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'UPDATE' then
        update public.tasks set assignee_id = new.user_id where farm_id = old.farm_id and assignee_id = old.user_id;
    else
        update public.tasks set assignee_id = null where farm_id = old.farm_id and assignee_id = old.user_id and status = 'pending';
    end if;
    return null;
end $$;
drop trigger if exists follow_member_moved on public.farm_members;
create trigger follow_member_moved after update of user_id on public.farm_members
    for each row when (old.user_id is distinct from new.user_id) execute function private.follow_member();
drop trigger if exists follow_member_left on public.farm_members;
create trigger follow_member_left after delete on public.farm_members
    for each row execute function private.follow_member();

-- Managers and owners already have tasks_manage (029). Workers read their own; they finish them through the function.
drop policy if exists tasks_select_own on public.tasks;
create policy tasks_select_own on public.tasks for select to authenticated
    using (assignee_id = (select auth.uid()) and private.is_member(farm_id));

-- False = not allowed. A worker finishes own tasks, and undoes only an own tick.
create or replace function private.set_task_done(p_user uuid, p_task uuid, p_done boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_role text;
begin
    select * into v from public.tasks where id = p_task for update;
    v_role := private.role_of(p_user, v.farm_id);
    if v_role is null or p_done is null then return false; end if;
    if v_role = 'worker' and (v.assignee_id is distinct from p_user
        or (not p_done and v.status = 'completed' and v.completed_by is distinct from p_user)) then return false; end if;
    perform set_config('app.actor_id', p_user::text, true);
    update public.tasks set status = case when p_done then 'completed' else 'pending' end::public.task_status where id = p_task;
    perform set_config('app.actor_id', '', true);
    return true;
end $$;

create or replace function public.finish_task(p_task uuid, p_done boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
    if not private.set_task_done(auth.uid(), p_task, p_done) then raise exception 'You cannot change this task'; end if;
end $$;

create or replace function public.finish_task_as(p_user uuid, p_task uuid, p_done boolean) returns boolean
language sql security definer set search_path = '' as $$ select private.set_task_done(p_user, p_task, p_done) $$;

-- ---------- Invites: same rules for the app and the bot ----------
create or replace function private.make_team_invite(p_user uuid, p_farm uuid, p_name text, p_phone text, p_role text,
    p_money boolean, p_health boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    v_role text := private.role_of(p_user, p_farm);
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
            p_role = 'manager' and coalesce(p_money, false), p_role = 'worker' and coalesce(p_health, false), v_code, p_user);
    return jsonb_build_object('code', v_code, 'wa_id', v_wa);
end $$;

create or replace function public.create_team_invite(p_farm uuid, p_name text, p_phone text, p_role text,
    p_money boolean default false, p_health boolean default false)
returns jsonb language sql security definer set search_path = '' as $$
    select private.make_team_invite(auth.uid(), p_farm, p_name, p_phone, p_role, p_money, p_health) $$;

create or replace function public.create_team_invite_as(p_user uuid, p_farm uuid, p_name text, p_phone text, p_role text,
    p_money boolean, p_health boolean)
returns jsonb language sql security definer set search_path = '' as $$
    select private.make_team_invite(p_user, p_farm, p_name, p_phone, p_role, p_money, p_health) $$;

-- ---------- Who may call what ----------
-- These take the acting person as an argument, so app users must never reach them
revoke all on function private.make_team_invite(uuid, uuid, text, text, text, boolean, boolean),
    private.set_task_done(uuid, uuid, boolean), private.guard_task(), private.drop_next_task(), private.follow_member()
    from public, anon, authenticated;
revoke all on function public.finish_task(uuid, boolean), public.create_team_invite(uuid, text, text, text, boolean, boolean) from public, anon;
grant execute on function public.finish_task(uuid, boolean), public.create_team_invite(uuid, text, text, text, boolean, boolean) to authenticated;
revoke all on function public.finish_task_as(uuid, uuid, boolean),
    public.create_team_invite_as(uuid, uuid, text, text, text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.finish_task_as(uuid, uuid, boolean),
    public.create_team_invite_as(uuid, uuid, text, text, text, boolean, boolean) to service_role;
