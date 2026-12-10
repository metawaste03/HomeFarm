-- 028: connect codes open an account, so use a cryptographic random source instead of random().
create or replace function public.create_wa_link_code()
returns text language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_email text;
    v_code text;
    v_bytes bytea;
    v_chars constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I/L
begin
    if v_uid is null then raise exception 'not signed in'; end if;
    select email into v_email from auth.users where id = v_uid;
    if v_email like '%@wa.bonchieagro.com' then raise exception 'this account already belongs to WhatsApp'; end if;
    delete from wa_link_codes where user_id = v_uid and used_at is null;
    loop
        v_bytes := extensions.gen_random_bytes(8);
        select string_agg(substr(v_chars, 1 + get_byte(v_bytes, i) % length(v_chars), 1), '') into v_code
          from generate_series(0, 7) i;
        begin
            insert into wa_link_codes (code, user_id) values (v_code, v_uid);
            exit;
        exception when unique_violation then -- try another
        end;
    end loop;
    return v_code;
end $$;
