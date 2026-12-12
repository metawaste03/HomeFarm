-- 031: Co-owner. A farm can have more than one owner: the main owner (farms.owner_id) and co-owners
-- (farm_members.role = 'owner'). Both count as 'owner' everywhere, so a co-owner can do everything,
-- money included, except three things kept for the main owner: delete the farm, add a co-owner,
-- and change or remove a co-owner. Needs 030.

create or replace function private.is_main_owner(p_user uuid, p_farm uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.farms f where f.id = p_farm and f.owner_id = p_user) $$;

create or replace function private.role_of(p_user uuid, p_farm uuid) returns text
language sql stable security definer set search_path = '' as $$
    select case
        when p_user is null then null
        when private.is_main_owner(p_user, p_farm) then 'owner'
        else (select m.role::text from public.farm_members m where m.farm_id = p_farm and m.user_id = p_user)
    end $$;

-- Co-owners may edit the farm's details. Nobody can hand over the farm by editing it.
create or replace function private.keep_farm_owner() returns trigger language plpgsql set search_path = '' as $$
begin
    if auth.uid() is not null then new.owner_id := old.owner_id; end if;
    return new;
end $$;
drop trigger if exists keep_farm_owner on public.farms;
create trigger keep_farm_owner before update on public.farms
    for each row execute function private.keep_farm_owner();
drop policy if exists farms_update_own on public.farms;
create policy farms_update_own on public.farms for update to authenticated
    using (private.role_of((select auth.uid()), id) = 'owner') with check (private.role_of((select auth.uid()), id) = 'owner');

-- ---------- Invites ----------
alter table public.team_invites drop constraint if exists team_invites_role_check;

create or replace function private.make_team_invite(p_user uuid, p_farm uuid, p_name text, p_phone text, p_role text,
    p_money boolean, p_health boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    v_role text := private.role_of(p_user, p_farm);
    v_main boolean := private.is_main_owner(p_user, p_farm);
    v_wa text;
    v_code text;
    v_bytes bytea;
    v_chars constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
begin
    if p_role is null or p_role not in ('owner', 'manager', 'worker') then raise exception 'Choose worker, manager or co-owner'; end if;
    if v_role is null or v_role = 'worker' then raise exception 'You cannot add people to this farm'; end if;
    if v_role = 'manager' and p_role <> 'worker' then raise exception 'Managers can only add workers'; end if;
    if p_role = 'owner' and not v_main then raise exception 'Only the main owner can add a co-owner'; end if;
    if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Please enter the person''s name'; end if;
    v_wa := private.normal_phone(p_phone);
    if exists (select 1 from public.wa_contacts c where c.wa_id = v_wa and private.role_of(c.user_id, p_farm) is not null) then
        raise exception 'This number is already on the team';
    end if;
    if exists (select 1 from public.team_invites
        where farm_id = p_farm and wa_id = v_wa and accepted_at is null and expires_at > now()
          and ((role = 'manager' and v_role = 'manager') or (role = 'owner' and not v_main))) then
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

create or replace function public.cancel_team_invite(p_invite uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.team_invites;
begin
    select * into v from public.team_invites where id = p_invite and accepted_at is null;
    if not found or not private.can_manage(v.farm_id) then raise exception 'Invite not found'; end if;
    if v.role = 'manager' and private.role_of(auth.uid(), v.farm_id) <> 'owner' then
        raise exception 'Only the owner can cancel a manager''s invite';
    end if;
    if v.role = 'owner' and not private.is_main_owner(auth.uid(), v.farm_id) then
        raise exception 'Only the main owner can cancel a co-owner''s invite';
    end if;
    delete from public.team_invites where id = p_invite;
end $$;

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
    if not ((v_by = 'owner' and v.role <> 'owner') or (v_by = 'manager' and v.role = 'worker')
            or private.is_main_owner(v.created_by, v.farm_id)) then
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

-- ---------- Changing and removing people ----------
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
    if private.is_main_owner(v.user_id, v.farm_id) then raise exception 'The owner''s role cannot be changed'; end if;
    if p_role is null or p_role not in ('owner', 'manager', 'worker') then raise exception 'Choose worker, manager or co-owner'; end if;
    if v_role = 'manager' and (v_target is distinct from 'worker' or p_role <> 'worker') then
        raise exception 'Managers can only change workers';
    end if;
    if (v_target = 'owner' or p_role = 'owner') and not private.is_main_owner(auth.uid(), v.farm_id) then
        raise exception 'Only the main owner can add or change a co-owner';
    end if;
    update public.farm_members set role = p_role::public.farm_role,
        can_see_money = p_role = 'manager' and coalesce(p_money, false),
        can_log_health = p_role = 'worker' and coalesce(p_health, false)
     where id = p_member;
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
    if private.is_main_owner(v.user_id, v.farm_id) then raise exception 'The owner cannot be removed'; end if;
    if v.user_id <> auth.uid() and not (private.is_main_owner(auth.uid(), v.farm_id)
        or (v_role = 'owner' and v_target <> 'owner') or (v_role = 'manager' and v_target = 'worker')) then
        raise exception 'You cannot remove this person';
    end if;
    perform private.drop_member(v.user_id, v.farm_id);
end $$;

-- ---------- Lists: is_main tells the main owner from a co-owner ----------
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
            'role', private.role_of(p.user_id, p_farm), 'is_main', private.is_main_owner(p.user_id, p_farm),
            'can_see_money', coalesce(m.can_see_money, false), 'can_log_health', coalesce(m.can_log_health, false),
            'phone', case when w.wa_id is not null then '+' || left(w.wa_id, 3) || ' ••• ' || right(w.wa_id, 4) end,
            'joined_at', m.joined_at) order by m.joined_at), '[]'::jsonb)
        from people p
        left join public.farm_members m on m.farm_id = p_farm and m.user_id = p.user_id
        left join public.users u on u.id = p.user_id
        left join lateral (select c.wa_id, c.name from public.wa_contacts c where c.user_id = p.user_id order by c.updated_at desc limit 1) w on true
    );
end $$;

create or replace function private.farms_of(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'location', f.location, 'role', r.role,
        'is_main', f.owner_id = p_user,
        'can_see_money', r.role = 'owner' or (r.role = 'manager' and m.can_see_money),
        'can_log_health', r.role in ('owner', 'manager') or m.can_log_health,
        'worker_edit_minutes', f.worker_edit_minutes) order by (f.owner_id = p_user) desc, (r.role = 'owner') desc, f.created_at), '[]'::jsonb)
    from public.farms f
    left join public.farm_members m on m.farm_id = f.id and m.user_id = p_user
    cross join lateral (select private.role_of(p_user, f.id) as role) r
    where (f.owner_id = p_user or m.user_id is not null) and r.role is not null $$;

-- Replaced functions keep their rights; the new ones get the same as 029 gives.
revoke all on function private.is_main_owner(uuid, uuid), private.keep_farm_owner() from public, anon;
grant execute on function private.is_main_owner(uuid, uuid), private.keep_farm_owner() to authenticated, service_role;
