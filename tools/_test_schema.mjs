// 用真实 Postgres（PGlite / WASM）跑 supabase/schema.sql，并模拟 RLS 下的账号流程
// 用法：node tools/_test_schema.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const db = await new PGlite();

const red = (s) => '\x1b[31m' + s + '\x1b[0m';
const green = (s) => '\x1b[32m' + s + '\x1b[0m';
const dim = (s) => '\x1b[2m' + s + '\x1b[0m';

let fails = 0;
function ok(name, cond, extra) {
    if (cond) console.log(green('  PASS ') + name);
    else { fails++; console.log(red('  FAIL ') + name + (extra ? dim('  ' + extra) : '')); }
}

// ---------- 1. 模拟 Supabase 的运行环境 ----------
console.log('\n[1] 建立 Supabase 环境模拟（auth schema / auth.uid / 角色）');
await db.exec(`
    create schema if not exists auth;
    create schema if not exists extensions;
    create table if not exists auth.users (
        id uuid primary key default gen_random_uuid(),
        email text unique,
        raw_user_meta_data jsonb default '{}'::jsonb,
        created_at timestamptz default now()
    );
    create or replace function auth.uid() returns uuid
    language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon;
    create role authenticated;
    create role service_role;
    grant usage on schema auth to anon, authenticated, service_role;
    grant usage on schema public to anon, authenticated, service_role;
    -- Supabase 默认给 anon/authenticated 授予 public 全部表权限（再靠 RLS 拦行）。
    -- 对齐真实环境，否则表级权限会先于 RLS 报 permission denied，掩盖真错误。
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    create or replace function auth.role() returns text
    language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
`);
ok('auth 环境就绪', true);

// ---------- 2. 原样执行 schema.sql ----------
console.log('\n[2] 原样执行 supabase/schema.sql');
const sql = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
let schemaOk = true, schemaErr = '';
try {
    await db.exec(sql);
} catch (e) {
    schemaOk = false;
    schemaErr = String(e.message || e).split('\n').slice(0, 3).join(' | ');
}
ok('schema.sql 一次性执行成功', schemaOk, schemaErr);
if (!schemaOk) {
    console.log(red('\n  schema 无法执行，后续测试中止'));
    await db.close();
    process.exit(1);
}

// ---------- 3. 注册触发器 ----------
console.log('\n[3] 注册触发器：auth.users 插入 → profiles 自动建档');
const users = {
    alice: '11111111-1111-1111-1111-111111111111',
    bob: '22222222-2222-2222-2222-222222222222',
    carol: '33333333-3333-3333-3333-333333333333',
    dave: '44444444-4444-4444-4444-444444444444',
    admin: '55555555-5555-5555-5555-555555555555',
};
for (const [name, id] of Object.entries(users)) {
    await db.query(
        `insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3::jsonb)`,
        [id, name + '@players.wfls-tt-2027.invalid',
         JSON.stringify({ username: name, display_name: name === 'admin' ? '组委会' : name })]
    );
}
const prof = await db.query(`select username, display_name, is_admin from public.profiles order by username`);
ok('5 个账号全部自动建档', prof.rows.length === 5, 'got ' + prof.rows.length);
ok('is_admin 默认 false（无越权）', prof.rows.filter(r => r.is_admin).length === 0);

// 把 admin 标记为管理员（真实环境由你在 SQL Editor 手动执行）
await db.exec(`update public.profiles set is_admin = true where username = 'admin'`);

// ---------- 4. RLS 是否真的拦住直写 ----------
console.log('\n[4] RLS：anon 直接读写表应当被拦');
async function asUser(uid) {
    await db.exec(`reset role; set request.jwt.claim.sub = '${uid}'; set role authenticated;`);
}
async function asAnon() {
    await db.exec(`reset role; set request.jwt.claim.sub = ''; set role anon;`);
}
async function asRoot() {
    await db.exec(`reset role; reset request.jwt.claim.sub;`);
}

let directWriteBlocked = false;
try {
    await asUser(users.alice);
    await db.exec(`insert into public.entries (user_id, event, real_name, grade, class_name)
                   values ('${users.alice}', 'singles', '爱丽丝', '高二', '高二1班')`);
} catch (e) {
    directWriteBlocked = /row-level security|permission denied|violates/i.test(String(e.message));
}
ok('绕过函数直接 insert entries 被拒（RLS 生效）', directWriteBlocked);
await asRoot();

