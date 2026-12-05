-- 027: Farmers connect their WhatsApp to their app (email/Google) account themselves.
--
-- Flow: in the app (Settings → Connect WhatsApp) a signed-in farmer gets a one-time code and is sent
-- to WhatsApp with "LINK <code>" typed. The bot shows which account it will connect to, the farmer
-- confirms, and link_wa_account() moves their WhatsApp farm into the app account (or, if they had no
-- WhatsApp farm yet, points WhatsApp at their app farm). Sending the code proves the WhatsApp number;
-- getting the code proves the app account. The old WhatsApp-only account is left in place (empty)
-- and recorded in wa_contacts.draft.linkedFrom, so it can be undone by hand (bot/docs/account-links.md).

create table if not exists public.wa_link_codes (
    code text primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    expires_at timestamptz not null default now() + interval '15 minutes',
    used_at timestamptz,
    used_by_wa_id text,
    created_at timestamptz not null default now()
);
create index if not exists wa_link_codes_user_idx on public.wa_link_codes (user_id);
alter table public.wa_link_codes enable row level security; -- no policies: only the functions below and the bot use it

-- App: make a fresh code for the signed-in user (replaces any unused one).
create or replace function public.create_wa_link_code()
returns text language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_email text;
    v_code text;
    v_chars constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I/L
begin
    if v_uid is null then raise exception 'not signed in'; end if;
    select email into v_email from auth.users where id = v_uid;
    if v_email like '%@wa.bonchieagro.com' then raise exception 'this account already belongs to WhatsApp'; end if;
    delete from wa_link_codes where user_id = v_uid and used_at is null;
    loop
        select string_agg(substr(v_chars, 1 + floor(random() * length(v_chars))::int, 1), '') into v_code
          from generate_series(1, 8);
        begin
            insert into wa_link_codes (code, user_id) values (v_code, v_uid);
            exit;
        exception when unique_violation then -- try another
        end;
    end loop;
    return v_code;
end $$;

-- App: is a WhatsApp number connected to the signed-in user? (number partly hidden)
create or replace function public.my_whatsapp_link()
returns jsonb language sql stable security definer set search_path = public as $$
    select coalesce(
        (select jsonb_build_object('connected', true, 'phone', '+' || left(wa_id, 3) || ' ••• ' || right(wa_id, 4))
           from wa_contacts where user_id = auth.uid() and step <> 'deletion_requested'
          order by updated_at desc limit 1),
        jsonb_build_object('connected', false));
$$;

-- Bot only (service role): connect the WhatsApp contact to the code's account, in one transaction.
-- Returns status: invalid | already | other_account | merged | attached | no_farm | choose_farm
create or replace function public.link_wa_account(p_wa_id text, p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
    v_code wa_link_codes;
    v_c wa_contacts;
    v_old uuid;
    v_old_email text;
    v_new uuid;
    v_farm_id uuid;
    v_farm_count int;
    v_status text;
    v_step text;
    v_farms jsonb;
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
    end if;

    v_step := v_c.step;
    v_farm_id := v_c.farm_id;
    if v_c.farm_id is not null then
        -- Move everything the WhatsApp-only account owns (normally just this one farm)
        if v_old is not null then
            delete from farm_members m where m.user_id = v_old
               and exists (select 1 from farm_members m2 where m2.farm_id = m.farm_id and m2.user_id = v_new);
            update farm_members set user_id = v_new
             where user_id = v_old and farm_id in (select id from farms where owner_id = v_old);
            update farms set owner_id = v_new where owner_id = v_old;
        end if;
        v_status := 'merged';
    else
        -- No farm on WhatsApp yet: use the app account's farm
        select count(*) into v_farm_count from farms where owner_id = v_new;
        if v_farm_count = 1 then
            select id into v_farm_id from farms where owner_id = v_new;
            v_status := 'attached'; v_step := 'active';
        elsif v_farm_count = 0 then
            v_status := 'no_farm'; v_step := 'farm_name';
        else
            select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by created_at desc) into v_farms
              from (select id, name, created_at from farms where owner_id = v_new order by created_at desc limit 9) f;
            v_status := 'choose_farm'; v_step := 'choose_farm';
        end if;
    end if;

    update wa_contacts set
        user_id = v_new,
        farm_id = v_farm_id,
        step = v_step,
        name = coalesce(name, (select full_name from users where id = v_new)),
        draft = (draft - 'linkConfirm') || jsonb_build_object('linkedFrom',
                    jsonb_build_object('whatsappUserId', v_old, 'at', now(), 'code', v_code.code)),
        updated_at = now()
     where wa_id = p_wa_id;
    update consents set user_id = v_new where wa_id = p_wa_id and (user_id is null or user_id = v_old);
    update wa_link_codes set used_at = now(), used_by_wa_id = p_wa_id where code = v_code.code;

    return jsonb_build_object('status', v_status, 'farm_id', v_farm_id, 'farms', v_farms);
end $$;

revoke all on function public.create_wa_link_code() from public, anon;
grant execute on function public.create_wa_link_code() to authenticated;
revoke all on function public.my_whatsapp_link() from public, anon;
grant execute on function public.my_whatsapp_link() to authenticated;
revoke all on function public.link_wa_account(text, text) from public, anon, authenticated;
grant execute on function public.link_wa_account(text, text) to service_role;
