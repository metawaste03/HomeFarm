-- Stage 2, step 2 (docs/25): one open warning per thing, "Seen it", and feed compared with the birds' age.

-- 1. What a warning is about, when a rule can raise several (a feed item, a vaccine, a task)
alter table public.triggered_actions add column if not exists subject text not null default '';

update public.triggered_actions t set subject = left(coalesce(case r.condition_type
        when 'inventory_below_threshold' then t.metadata->>'itemName'
        when 'health_schedule_due' then concat_ws('|', t.metadata->>'vaccine', t.metadata->>'scheduledDate')
        when 'task_overdue' then concat_ws('|', t.metadata->>'taskTitle', t.metadata->>'dueDate') end, ''), 200)
from public.action_rules r where r.id = t.rule_id and t.subject = '';

-- 2. Older warnings from the app used other names for the same numbers
update public.triggered_actions t set metadata = jsonb_strip_nulls(t.metadata || jsonb_build_object(
        'batch', t.metadata->'batchName',
        'percent', coalesce(t.metadata->'percentOfFlock', t.metadata->'percentOfUsual', t.metadata->'percentOfWeekAverage'),
        'deaths', coalesce(t.metadata->'deaths', t.metadata->'deathsFirstWeek'),
        'days', t.metadata->'daysLow',
        'kind', case when r.rule_key = 'mass_mortality' then 'mass' else case r.condition_type when 'daily_mortality' then 'deaths'
            when 'first_week_mortality' then 'first_week' when 'feed_drop' then 'feed' else 'eggs' end end))
from public.action_rules r
where r.id = t.rule_id and r.condition_type in ('daily_mortality', 'first_week_mortality', 'feed_drop', 'egg_drop')
  and t.metadata ? 'batchName' and not t.metadata ? 'kind';

-- 3. The app saved the same warning several times: keep the newest open one
update public.triggered_actions t set status = 'cleared', resolved_at = now()
where t.status = 'active' and exists (
    select 1 from public.triggered_actions n
    where n.status = 'active' and n.farm_id = t.farm_id and n.rule_id = t.rule_id
      and n.batch_id is not distinct from t.batch_id and n.subject = t.subject
      and (n.triggered_at, n.id) > (t.triggered_at, t.id));

create unique index if not exists triggered_actions_one_open on public.triggered_actions (farm_id, rule_id, batch_id, subject)
    nulls not distinct where status = 'active';

-- 4. Two rules said the same thing about a vaccine that is due
update public.action_rules set is_active = false where rule_key = 'health_schedule_due';

-- 5. Feed for the birds' age: grams a bird a day by week of age. General guide figures for brown layers, and for
--    broilers in Nigerian conditions. STARTING VALUES, not yet checked by a vet (docs/12, docs/25).
insert into public.action_rules (rule_key, title, description, action_text, sector, severity, condition_type, condition_params) values
('layer_feed_for_age', 'Feed does not match the birds'' age',
 'The feed recorded over the last week is far from what layers of this age usually eat.',
 'Make sure every bag is recorded. If it is, check the feeders, the weight of the bags, waste, and the number of birds.',
 'Layer', 'warning', 'feed_for_age',
 '{"low_ratio": 0.7, "high_ratio": 1.4, "window_days": 7, "min_records": 3, "min_age_days": 14, "grams_by_week":
   {"1": 11, "2": 17, "3": 25, "4": 32, "5": 37, "6": 42, "7": 46, "8": 50, "9": 54, "10": 58, "11": 61, "12": 64, "13": 67, "14": 70,
    "15": 73, "16": 76, "17": 80, "18": 85, "19": 92, "20": 98, "21": 103, "22": 107, "24": 111, "26": 114}}'),
('broiler_feed_for_age', 'Feed does not match the birds'' age',
 'The feed recorded over the last week is far from what broilers of this age usually eat.',
 'Make sure every bag is recorded. If it is, check the feeders, the weight of the bags, waste, and the number of birds.',
 'Broiler', 'warning', 'feed_for_age',
 '{"low_ratio": 0.7, "high_ratio": 1.4, "window_days": 7, "min_records": 3, "min_age_days": 14, "grams_by_week":
   {"1": 22, "2": 52, "3": 88, "4": 125, "5": 155, "6": 175, "7": 185, "8": 190}}')
on conflict (rule_key) do nothing;

-- 6. Who tapped "Seen it" (or "Remind me tomorrow"), and when. Set here, so nobody can fill in another person's name.
--    The bot works for a person and passes seen_by itself; in the app it is always the person signed in.
alter table public.triggered_actions
    add column if not exists seen_by uuid references auth.users(id) on delete set null,
    add column if not exists seen_name text,
    add column if not exists seen_at timestamptz;

create or replace function private.warning_seen() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if new.status is distinct from old.status and new.status in ('resolved', 'dismissed', 'snoozed') then
        new.seen_by := coalesce(auth.uid(), new.seen_by);
        new.seen_at := now();
        new.seen_name := coalesce(
            (select nullif(u.full_name, '') from public.users u where u.id = new.seen_by),
            (select w.name from public.wa_contacts w where w.user_id = new.seen_by limit 1));
    elsif new.seen_by is null then
        new.seen_name := null; -- the account was deleted
    else
        new.seen_by := old.seen_by; new.seen_name := old.seen_name; new.seen_at := old.seen_at;
    end if;
    return new;
end $$;
revoke all on function private.warning_seen() from public;

drop trigger if exists warning_seen on public.triggered_actions;
create trigger warning_seen before update on public.triggered_actions for each row execute function private.warning_seen();
