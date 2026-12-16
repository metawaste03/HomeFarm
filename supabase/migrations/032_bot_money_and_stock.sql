-- 032: Money and stock from WhatsApp. Purchases, sales and daily logs made on WhatsApp move the same
-- stock and money records as the app does. The bot calls these with the acting person; each one checks
-- that person's rights and does all its changes in one go. Also trims the ready-made health schedule to
-- vaccines and deworming until a vet has checked the rest (founder, 2026-12-16). Needs 031.

create or replace function private.user_can_see_money(p_user uuid, p_farm uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select case private.role_of(p_user, p_farm)
        when 'owner' then true
        when 'manager' then coalesce((select m.can_see_money from public.farm_members m where m.farm_id = p_farm and m.user_id = p_user), false)
        else false end $$;

-- Stock is kept in kg for feed in bags, otherwise in the item's own unit; transactions are in the
-- item's own unit (same as the app, contexts/BusinessContext.tsx).
create or replace function private.stock_unit_size(p_item uuid) returns numeric
language sql stable security definer set search_path = '' as $$
    select case when i.category::text = 'Feed' and i.unit ilike '%bag%' and i.weight_per_unit > 0 then i.weight_per_unit else 1 end
    from public.inventory_items i where i.id = p_item $$;

-- Take stock out (never below zero). Returns what was really taken, in stock units, and the transaction.
create or replace function private.take_stock(p_item uuid, p_amount numeric, p_note text, p_date date, out taken numeric, out tx uuid)
language plpgsql security definer set search_path = '' as $$
begin
    select least(greatest(i.quantity, 0), p_amount) into taken from public.inventory_items i where i.id = p_item for update;
    taken := coalesce(taken, 0);
    if taken <= 0 then return; end if;
    update public.inventory_items set quantity = quantity - taken where id = p_item;
    insert into public.transactions (item_id, transaction_date, type, quantity, unit, notes)
    select i.id, p_date, 'usage', taken / private.stock_unit_size(i.id), i.unit, p_note from public.inventory_items i where i.id = p_item
    returning id into tx;
end $$;

create or replace function private.add_stock(p_item uuid, p_amount numeric, p_note text, p_date date) returns void
language plpgsql security definer set search_path = '' as $$
begin
    update public.inventory_items set quantity = coalesce(quantity, 0) + p_amount where id = p_item;
    insert into public.transactions (item_id, transaction_date, type, quantity, unit, notes)
    select i.id, p_date, 'purchase', p_amount / private.stock_unit_size(i.id), i.unit, p_note from public.inventory_items i where i.id = p_item;
end $$;

-- ---------- Purchases ----------
create or replace function public.record_purchase_as(p_user uuid, p_farm uuid, p_name text, p_category text, p_quantity numeric,
    p_unit text, p_weight numeric, p_cost numeric, p_supplier text, p_date date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_item uuid; v_tx uuid; v_name text := left(trim(p_name), 80);
begin
    if not private.user_can_see_money(p_user, p_farm) then raise exception 'You cannot record money on this farm'; end if;
    if coalesce(v_name, '') = '' or coalesce(p_quantity, 0) <= 0 or coalesce(p_cost, 0) <= 0 then raise exception 'The purchase is not complete'; end if;
    -- The same item bought again goes to the same stock line
    select i.id into v_item from public.inventory_items i
     where i.farm_id = p_farm and lower(trim(i.name)) = lower(v_name) and i.category::text = p_category
       and lower(trim(i.unit)) = lower(p_unit) and i.weight_per_unit = p_weight
     order by i.created_at desc limit 1;
    if v_item is null then
        insert into public.inventory_items (farm_id, name, category, quantity, unit, min_threshold, weight_per_unit, base_unit)
        values (p_farm, v_name, p_category::public.inventory_category, 0, p_unit, 0, p_weight, 'kg') returning id into v_item;
    end if;
    update public.inventory_items set quantity = coalesce(quantity, 0) + p_quantity * private.stock_unit_size(v_item) where id = v_item;
    insert into public.transactions (item_id, transaction_date, type, quantity, unit, cost, supplier, notes)
    values (v_item, p_date, 'purchase', p_quantity, p_unit, p_cost, p_supplier, 'Logged on WhatsApp') returning id into v_tx;
    return jsonb_build_object('id', v_tx, 'tx', '[]'::jsonb);
end $$;

-- ---------- Sales ----------
-- p_eggs: eggs to take out of stock (null when something else was sold). A named grade ("Large Eggs") is
-- taken from that grade; plain "Eggs" from the ungraded eggs first, then from the fullest grade.
-- The sale is saved even when the stock is short: 'short' says by how many eggs.
create or replace function public.record_sale_as(p_user uuid, p_farm uuid, p_item text, p_quantity integer, p_unit text,
    p_amount numeric, p_sector text, p_notes text, p_date date, p_eggs integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_sale uuid; v_left numeric := coalesce(p_eggs, 0); v_tx uuid[] := '{}'; v_taken numeric; v_one uuid; r record;
begin
    if not private.user_can_see_money(p_user, p_farm) then raise exception 'You cannot record money on this farm'; end if;
    if coalesce(p_quantity, 0) <= 0 or coalesce(p_amount, 0) <= 0 then raise exception 'The sale is not complete'; end if;
    insert into public.sales (farm_id, sale_date, item, quantity, unit, amount, sector, notes, created_by)
    values (p_farm, p_date, left(trim(p_item), 80), p_quantity, p_unit, p_amount, p_sector::public.sector, p_notes, p_user) returning id into v_sale;
    for r in select i.id from public.inventory_items i
              where p_eggs > 0 and i.farm_id = p_farm and i.category::text = 'Product' and i.quantity > 0 and i.name ilike '%egg%'
                and (lower(trim(p_item)) = 'eggs' or lower(trim(i.name)) = lower(trim(p_item)))
              order by (lower(trim(i.name)) = 'eggs') desc, i.quantity desc loop
        exit when v_left <= 0;
        select s.taken, s.tx into v_taken, v_one from private.take_stock(r.id, v_left, 'Sale - ' || p_date, p_date) s;
        v_left := v_left - v_taken;
        if v_one is not null then v_tx := v_tx || v_one; end if;
    end loop;
    return jsonb_build_object('id', v_sale, 'tx', to_jsonb(v_tx), 'short', v_left);
end $$;

-- Undo a purchase or sale just made on WhatsApp, stock included. False = nothing to undo (any more).
create or replace function public.undo_money_as(p_user uuid, p_kind text, p_id uuid, p_tx uuid[]) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_farm uuid; v_item uuid; r record;
begin
    if p_kind = 'sell' then
        select s.farm_id into v_farm from public.sales s
         where s.id = p_id and s.created_by = p_user and s.created_at > now() - interval '1 day' for update;
        if v_farm is null or not private.user_can_see_money(p_user, v_farm) then return false; end if;
        for r in select t.* from public.transactions t join public.inventory_items i on i.id = t.item_id
                  where t.id = any(p_tx) and i.farm_id = v_farm and t.type = 'usage' loop
            update public.inventory_items set quantity = quantity + r.quantity * private.stock_unit_size(r.item_id) where id = r.item_id;
            delete from public.transactions where id = r.id;
        end loop;
        delete from public.sales where id = p_id;
        return true;
    end if;
    select i.farm_id, i.id into v_farm, v_item from public.transactions t join public.inventory_items i on i.id = t.item_id
     where t.id = p_id and t.type = 'purchase' and t.notes = 'Logged on WhatsApp' and t.created_at > now() - interval '1 day' for update;
    if v_farm is null or not private.user_can_see_money(p_user, v_farm) then return false; end if;
    update public.inventory_items i set quantity = greatest(i.quantity - t.quantity * private.stock_unit_size(i.id), 0)
      from public.transactions t where t.id = p_id and i.id = t.item_id;
    delete from public.transactions where id = p_id;
    delete from public.inventory_items i where i.id = v_item and not exists (select 1 from public.transactions t where t.item_id = i.id);
    return true;
end $$;

-- This month's money, as the app's profit figures count it: sales, and purchases with a cost.
create or replace function public.money_summary_as(p_user uuid, p_farm uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_from date := date_trunc('month', private.lagos_today())::date;
begin
    if not private.user_can_see_money(p_user, p_farm) then raise exception 'You cannot see money on this farm'; end if;
    return jsonb_build_object(
        'sales', (select coalesce(sum(s.amount), 0) from public.sales s where s.farm_id = p_farm and s.sale_date >= v_from),
        'bought', (select coalesce(jsonb_object_agg(x.category, x.total), '{}'::jsonb) from (
            select i.category::text as category, sum(t.cost) as total from public.transactions t join public.inventory_items i on i.id = t.item_id
             where i.farm_id = p_farm and t.type = 'purchase' and t.cost > 0 and t.transaction_date >= v_from group by 1) x));
end $$;

-- ---------- Daily logs made on WhatsApp ----------
-- Adds the eggs to stock ("Eggs", ungraded) and takes the feed out. With one feed in stock that one is used;
-- with several, returns them (last used first) so the person can say which. activities.feed.itemId and
-- activities.eggCollection.itemId mark what has been done, so nothing is counted twice.
create or replace function public.stock_from_log_as(p_user uuid, p_log uuid, p_item uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.daily_logs; a jsonb; v_role text; v_kg numeric; v_eggs numeric; v_item uuid; v_feeds jsonb; v_choose jsonb := '[]';
begin
    select * into v from public.daily_logs where id = p_log for update;
    v_role := private.role_of(p_user, v.farm_id);
    if v_role is null or (v_role = 'worker' and v.created_by <> p_user) then return v_choose; end if;
    a := v.activities;
    v_eggs := coalesce((a #>> '{eggCollection,total}')::numeric, 0);
    if v_eggs > 0 and a #>> '{eggCollection,itemId}' is null and coalesce(a #> '{eggCollection,breakdown}', '{}') = '{}' then
        select i.id into v_item from public.inventory_items i
         where i.farm_id = v.farm_id and i.category::text = 'Product' and lower(trim(i.name)) = 'eggs' order by i.created_at limit 1;
        if v_item is null then
            insert into public.inventory_items (farm_id, name, category, quantity, unit, min_threshold)
            values (v.farm_id, 'Eggs', 'Product', 0, 'eggs', 0) returning id into v_item;
        end if;
        perform private.add_stock(v_item, v_eggs, 'Daily production - ' || v.log_date, v.log_date);
        a := jsonb_set(a, '{eggCollection,itemId}', to_jsonb(v_item));
    end if;

    v_kg := coalesce((a #>> '{feed,kg}')::numeric, 0);
    if v_kg > 0 and coalesce(a #>> '{feed,itemId}', '') = '' then
        select jsonb_agg(jsonb_build_object('id', i.id, 'name', trim(i.name), 'kg', i.quantity) order by i.used desc nulls last, i.created_at desc)
          into v_feeds from (
            select x.id, x.name, x.quantity, x.created_at,
                   (select max(t.created_at) from public.transactions t where t.item_id = x.id and t.type = 'usage') as used
              from public.inventory_items x where x.farm_id = v.farm_id and x.category::text = 'Feed' and x.quantity > 0) i;
        v_item := null;
        if p_item is not null then
            select i.id into v_item from public.inventory_items i where i.id = p_item and i.farm_id = v.farm_id and i.category::text = 'Feed';
        elsif jsonb_array_length(v_feeds) = 1 then
            v_item := (v_feeds #>> '{0,id}')::uuid;
        else
            v_choose := coalesce(v_feeds, '[]');
        end if;
        if v_item is not null then
            perform private.take_stock(v_item, v_kg, 'Daily log - ' || v.log_date, v.log_date);
            a := jsonb_set(jsonb_set(a, '{feed,itemId}', to_jsonb(v_item)), '{feed,brand}',
                (select to_jsonb(i.name) from public.inventory_items i where i.id = v_item));
        end if;
    end if;
    if a is distinct from v.activities then
        perform set_config('app.stock_mark', '1', true); -- not a correction by a person
        update public.daily_logs set activities = a where id = p_log;
        perform set_config('app.stock_mark', '', true);
    end if;
    return v_choose;
end $$;

-- As in 029, but marking an entry's stock is not a correction
create or replace function private.record_edit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    v_skip constant text[] := array['id', 'farm_id', 'created_by', 'created_at', 'medication_item_id'];
    v_before jsonb := to_jsonb(old) - v_skip;
    v_after jsonb;
begin
    if current_setting('app.stock_mark', true) = '1' and auth.uid() is null then return null; end if;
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

-- As in 029, but a corrected number also corrects the stock it went to or came from
create or replace function public.edit_daily_log_as(p_user uuid, p_log uuid, p_activities jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v public.daily_logs; v_role text; v_item uuid; v_diff numeric; v_note text;
begin
    select * into v from public.daily_logs where id = p_log for update;
    v_role := private.role_of(p_user, v.farm_id);
    if v_role is null or (v_role = 'worker' and not (v.created_by = p_user and private.in_edit_window(v.farm_id, v.log_date, v.created_at))) then
        return false;
    end if;
    v_note := 'Correction - ' || v.log_date;
    select i.id into v_item from public.inventory_items i where i.farm_id = v.farm_id and i.id::text = v.activities #>> '{feed,itemId}';
    v_diff := coalesce((p_activities #>> '{feed,kg}')::numeric, 0) - coalesce((v.activities #>> '{feed,kg}')::numeric, 0);
    if v_item is not null and v_diff > 0 then perform private.take_stock(v_item, v_diff, v_note, v.log_date);
    elsif v_item is not null and v_diff < 0 then perform private.add_stock(v_item, -v_diff, v_note, v.log_date); end if;

    select i.id into v_item from public.inventory_items i where i.farm_id = v.farm_id and i.id::text = v.activities #>> '{eggCollection,itemId}';
    v_diff := coalesce((p_activities #>> '{eggCollection,total}')::numeric, 0) - coalesce((v.activities #>> '{eggCollection,total}')::numeric, 0);
    if v_item is not null and v_diff > 0 then perform private.add_stock(v_item, v_diff, v_note, v.log_date);
    elsif v_item is not null and v_diff < 0 then perform private.take_stock(v_item, -v_diff, v_note, v.log_date); end if;

    perform set_config('app.actor_id', p_user::text, true);
    update public.daily_logs set activities = p_activities where id = p_log;
    perform set_config('app.actor_id', '', true);
    return true;
end $$;

-- ---------- Ready-made health schedule: vaccines and deworming only ----------
-- Schedules already copied to a batch are not touched.
delete from public.health_schedules where is_universal and vaccine_name !~* '(vaccination|lasota|deworm)';
-- Its own note says it is for cockerels, turkeys and pullets
delete from public.health_schedules where is_universal and sector::text = 'Broiler' and vaccine_name ilike 'pox%';

-- ---------- Who may call what ----------
revoke all on function private.user_can_see_money(uuid, uuid), private.stock_unit_size(uuid), private.take_stock(uuid, numeric, text, date),
    private.add_stock(uuid, numeric, text, date) from public, anon, authenticated;
revoke all on function public.record_purchase_as(uuid, uuid, text, text, numeric, text, numeric, numeric, text, date),
    public.record_sale_as(uuid, uuid, text, integer, text, numeric, text, text, date, integer), public.undo_money_as(uuid, text, uuid, uuid[]),
    public.money_summary_as(uuid, uuid), public.stock_from_log_as(uuid, uuid, uuid), public.edit_daily_log_as(uuid, uuid, jsonb)
    from public, anon, authenticated;
grant execute on function public.record_purchase_as(uuid, uuid, text, text, numeric, text, numeric, numeric, text, date),
    public.record_sale_as(uuid, uuid, text, integer, text, numeric, text, text, date, integer), public.undo_money_as(uuid, text, uuid, uuid[]),
    public.money_summary_as(uuid, uuid), public.stock_from_log_as(uuid, uuid, uuid), public.edit_daily_log_as(uuid, uuid, jsonb)
    to service_role;
