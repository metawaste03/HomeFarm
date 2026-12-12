// Tests migrations 029 (team roles) and 030 (tasks, bot invites) on a throwaway local Postgres: what each role can and cannot do.
// Run:  npm i @electric-sql/pglite   (in any folder outside the app), then
//       node supabase/tests/team_roles.test.mjs <that folder>
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(path.join(path.resolve(process.argv[2] ?? '.'), 'x.js'));
const { PGlite } = await import(pathToFileURL(require.resolve('@electric-sql/pglite')).href);
const db = new PGlite();

// ---- The live structure (as of migration 028) that 029 touches ----
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create schema storage; create schema extensions;
grant usage on schema auth, storage, extensions, public to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function extensions.gen_random_bytes(n int) returns bytea language sql volatile as $$ select substr(uuid_send(gen_random_uuid()), 1, n) $$;
create table auth.users (id uuid primary key default gen_random_uuid(), email text);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner_id text);
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
alter table storage.objects enable row level security;
create type farm_role as enum ('owner','manager','worker'); create type transaction_type as enum ('purchase','usage');
create type batch_status as enum ('Active','Completed'); create type recurring_type as enum ('No','Daily','Weekly','Monthly'); create type task_status as enum ('pending','completed');
create table users (id uuid primary key references auth.users(id) on delete cascade, email text not null unique, full_name text, avatar_url text);
create table farms (id uuid primary key default gen_random_uuid(), name text not null, location text, owner_id uuid not null references users(id) on delete cascade, created_at timestamptz default now());
create table farm_members (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id) on delete cascade, user_id uuid not null references users(id) on delete cascade, role farm_role default 'worker', joined_at timestamptz default now(), unique (farm_id, user_id));
create table batches (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id) on delete cascade, name text not null, status batch_status default 'Active', stock_count int default 0, birds_sold int, sale_revenue numeric, total_costs numeric, created_at timestamptz default now());
create table daily_logs (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id) on delete cascade, batch_id uuid references batches(id) on delete cascade, log_date date not null, weather text, activities jsonb, notes text, created_by uuid not null references users(id), created_at timestamptz default now());
create table inventory_items (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id) on delete cascade, name text not null, quantity numeric default 0);
create table transactions (id uuid primary key default gen_random_uuid(), item_id uuid not null references inventory_items(id) on delete cascade, type transaction_type not null, quantity numeric not null, cost numeric);
create table health_logs (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id) on delete cascade, batch_id uuid references batches(id) on delete set null, log_date date not null, medication text, medication_item_id uuid references inventory_items(id) on delete set null, created_by uuid not null default auth.uid() references auth.users(id), created_at timestamptz not null default now());
create table health_schedules (id uuid primary key default gen_random_uuid(), batch_id uuid references batches(id) on delete cascade, vaccine_name text not null, scheduled_date date, completed boolean default false, is_universal boolean default false);
create table suppliers (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id) on delete cascade, name text);
create table tasks (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id) on delete cascade, title text not null, assigned_to text, due_date date, recurring recurring_type default 'No', notes text, status task_status default 'pending', created_by uuid not null references users(id), created_at timestamptz default now());
create table sales (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id) on delete cascade, amount numeric);
create table expenses (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id) on delete cascade, amount numeric);
create table triggered_actions (id uuid primary key default gen_random_uuid(), farm_id uuid references farms(id) on delete cascade);
create table invites (id uuid primary key default gen_random_uuid(), farm_id uuid, email text);
create table consents (id uuid primary key default gen_random_uuid(), user_id uuid, wa_id text);
create table wa_contacts (wa_id text primary key, user_id uuid references users(id) on delete cascade, name text, step text not null default 'new', draft jsonb not null default '{}', farm_id uuid references farms(id) on delete set null, batch_id uuid, updated_at timestamptz not null default now());
create table wa_link_codes (code text primary key, user_id uuid, expires_at timestamptz default now() + interval '15 minutes', used_at timestamptz, used_by_wa_id text);
do $$ declare t text; begin for t in select tablename from pg_tables where schemaname='public' loop
  execute format('alter table %I enable row level security', t); end loop; end $$;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
