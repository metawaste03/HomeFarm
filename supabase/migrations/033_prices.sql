-- 033: Remembered prices. The bot offers the last price ("same price?") when buying or selling, and people who
-- may see money can set a price per egg size. The newest wins: a price set by hand, or the last sale. Needs 032.

create table if not exists public.farm_prices (
    farm_id uuid not null references public.farms(id) on delete cascade,
    item text not null,               -- 'Large Eggs', 'Eggs' (mixed sizes)
    price numeric not null check (price > 0), -- for one crate of 30
    updated_by uuid references public.users(id) on delete set null,
    updated_at timestamptz not null default now(),
    primary key (farm_id, item)
);
alter table public.farm_prices enable row level security; -- no rules: only the bot's functions below reach it
revoke all on public.farm_prices from anon, authenticated;

-- buy: newest price for one unit of each item bought. sell: newest price of each item sold (eggs: for one crate).
create or replace function public.price_list_as(p_user uuid, p_farm uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not private.user_can_see_money(p_user, p_farm) then raise exception 'You cannot see money on this farm'; end if;
    return jsonb_build_object(
        'buy', (select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'price', x.price, 'weight', x.weight, 'date', x.day) order by x.day desc, x.at desc), '[]'::jsonb) from (
            select distinct on (lower(trim(i.name))) trim(i.name) as name, t.cost / t.quantity as price, i.weight_per_unit as weight, t.transaction_date as day, t.created_at as at
              from public.transactions t join public.inventory_items i on i.id = t.item_id
             where i.farm_id = p_farm and t.type = 'purchase' and t.cost > 0 and t.quantity > 0
             order by lower(trim(i.name)), t.transaction_date desc, t.created_at desc) x),
        'sell', (select coalesce(jsonb_agg(jsonb_build_object('name', y.name, 'price', y.price, 'unit', y.unit, 'date', y.day) order by y.at desc), '[]'::jsonb) from (
            select distinct on (lower(z.name)) z.* from (
                select trim(s.item) as name, s.sale_date as day, s.created_at as at,
                       case when s.item ~* '\yeggs?\y' then 'crates' else lower(s.unit) end as unit,
                       s.amount / s.quantity * case when s.item ~* '\yeggs?\y' and s.unit !~* 'crate|tray' then 30 else 1 end as price
                  from public.sales s where s.farm_id = p_farm and s.amount > 0 and s.quantity > 0
                union all
                select p.item, (p.updated_at at time zone 'Africa/Lagos')::date, p.updated_at, 'crates', p.price
                  from public.farm_prices p where p.farm_id = p_farm) z
             order by lower(z.name), z.at desc) y));
end $$;

create or replace function public.set_price_as(p_user uuid, p_farm uuid, p_item text, p_price numeric) returns void
language plpgsql security definer set search_path = '' as $$
begin
    if not private.user_can_see_money(p_user, p_farm) then raise exception 'You cannot set prices on this farm'; end if;
    insert into public.farm_prices (farm_id, item, price, updated_by) values (p_farm, p_item, p_price, p_user)
    on conflict (farm_id, item) do update set price = excluded.price, updated_by = excluded.updated_by, updated_at = now();
end $$;

revoke all on function public.price_list_as(uuid, uuid), public.set_price_as(uuid, uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.price_list_as(uuid, uuid), public.set_price_as(uuid, uuid, text, numeric) to service_role;