// ---------- 5. 报名主流程 ----------
console.log('\n[5] 报名主流程（enroll_singles）');
await asUser(users.alice);
let r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班') as r`);
ok('alice 单打报名成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班') as r`);
ok('重复报名被拒（already_enrolled）', r.rows[0].r.code === 'already_enrolled', JSON.stringify(r.rows[0].r));

await asUser(users.bob);
r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班') as r`);
ok('对外版同名同班被拒（duplicate_name）', r.rows[0].r.code === 'duplicate_name', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.enroll_singles('鲍勃','高二','高二2班') as r`);
ok('bob 报名成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

await asRoot();

// ---------- 6. 建队 / 邀请码 / 满员 / 移除 ----------
console.log('\n[6] 组队流程（create_team / join_team / complete_team_entry）');
await asUser(users.alice);
r = await db.query(`select public.create_team('高二1班一队') as r`);
const team = r.rows[0].r;
ok('alice 建队成功', team.ok === true, JSON.stringify(team));
ok('邀请码为 6 位', typeof team.invite_code === 'string' && team.invite_code.length === 6, team.invite_code);

r = await db.query(`select public.account_mode() as m`);
ok('account_mode = public', r.rows[0].m === 'public');

// 队长入队需要先报名自己的队伍（前端流程：建队后 complete_team_entry）
r = await db.query(`select public.complete_team_entry($1,'爱丽丝','高二','高二1班') as r`, [team.team_id]);
ok('队长入队成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

for (const [name, uid, real] of [['bob', users.bob, '鲍勃'], ['carol', users.carol, '卡罗尔'], ['dave', users.dave, '戴夫']]) {
    await asUser(uid);
    const j = await db.query(`select public.join_team($1) as r`, [team.invite_code]);
    if (!j.rows[0].r.ok) { ok(name + ' join_team', false, JSON.stringify(j.rows[0].r)); continue; }
    const c = await db.query(`select public.complete_team_entry($1,$2,'高二','高二3班') as r`, [team.team_id, real]);
    ok(name + ' 入队', c.rows[0].r.ok === true, JSON.stringify(c.rows[0].r));
}

// 第 5 人应当被拒
await asRoot();
await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,$2,$3::jsonb)`,
    ['66666666-6666-6666-6666-666666666666', 'eve@players.wfls-tt-2027.invalid', JSON.stringify({ username: 'eve', display_name: '夏娃' })]);
await asUser('66666666-6666-6666-6666-666666666666');
r = await db.query(`select public.join_team($1) as r`, [team.invite_code]);
ok('第 5 人被拒（team_full）', r.rows[0].r.code === 'team_full', JSON.stringify(r.rows[0].r));

// 队长移除成员
await asUser(users.alice);
await asRoot();
const bobEntry = await db.query(`select id from public.entries where user_id=$1 and event='team' and status='confirmed'`, [users.bob]);
await asUser(users.alice);
r = await db.query(`select public.remove_member($1) as r`, [bobEntry.rows[0].id]);
ok('队长移除队员成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

// 非队长不能移除别人
await asUser(users.carol);
const daveEntry = await db.query(`select id from public.entries where user_id=$1 and event='team' and status='confirmed'`, [users.dave]);
r = await db.query(`select public.remove_member($1) as r`, [daveEntry.rows[0].id]);
ok('非队长移除被拒（not_captain）', r.rows[0].r.code === 'not_captain', JSON.stringify(r.rows[0].r));

// ---------- 7. 组委会代报 ----------
console.log('\n[7] 组委会代报（committee_add_entry / terminate）');
await asUser(users.admin);
r = await db.query(`select public.am_i_admin() as r`);
ok('admin 被识别为管理员', r.rows[0].r.is_admin === true, JSON.stringify(r.rows[0].r));
r = await db.query(`select public.committee_add_entry('singles','代报名','高一','高一3班') as r`);
ok('管理员代报成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

await asUser(users.bob);
r = await db.query(`select public.committee_add_entry('singles','别人','高一','高一4班') as r`);
ok('普通账号代报被拒（not_admin）', r.rows[0].r.code === 'not_admin', JSON.stringify(r.rows[0].r));

// ---------- 8. 提权尝试：调用方能否改自己的 is_admin ----------
console.log('\n[8] 提权测试');
let escalated = false;
try {
    await asUser(users.bob);
    await db.exec(`update public.profiles set is_admin = true where id = '${users.bob}'`);
    const chk = await db.query(`select is_admin from public.profiles where id=$1`, [users.bob]);
    escalated = chk.rows[0].is_admin === true;
} catch (e) {
    escalated = false;
}
ok('普通账号不能把自己改成管理员', !escalated);
await asRoot();

// ---------- 9. 只读可见性 ----------
console.log('\n[9] anon 只读可见性（报名表需要公开读）');
await asAnon();
let vis = await db.query(`select count(*)::int as n from public.entries where status='confirmed'`);
ok('anon 能读报名表', vis.rows[0].n > 0, 'n=' + vis.rows[0].n);
let teamsVis = await db.query(`select count(*)::int as n from public.teams`);
ok('anon 能读队伍列表', teamsVis.rows[0].n > 0, 'n=' + teamsVis.rows[0].n);
await asRoot();

// ---------- 10. beta 模式（一人多号） ----------
console.log('\n[10] 内测模式：account_mode = beta 放开同名同班');
await db.exec(`update public.config set value = '"beta"'::jsonb where key = 'account_mode'`);
await asUser(users.carol);
r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班') as r`);
ok('beta 模式下同名同班放行', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
await asRoot();
await db.exec(`update public.config set value = '"public"'::jsonb where key = 'account_mode'`);

console.log('\n' + (fails ? red(fails + ' 项失败') : green('全部通过')));
await db.close();
await new Promise(r => setTimeout(r, 200));
process.exitCode = fails ? 1 : 0;