grant all on all tables in schema public, storage, auth to authenticated, service_role, anon;
create policy farms_insert_own on farms for insert with check (owner_id = auth.uid());
create policy farms_delete_own on farms for delete using (owner_id = auth.uid());
create policy users_select_own on users for select using (id = auth.uid());
create policy users_update_own on users for update using (id = auth.uid());
create policy batches_all_own on batches for all using (farm_id in (select id from farms where owner_id = auth.uid()));
create policy daily_logs_all_own on daily_logs for all using (farm_id in (select id from farms where owner_id = auth.uid()));
create function handle_new_farm() returns trigger language plpgsql security definer as $$ begin insert into farm_members(farm_id,user_id,role) values (new.id,new.owner_id,'owner'); return new; end $$;
create trigger on_farm_created after insert on farms for each row execute function handle_new_farm();
`);
const sql029 = readFileSync(new URL('../migrations/029_team_roles.sql', import.meta.url), 'utf8');
await db.exec(sql029);
await db.exec(readFileSync(new URL('../migrations/030_tasks_and_bot_invites.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../migrations/031_co_owner.sql', import.meta.url), 'utf8'));

// ---- Helpers ----
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) pass++; else { fail++; console.log('FAIL', name, extra); } };
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
/** Run as a signed-in app user (row rules on); returns rows, or { error }. */
async function as(user, sql, p = [], role = 'authenticated') {
    try {
        return await db.transaction(async tx => {
            await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user ?? '']);
            await tx.exec(`set local role ${role}`);
            return (await tx.query(sql, p)).rows;
        });
    } catch (e) { return { error: e.message }; }
}
const bot = (sql, p) => as(null, sql, p, 'service_role');
const n = r => Array.isArray(r) ? r.length : -1;
const denied = async (name, user, sql, p) => { const r = await as(user, sql, p); ok(name, r.error || r.length === 0, JSON.stringify(r)); };

const U = {};
for (const k of ['ceo', 'manager', 'worker', 'worker2', 'stranger']) {
    const [{ id }] = await q(`insert into auth.users(email) values ($1) returning id`, [`${k}@x.com`]);
    await q(`insert into users(id,email,full_name) values ($1,$2,$3)`, [id, `${k}@x.com`, k]);
    U[k] = id;
}
const TODAY = `(now() at time zone 'Africa/Lagos')::date`;

// ---- Owner sets up two farms ----
const [A] = await as(U.ceo, `insert into farms(name,owner_id) values ('Epe',$1) returning *`, [U.ceo]);
const [B] = await as(U.ceo, `insert into farms(name,owner_id) values ('Ikorodu',$1) returning *`, [U.ceo]);
ok('owner creates farms and reads them back', A?.id && B?.id, JSON.stringify(A));
const [ba] = await as(U.ceo, `insert into batches(farm_id,name) values ($1,'Batch 1') returning *`, [A.id]);
const [bb] = await as(U.ceo, `insert into batches(farm_id,name) values ($1,'Batch 1') returning *`, [B.id]);
const [item] = await as(U.ceo, `insert into inventory_items(farm_id,name) values ($1,'Feed') returning *`, [A.id]);
await as(U.ceo, `insert into transactions(item_id,type,quantity,cost) values ($1,'purchase',10,200000)`, [item.id]);
await as(U.ceo, `insert into transactions(item_id,type,quantity) values ($1,'usage',1)`, [item.id]);
await as(U.ceo, `insert into sales(farm_id,amount) values ($1,50000)`, [A.id]);
await as(U.ceo, `insert into expenses(farm_id,amount) values ($1,9000)`, [A.id]);
await as(U.ceo, `insert into daily_logs(farm_id,batch_id,log_date,activities,created_by) values ($1,$2,${TODAY},'{"mortality":1}',$3)`, [A.id, ba.id, U.ceo]);
const [plan] = await as(U.ceo, `insert into health_schedules(batch_id,vaccine_name) values ($1,'Lasota') returning *`, [ba.id]);

// ---- Invites ----
const invite = (by, farm, phone, role, money = false, health = false) =>
    as(by, `select create_team_invite($1,'Person',$2,$3,$4,$5) r`, [farm, phone, role, money, health]);
const iM = (await invite(U.ceo, A.id, '0803 111 1111', 'manager'))[0]?.r;
ok('phone is normalised', iM?.wa_id === '2348031111111', JSON.stringify(iM));
ok('same number written with +234', (await invite(U.ceo, A.id, '+234 0803 111 1111', 'manager'))[0]?.r.wa_id === '2348031111111');
ok('bad number refused', (await invite(U.ceo, A.id, '12345', 'worker')).error);
ok('stranger cannot invite', (await invite(U.stranger, A.id, '08032222222', 'worker')).error);
ok('unknown role refused', (await invite(U.ceo, A.id, '08032222222', 'boss')).error);
const [{ code: mCode }] = await q(`select code from team_invites where wa_id='2348031111111'`);
ok('replaced invite is dead', (await bot(`select accept_team_invite('2348031111111',$1,$2) r`, [iM.code, U.manager]))[0].r.status === 'invalid');
await q(`insert into wa_contacts(wa_id,user_id) values ('2348031111111',$1),('2348032222222',$2),('2348033333333',$3)`, [U.manager, U.worker, U.worker2]);
ok('wrong phone refused', (await bot(`select accept_team_invite('2348032222222',$1,$2) r`, [mCode, U.worker]))[0].r.status === 'wrong_number');
ok('app user cannot call accept', (await as(U.stranger, `select accept_team_invite('2348031111111',$1,$2) r`, [mCode, U.stranger])).error);
ok('manager joins', (await bot(`select accept_team_invite('2348031111111',$1,$2) r`, [mCode.toLowerCase(), U.manager]))[0].r.status === 'joined');
ok('invite works once', (await bot(`select accept_team_invite('2348031111111',$1,$2) r`, [mCode, U.manager]))[0].r.status === 'invalid');
ok('manager cannot invite a manager', (await invite(U.manager, A.id, '08034444444', 'manager')).error);
const wCode = (await invite(U.manager, A.id, '08032222222', 'worker', true))[0].r.code;
ok('worker joins', (await bot(`select accept_team_invite('2348032222222',$1,$2) r`, [wCode, U.worker]))[0].r.status === 'joined');
ok('worker never gets money', (await q(`select can_see_money m from farm_members where user_id=$1`, [U.worker]))[0].m === false);
const old = (await invite(U.ceo, A.id, '08033333333', 'worker'))[0].r.code;
await q(`update team_invites set expires_at = now() - interval '1 minute' where code=$1`, [old]);
ok('expired invite refused', (await bot(`select accept_team_invite('2348033333333',$1,$2) r`, [old, U.worker2]))[0].r.status === 'invalid');
const w2 = (await invite(U.ceo, A.id, '08033333333', 'worker'))[0].r.code;
await bot(`select accept_team_invite('2348033333333',$1,$2) r`, [w2, U.worker2]);
ok('already on team refused', (await invite(U.ceo, A.id, '08033333333', 'worker')).error);
ok('worker cannot invite', (await invite(U.worker, A.id, '08035555555', 'worker')).error);

// ---- Worker ----
const log = (u, farm, batch, day = TODAY, by = u) => as(u, `insert into daily_logs(farm_id,batch_id,log_date,activities,created_by,created_at)
    values ($1,$2,${day},'{"mortality":2}',$3, now() + interval '3 days') returning *`, [farm, batch, by]);
const [wl] = await log(U.worker, A.id, ba.id);
ok('worker logs', wl?.id);
ok('log time cannot be faked', new Date(wl.created_at) < new Date(Date.now() + 60e3));
const [forged] = await log(U.worker, A.id, ba.id, TODAY, U.ceo);
ok('log author cannot be faked', forged?.created_by === U.worker, JSON.stringify(forged));
ok('worker cannot backdate', (await log(U.worker, A.id, ba.id, `${TODAY} - 1`)).error);
ok('worker cannot log on the other farm', (await log(U.worker, B.id, bb.id)).error);
ok('worker cannot use another farm\'s batch', (await log(U.worker, A.id, bb.id)).error);
await log(U.worker2, A.id, ba.id);
ok('worker sees only own logs', n(await as(U.worker, `select * from daily_logs`)) === 2);
ok('worker sees the batch', n(await as(U.worker, `select * from batches`)) === 1);
for (const t of ['sales', 'expenses', 'transactions', 'inventory_items', 'batch_finances', 'team_invites', 'record_edits', 'health_schedules', 'health_logs', 'tasks', 'suppliers', 'triggered_actions']) {
    await denied(`worker cannot read ${t}`, U.worker, `select * from ${t}`);
}
await denied('worker cannot change batch', U.worker, `update batches set name='x' returning *`);
await denied('worker cannot add batch', U.worker, `insert into batches(farm_id,name) values ($1,'x') returning *`, [A.id]);
await denied('worker cannot promote self', U.worker, `update farm_members set role='manager' returning *`);
await denied('worker cannot delete log', U.worker, `delete from daily_logs returning *`);
await denied('worker cannot rename farm', U.worker, `update farms set name='x' returning *`);
ok('worker cannot read team', (await as(U.worker, `select farm_team($1)`, [A.id])).error);
ok('worker cannot change time gap', (await as(U.worker, `select set_worker_edit_window($1,1440)`, [A.id])).error);

// Corrections and their history
const edit = (u, id, v) => as(u, `update daily_logs set activities=$2 where id=$1 returning *`, [id, JSON.stringify({ mortality: v })]);
ok('worker corrects own entry', n(await edit(U.worker, wl.id, 5)) === 1);
await denied('worker cannot correct another worker', U.worker2, `update daily_logs set notes='x' where id=$1 returning *`, [wl.id]);
for (const who of ['ceo', 'manager']) {
    const [e] = await as(U[who], `select * from record_edits where record_id=$1`, [wl.id]);
    ok(`${who} sees before and after`, e?.before.activities.mortality === 2 && e?.after.activities.mortality === 5 && e?.changed_by === U.worker, JSON.stringify(e));
}
await denied('history cannot be altered by manager', U.manager, `update record_edits set before='{}' returning *`);
await denied('history cannot be deleted by owner', U.ceo, `delete from record_edits returning *`);
ok('manager sets time gap', !(await as(U.manager, `select set_worker_edit_window($1,30)`, [A.id])).error);
ok('inside the gap: allowed', n(await edit(U.worker, wl.id, 6)) === 1);
await q(`alter table daily_logs disable trigger guard_daily_log`);
await q(`update daily_logs set created_at = now() - interval '31 minutes' where id=$1`, [wl.id]);
await q(`alter table daily_logs enable trigger guard_daily_log`);
const lagosMinutes = Number((await q(`select extract(epoch from (now() at time zone 'Africa/Lagos')::time)/60 m`))[0].m);
ok('after the gap: refused', n(await edit(U.worker, wl.id, 7)) === 0);
ok('after the gap on WhatsApp: refused', (await bot(`select edit_daily_log_as($1,$2,'{}') r`, [U.worker, wl.id]))[0].r === false);
ok('manager can still correct', n(await edit(U.manager, wl.id, 8)) === 1);
await as(U.ceo, `select set_worker_edit_window($1,null)`, [A.id]);
if (lagosMinutes > 35) ok('same-day setting: allowed', n(await edit(U.worker, wl.id, 9)) === 1);
ok('WhatsApp correction by manager', (await bot(`select edit_daily_log_as($1,$2,'{"mortality":4}') r`, [U.manager, wl.id]))[0].r === true);
ok('WhatsApp correction names the person', (await q(`select changed_by c from record_edits where record_id=$1 and after->'activities'->>'mortality'='4'`, [wl.id]))[0]?.c === U.manager);
ok('stranger via WhatsApp: refused', (await bot(`select edit_daily_log_as($1,$2,'{}') r`, [U.stranger, wl.id]))[0].r === false);
ok('app user cannot call the WhatsApp function', (await as(U.worker, `select edit_daily_log_as($1,$2,'{}')`, [U.ceo, wl.id])).error);

// Medicine switch
const member = async u => (await q(`select id from farm_members where user_id=$1 and farm_id=$2`, [u, A.id]))[0]?.id;
const health = u => as(u, `insert into health_logs(farm_id,batch_id,log_date,medication,created_by) values ($1,$2,${TODAY},'Vitamins',$3) returning *`, [A.id, ba.id, u]);
const tick = u => as(u, `update health_schedules set completed=true where id=$1 returning *`, [plan.id]);
ok('medicine off: cannot log', (await health(U.worker)).error);
ok('medicine off: cannot tick', n(await tick(U.worker)) === 0);
ok('medicine off on WhatsApp', (await bot(`select complete_health_task_as($1,$2) r`, [U.worker, plan.id]))[0].r === false);
ok('manager switches medicine on', !(await as(U.manager, `select update_team_member($1,'worker',false,true)`, [await member(U.worker)])).error);
ok('medicine on: logs', n(await health(U.worker)) === 1);
ok('medicine on: ticks, name kept', (await tick(U.worker))[0]?.completed_by === U.worker);
ok('worker cannot change the plan', (await as(U.worker, `update health_schedules set vaccine_name='x' returning *`)).error);
ok('worker cannot add to the plan', (await as(U.worker, `insert into health_schedules(batch_id,vaccine_name) values ($1,'x') returning *`, [ba.id])).error);
ok('photo upload allowed', n(await as(U.worker, `insert into storage.objects(bucket_id,name,owner_id) values ('health-photos',$1,$2) returning *`, [`${A.id}/a.jpg`, U.worker])) === 1);
ok('photo upload refused without medicine', (await as(U.worker2, `insert into storage.objects(bucket_id,name,owner_id) values ('health-photos',$1,$2)`, [`${A.id}/b.jpg`, U.worker2])).error);
await denied('other worker cannot see the photo', U.worker2, `select * from storage.objects`);
ok('manager sees the photo', n(await as(U.manager, `select * from storage.objects`)) === 1);

// ---- Manager ----
ok('manager sees all logs of the farm', n(await as(U.manager, `select * from daily_logs`)) === 4);
ok('manager sees only own farm', n(await as(U.manager, `select * from farms`)) === 1);
ok('manager sees stock', n(await as(U.manager, `select * from inventory_items`)) === 1);
ok('manager sees stock use but not purchase cost', n(await as(U.manager, `select * from transactions`)) === 1);
await denied('manager without money: sales', U.manager, `select * from sales`);
await denied('manager without money: expenses', U.manager, `select * from expenses`);
ok('owner closes batch with money', n(await as(U.ceo, `update batches set status='Completed', sale_revenue=900, total_costs=400 where id=$1 returning *`, [ba.id])) === 1);
ok('money is not on the batch', (await as(U.manager, `select * from batches`))[0].sale_revenue === null);
await denied('manager without money: batch finances', U.manager, `select * from batch_finances`);
ok('manager without money cannot write it', (await as(U.manager, `update batches set sale_revenue=1 returning *`)).error);
ok('owner reads batch money', Number((await as(U.ceo, `select * from batch_finances`))[0]?.sale_revenue) === 900);
ok('manager edits batch', n(await as(U.manager, `update batches set name='Pen 1' returning *`)) === 1);
await denied('manager cannot delete batch', U.manager, `delete from batches returning *`);
await denied('manager cannot delete farm', U.manager, `delete from farms returning *`);
await denied('manager cannot give self money directly', U.manager, `update farm_members set can_see_money=true returning *`);
ok('manager cannot give self money', (await as(U.manager, `select update_team_member($1,'manager',true,false)`, [await member(U.manager)])).error);
ok('manager cannot promote a worker', (await as(U.manager, `select update_team_member($1,'manager',false,false)`, [await member(U.worker)])).error);
ok('manager cannot remove the owner', (await as(U.manager, `select remove_team_member($1)`, [await member(U.ceo)])).error);
await as(U.ceo, `select update_team_member($1,'manager',true,false)`, [await member(U.manager)]);
ok('owner switches money on', n(await as(U.manager, `select * from sales`)) === 1 && n(await as(U.manager, `select * from transactions`)) === 2 && n(await as(U.manager, `select * from batch_finances`)) === 1);
const team = (await as(U.manager, `select farm_team($1) t`, [A.id]))[0].t;
ok('team list', team.length === 4 && team.every(p => !JSON.stringify(p).includes('@')), JSON.stringify(team));

// ---- Tasks (030) ----
const task = (by, farm, who, extra = {}) => as(by, `insert into tasks(farm_id,title,assignee_id,due_date,recurring,status,created_by) values ($1,$2,$3,${TODAY} + $4::int,$5,'completed',$6) returning *`,
    [farm, extra.title ?? 'Clean drinkers', who, extra.days ?? 0, extra.repeat ?? 'No', extra.createdBy ?? by]);
const due = async id => (await q(`select due_date - ${TODAY} d from tasks where id=$1`, [id]))[0]?.d;
const row = async id => (await q(`select * from tasks where id=$1`, [id]))[0];
const [t1] = await task(U.manager, A.id, U.worker, { createdBy: U.ceo });
ok('manager assigns; author and status cannot be faked', t1?.created_by === U.manager && t1.status === 'pending', JSON.stringify(t1));
ok('cannot assign to someone outside the farm', (await task(U.ceo, A.id, U.stranger)).error);
ok('cannot assign on a farm the person is not on', (await task(U.ceo, B.id, U.worker)).error);
ok('cannot reassign to an outsider', (await as(U.ceo, `update tasks set assignee_id=$1 where id=$2 returning *`, [U.stranger, t1.id])).error);
ok('worker cannot create tasks', (await task(U.worker, A.id, U.worker)).error);
ok('manager cannot create on another farm', (await task(U.manager, B.id, U.manager)).error);
const [t2] = await task(U.ceo, A.id, U.worker2, { title: 'Other' });
ok('worker sees only own tasks', (await as(U.worker, `select id from tasks`)).map(r => r.id).join() === t1.id);
await denied('worker cannot edit a task directly', U.worker, `update tasks set title='x', status='completed' returning *`);
await denied('worker cannot delete a task', U.worker, `delete from tasks returning *`);
await denied('stranger: tasks', U.stranger, `select * from tasks`);
ok('worker cannot finish another\'s task', (await as(U.worker, `select finish_task($1,true)`, [t2.id])).error);
ok('stranger cannot finish', (await as(U.stranger, `select finish_task($1,true)`, [t1.id])).error);
ok('worker finishes own task', !(await as(U.worker, `select finish_task($1,true)`, [t1.id])).error && (await row(t1.id)).completed_by === U.worker && (await row(t1.id)).completed_at);
ok('a one-off task does not repeat', (await row(t1.id)).next_id === null);
ok('worker undoes own tick', !(await as(U.worker, `select finish_task($1,false)`, [t1.id])).error && (await row(t1.id)).status === 'pending' && (await row(t1.id)).completed_by === null);
ok('manager ticks directly, name is kept', n(await as(U.manager, `update tasks set status='completed', completed_by=$2 where id=$1 returning *`, [t1.id, U.worker])) === 1 && (await row(t1.id)).completed_by === U.manager);
ok('worker cannot undo the manager\'s tick', (await as(U.worker, `select finish_task($1,false)`, [t1.id])).error);
ok('app users cannot act as someone else', (await as(U.worker, `select finish_task_as($1,$2,true)`, [U.ceo, t2.id])).error && (await as(U.worker, `select private.set_task_done($1,$2,true)`, [U.ceo, t2.id])).error);
ok('bot finishes for the worker', (await bot(`select finish_task_as($1,$2,true) r`, [U.worker2, t2.id]))[0]?.r === true && (await row(t2.id)).completed_by === U.worker2);
ok('bot cannot finish for the wrong person', (await bot(`select finish_task_as($1,$2,false) r`, [U.worker, t2.id]))[0]?.r === false);
const [d1] = await task(U.manager, A.id, U.worker, { repeat: 'Daily', days: -3 });
await as(U.worker, `select finish_task($1,true)`, [d1.id]);
const next = (await row(d1.id)).next_id;
ok('late daily task: one next round, tomorrow, same person and author', await due(next) === 1 && (await row(next)).assignee_id === U.worker && (await row(next)).created_by === U.manager && (await row(next)).recurring === 'Daily');
await as(U.worker, `select finish_task($1,true)`, [d1.id]);
ok('finishing twice does not add another', (await q(`select 1 from tasks where recurring='Daily'`)).length === 2);
await as(U.worker, `select finish_task($1,false)`, [d1.id]);
ok('undo takes the next round back', !(await row(next)) && (await row(d1.id)).next_id === null);
await as(U.worker, `select finish_task($1,true)`, [d1.id]);
const n2 = (await row(d1.id)).next_id;
await as(U.worker, `select finish_task($1,true)`, [n2]);
await as(U.worker, `select finish_task($1,false)`, [d1.id]);
ok('undo keeps a next round that is done', (await row(n2)).status === 'completed' && (await row(d1.id)).next_id === n2);
const [w1] = await task(U.ceo, A.id, U.worker, { repeat: 'Weekly', days: 2 });
await as(U.worker, `select finish_task($1,true)`, [w1.id]);
ok('weekly done early: a week after its own date', await due((await row(w1.id)).next_id) === 9);
const open = (await row(w1.id)).next_id;

// ---- Invites through the bot (030) ----
const botInvite = (by, farm, phone, role, money = false, health = false) => bot(`select create_team_invite_as($1,$2,'Person',$3,$4,$5,$6) r`, [by, farm, phone, role, money, health]);
ok('bot invites for the owner', (await botInvite(U.ceo, A.id, '0803 777 7777', 'manager', true))[0]?.r.wa_id === '2348037777777');
ok('the invite is in the owner\'s name, with the switch', (await q(`select * from team_invites where wa_id='2348037777777'`))[0].created_by === U.ceo && (await q(`select * from team_invites where wa_id='2348037777777'`))[0].can_see_money);
ok('bot refuses a manager inviting a manager', (await botInvite(U.manager, A.id, '08037777778', 'manager')).error);
ok('bot refuses a worker inviting', (await botInvite(U.worker, A.id, '08037777778', 'worker')).error);
ok('bot refuses another farm', (await botInvite(U.manager, B.id, '08037777778', 'worker')).error);
ok('app users cannot invite as someone else', (await as(U.worker, `select create_team_invite_as($1,$2,'Person','08037777778','manager',true,false)`, [U.ceo, A.id])).error
    && (await as(U.worker, `select private.make_team_invite($1,$2,'Person','08037777778','manager',true,false)`, [U.ceo, A.id])).error);

// ---- Strangers, other farms, removal ----
for (const t of ['farms', 'batches', 'daily_logs', 'health_logs', 'sales', 'farm_members', 'record_edits', 'team_invites']) await denied(`stranger: ${t}`, U.stranger, `select * from ${t}`);
ok('stranger cannot remove', (await as(U.stranger, `select remove_team_member($1)`, [await member(U.worker)])).error);
ok('worker cannot remove another', (await as(U.worker2, `select remove_team_member($1)`, [await member(U.worker)])).error);
ok('signed-out visitor gets nothing', [0, -1].includes(n(await as(null, `select * from batches`, [], 'anon'))));
ok('manager removes worker', !(await as(U.manager, `select remove_team_member($1)`, [await member(U.worker)])).error);
ok('removed: sees nothing', n(await as(U.worker, `select * from daily_logs`)) === 0 && n(await as(U.worker, `select * from batches`)) === 0);
ok('removed: open tasks become unassigned, finished ones keep the name', (await row(open)).assignee_id === null && (await row(n2)).assignee_id === U.worker);
ok('removed: sees and finishes no tasks', n(await as(U.worker, `select * from tasks`)) === 0 && (await as(U.worker, `select finish_task($1,false)`, [n2])).error);
ok('removed: cannot log', (await log(U.worker, A.id, ba.id)).error);
ok('removed: WhatsApp detached', (await q(`select farm_id f from wa_contacts where user_id=$1`, [U.worker]))[0].f === null);
ok('removed: records stay, name still shown', (await as(U.ceo, `select farm_team($1) t`, [A.id]))[0].t.some(p => p.user_id === U.worker && p.role === null && p.name === 'worker'));
const late = (await invite(U.manager, A.id, '08032222222', 'worker'))[0].r.code;
await as(U.ceo, `select remove_team_member($1)`, [await member(U.manager)]);
ok('a removed manager\'s open invite is dead', (await bot(`select accept_team_invite('2348032222222',$1,$2) r`, [late, U.worker]))[0].r.status === 'invalid');

// ---- Own farm + team membership, leaving, linking ----
const [own] = await as(U.worker2, `insert into farms(name,owner_id) values ('My own',$1) returning *`, [U.worker2]);
const farms2 = (await bot(`select wa_farms($1) f`, [U.worker2]))[0].f;
ok('own farm and team farm both listed', farms2.length === 2 && farms2[0].role === 'owner' && farms2[1].role === 'worker', JSON.stringify(farms2));
const [moved] = await task(U.ceo, A.id, U.worker2), [mine] = await task(U.worker2, own.id, U.worker2);
await q(`update auth.users set email='wa2348033333333@wa.bonchieagro.com' where id=$1`, [U.worker2]);
await q(`insert into wa_link_codes(code,user_id) values ('ABCDEFGH',$1)`, [U.stranger]);
ok('linking', (await bot(`select link_wa_account('2348033333333','ABCDEFGH') r`))[0].r.status === 'merged');
ok('linking carries tasks over', (await row(moved.id)).assignee_id === U.stranger && (await row(mine.id)).assignee_id === U.stranger);
const farms3 = (await bot(`select wa_farms($1) f`, [U.stranger]))[0].f;
ok('linking carries own farm and membership over', farms3.length === 2 && farms3[0].role === 'owner' && farms3[1].role === 'worker', JSON.stringify(farms3));
await bot(`select leave_teams_as($1)`, [U.stranger]);
const farms4 = (await bot(`select wa_farms($1) f`, [U.stranger]))[0].f;
ok('leaving teams keeps the own farm', farms4.length === 1 && farms4[0].id === own.id);

// ---- Co-owner (031) ----
for (const k of ['partner', 'mgr', 'third']) {
    const [{ id }] = await q(`insert into auth.users(email) values ($1) returning id`, [`${k}@x.com`]);
    await q(`insert into users(id,email,full_name) values ($1,$2,$3)`, [id, `${k}@x.com`, k]);
    U[k] = id;
}
await q(`insert into wa_contacts(wa_id,user_id) values ('2348051111111',$1),('2348052222222',$2),('2348054444444',$3)`, [U.partner, U.mgr, U.third]);
const join = async (by, phone, who, role, money) => {
    const i = await invite(by, A.id, phone, role, money);
    return i.error ?? (await bot(`select accept_team_invite($1,$2,$3) r`, [i[0].r.wa_id, i[0].r.code, who]))[0].r.status;
};
ok('main owner adds a co-owner', await join(U.ceo, '08051111111', U.partner, 'owner') === 'joined');
const pf = (await bot(`select wa_farms($1) f`, [U.partner]))[0].f;
ok('co-owner: owner rights, money, not main', pf.length === 1 && pf[0].role === 'owner' && pf[0].can_see_money && pf[0].can_log_health && pf[0].is_main === false, JSON.stringify(pf));
ok('main owner is marked', (await bot(`select wa_farms($1) f`, [U.ceo]))[0].f.every(f => f.is_main));
ok('co-owner sees only this farm', n(await as(U.partner, `select * from farms`)) === 1);
ok('co-owner sees and writes money', n(await as(U.partner, `select * from sales`)) === 1 && n(await as(U.partner, `insert into expenses(farm_id,amount) values ($1,5) returning *`, [A.id])) === 1 && n(await as(U.partner, `select * from batch_finances`)) === 1);
ok('co-owner adds a manager with money', await join(U.partner, '08052222222', U.mgr, 'manager', true) === 'joined' && n(await as(U.mgr, `select * from sales`)) === 1);
ok('co-owner changes a manager', !(await as(U.partner, `select update_team_member($1,'manager',false,false)`, [await member(U.mgr)])).error && n(await as(U.mgr, `select * from sales`)) === 0);
ok('co-owner renames the farm', n(await as(U.partner, `update farms set name='Epe 2' where id=$1 returning *`, [A.id])) === 1);
await as(U.partner, `update farms set owner_id=$2 where id=$1`, [A.id, U.partner]);
await as(U.ceo, `update farms set owner_id=$2 where id=$1`, [A.id, U.stranger]);
ok('nobody can take or give away the farm', (await q(`select owner_id o from farms where id=$1`, [A.id]))[0].o === U.ceo);
await denied('manager cannot rename the farm', U.mgr, `update farms set name='x' returning *`);
await denied('co-owner cannot delete the farm', U.partner, `delete from farms returning *`);
await denied('co-owner cannot touch another farm of the main owner', U.partner, `update farms set name='x' where id=$1 returning *`, [B.id]);
ok('co-owner cannot add a co-owner', (await invite(U.partner, A.id, '08054444444', 'owner')).error && (await botInvite(U.partner, A.id, '08054444444', 'owner')).error);
ok('manager cannot add a co-owner', (await invite(U.mgr, A.id, '08054444444', 'owner')).error);
ok('co-owner cannot make a co-owner', (await as(U.partner, `select update_team_member($1,'owner',false,false)`, [await member(U.mgr)])).error);
ok('manager cannot promote self', (await as(U.mgr, `select update_team_member($1,'owner',false,false)`, [await member(U.mgr)])).error);
ok('main owner cannot be changed or removed', (await as(U.partner, `select remove_team_member($1)`, [await member(U.ceo)])).error
    && (await as(U.partner, `select update_team_member($1,'worker',false,false)`, [await member(U.ceo)])).error
    && (await as(U.ceo, `select remove_team_member($1)`, [await member(U.ceo)])).error);
const i3 = (await botInvite(U.ceo, A.id, '08054444444', 'owner'))[0].r;
const i3id = (await q(`select id from team_invites where code=$1`, [i3.code]))[0].id;
ok('only the main owner can cancel or replace a co-owner invite', (await as(U.partner, `select cancel_team_invite($1)`, [i3id])).error
    && (await invite(U.partner, A.id, '08054444444', 'worker')).error && (await invite(U.mgr, A.id, '08054444444', 'worker')).error);
ok('main owner promotes a manager to co-owner', !(await as(U.ceo, `select update_team_member($1,'owner',false,false)`, [await member(U.mgr)])).error && n(await as(U.mgr, `select * from sales`)) === 1);
ok('a co-owner cannot remove or change the other', (await as(U.partner, `select remove_team_member($1)`, [await member(U.mgr)])).error
    && (await as(U.partner, `select update_team_member($1,'worker',false,false)`, [await member(U.mgr)])).error);
const tm = (await as(U.partner, `select farm_team($1) t`, [A.id]))[0].t;
ok('team list marks one main owner', tm.filter(p => p.is_main).length === 1 && tm.filter(p => p.role === 'owner').length === 3, JSON.stringify(tm));
ok('main owner turns a co-owner into a worker', !(await as(U.ceo, `select update_team_member($1,'worker',false,false)`, [await member(U.mgr)])).error && n(await as(U.mgr, `select * from sales`)) === 0);
await as(U.partner, `select remove_team_member($1)`, [await member(U.mgr)]);
ok('co-owner removes a worker', !(await member(U.mgr)));
const [pb] = await as(U.partner, `insert into batches(farm_id,name) values ($1,'Batch 9') returning *`, [A.id]);
ok('co-owner deletes a batch', n(await as(U.partner, `delete from batches where id=$1 returning *`, [pb.id])) === 1);
await bot(`select leave_teams_as($1)`, [U.partner]);
ok('co-owner can leave; the farm stays', !(await member(U.partner)) && n(await as(U.partner, `select * from farms`)) === 0 && (await q(`select 1 from farms where id=$1`, [A.id])).length === 1);

await as(U.stranger, `update users set email='victim@x.com', full_name='New' where id=$1`, [U.stranger]);
const [me] = await q(`select * from users where id=$1`, [U.stranger]);
ok('own email cannot be changed, name can', me.email === 'stranger@x.com' && me.full_name === 'New');
ok('owner deletes a batch', n(await as(U.ceo, `delete from batches where id=$1 returning *`, [ba.id])) === 1);
ok('owner deletes the farm with its history', n(await as(U.ceo, `delete from farms where id=$1 returning *`, [A.id])) === 1);
ok('the other farm is untouched', n(await as(U.ceo, `select * from farms`)) === 1);

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
