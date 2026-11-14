-- 024: health notes, batch close-out, pilot warning thresholds (docs/12)

-- ---------------------------------------------------------------
-- 1. Health logs (previously only logged to the browser console)
-- ---------------------------------------------------------------
create table if not exists public.health_logs (
    id uuid primary key default gen_random_uuid(),
    farm_id uuid not null references public.farms(id) on delete cascade,
    batch_id uuid references public.batches(id) on delete set null,
    log_date date not null,
    log_time time,
    symptoms text[] not null default '{}',
    medication text,
    medication_item_id uuid references public.inventory_items(id) on delete set null,
    medication_quantity numeric(12, 3),
    dosage text,
    notes text,
    photo_path text,
    created_by uuid not null default auth.uid() references auth.users(id),
    created_at timestamptz not null default now()
);

create index if not exists idx_health_logs_farm on public.health_logs(farm_id);
create index if not exists idx_health_logs_batch on public.health_logs(batch_id);

alter table public.health_logs enable row level security;

drop policy if exists health_logs_member_all on public.health_logs;
create policy health_logs_member_all on public.health_logs
    for all to authenticated
    using (public.is_farm_member(farm_id))
    with check (public.is_farm_member(farm_id));

-- Private photo store: objects live under "<farm_id>/<file>"
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('health-photos', 'health-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists health_photos_member_read on storage.objects;
create policy health_photos_member_read on storage.objects
    for select to authenticated
    using (bucket_id = 'health-photos' and public.is_farm_member(((storage.foldername(name))[1])::uuid));

drop policy if exists health_photos_member_insert on storage.objects;
create policy health_photos_member_insert on storage.objects
    for insert to authenticated
    with check (bucket_id = 'health-photos' and public.is_farm_member(((storage.foldername(name))[1])::uuid));

drop policy if exists health_photos_member_delete on storage.objects;
create policy health_photos_member_delete on storage.objects
    for delete to authenticated
    using (bucket_id = 'health-photos' and public.is_farm_member(((storage.foldername(name))[1])::uuid));

-- ---------------------------------------------------------------
-- 2. Batch close-out
-- ---------------------------------------------------------------
alter table public.batches
    add column if not exists end_date date,
    add column if not exists end_reason text,
    add column if not exists birds_sold integer,
    add column if not exists sale_revenue numeric(14, 2),
    add column if not exists total_costs numeric(14, 2),
    add column if not exists live_weight_kg numeric(12, 2),
    add column if not exists closed_at timestamptz;

do $$ begin
    alter table public.batches add constraint batches_end_reason_check
        check (end_reason is null or end_reason in ('sold', 'culled', 'disease_loss', 'other'));
exception when duplicate_object then null; end $$;

do $$ begin
    alter table public.batches add constraint batches_closeout_nonneg_check
        check (coalesce(birds_sold, 0) >= 0 and coalesce(sale_revenue, 0) >= 0
               and coalesce(total_costs, 0) >= 0 and coalesce(live_weight_kg, 0) >= 0);
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------
-- 3. Pilot warning thresholds (docs/12-pilot-flag-thresholds.md)
--    Values are data: tune them here or from the admin dashboard later.
-- ---------------------------------------------------------------

-- Superseded: a flat 2%-in-24h rule (too blunt for small flocks) and an egg
-- rule that read a field the logs never write.
update public.action_rules set is_active = false
where rule_key in ('high_mortality_rate', 'egg_production_drop');

insert into public.action_rules (rule_key, title, description, action_text, sector, severity, condition_type, condition_params, is_active)
values
('mass_mortality', 'Sudden high deaths', 'An unusually large number of birds died in one day. This can be a sign of a disease outbreak.',
 'Keep the affected house closed off, stop moving birds and people between houses, and contact a vet or your state veterinary office today. Bird flu is a notifiable disease.',
 null, 'critical', 'daily_mortality', '{"min_percent": 5, "min_birds": 10}', true),

('broiler_daily_mortality_warn', 'Deaths above normal', 'Daily deaths are higher than expected for broilers of this age.',
 'Check the birds closely: water supply, feed, heat or cold, ventilation and litter. Note any symptoms in a health log.',
 'Broiler', 'warning', 'daily_mortality', '{"min_percent": 0.2, "min_birds": 2, "below_percent": 0.5, "below_birds": 5, "min_age_days": 7}', true),

('broiler_daily_mortality_alert', 'High deaths today', 'Daily deaths are well above normal for broilers of this age.',
 'Inspect the flock today and record symptoms in a health log. If deaths continue tomorrow, contact a vet.',
 'Broiler', 'critical', 'daily_mortality', '{"min_percent": 0.5, "min_birds": 5, "below_percent": 5, "below_birds": 10, "min_age_days": 7}', true),

('layer_daily_mortality_warn', 'Deaths above normal', 'Daily deaths are higher than expected for laying hens.',
 'Check water, feed, ventilation and the birds for signs of illness. Note any symptoms in a health log.',
 'Layer', 'warning', 'daily_mortality', '{"min_percent": 0.1, "min_birds": 2, "below_percent": 0.3, "below_birds": 5}', true),

('layer_daily_mortality_alert', 'High deaths today', 'Daily deaths are well above normal for laying hens.',
 'Inspect the flock today and record symptoms in a health log. If deaths continue tomorrow, contact a vet.',
 'Layer', 'critical', 'daily_mortality', '{"min_percent": 0.3, "min_birds": 5, "below_percent": 5, "below_birds": 10}', true),

('first_week_mortality_warn', 'First-week losses above normal', 'More than 1% of the chicks have died in their first week.',
 'Check brooding temperature, water and feed access, and chick quality. Tell your chick supplier if losses keep rising.',
 null, 'warning', 'first_week_mortality', '{"min_percent": 1, "below_percent": 2}', true),

('first_week_mortality_alert', 'High first-week losses', 'More than 2% of the chicks have died in their first week.',
 'Check brooding conditions today and contact your chick supplier and a vet.',
 null, 'critical', 'first_week_mortality', '{"min_percent": 2}', true),

('feed_drop_warn', 'Birds eating less', 'Feed given today is well below the last few days. Eating less is often an early sign of illness or heat stress.',
 'Check water supply first, then the birds for signs of illness. Log tomorrow to see if it recovers.',
 null, 'warning', 'feed_drop', '{"ratio": 0.85, "min_streak": 1, "max_streak": 1, "min_age_days": 7}', true),

('feed_drop_alert', 'Birds eating less for 2+ days', 'Feed has been well below normal for two days or more.',
 'Inspect the flock today and record symptoms in a health log. Consider contacting a vet.',
 null, 'critical', 'feed_drop', '{"ratio": 0.85, "min_streak": 2, "min_age_days": 7}', true),

('egg_drop_warn', 'Egg production dropping', 'Eggs collected are below the average of the last week.',
 'Check feed, water, lighting hours and signs of stress or illness.',
 'Layer', 'warning', 'egg_drop', '{"ratio": 0.9, "floor_ratio": 0.8, "min_streak": 1, "max_streak": 2}', true),

('egg_drop_alert', 'Sharp drop in eggs', 'Eggs collected fell sharply compared with the last week, or have stayed low for 3 days.',
 'Inspect the flock today and record symptoms in a health log. A sudden drop can be an early sign of disease; consider contacting a vet.',
 'Layer', 'critical', 'egg_drop', '{"ratio": 0.9, "min_streak": 3, "sharp_ratio": 0.8}', true)
on conflict (rule_key) do nothing;
