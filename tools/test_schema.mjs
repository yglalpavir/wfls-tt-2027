// 用真实 Postgres（PGlite / WASM）跑 supabase/schema.sql，并模拟 RLS 下的账号流程
// 用法：node tools/test_schema.mjs
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';

const db = await new PGlite({ extensions: { pgcrypto } });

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
        encrypted_password text,
        last_sign_in_at timestamptz default now(),
        created_at timestamptz default now()
    );
    create table if not exists auth.sessions (
        id uuid primary key default gen_random_uuid(),
        user_id uuid,
        created_at timestamptz default now()
    );
    create table if not exists auth.refresh_tokens (
        id bigserial primary key,
        user_id text,
        created_at timestamptz default now()
    );
    create or replace function auth.uid() returns uuid
    language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon;
    create role authenticated;
    create role service_role;
    grant usage on schema auth to anon, authenticated, service_role;
    grant usage on schema extensions to anon, authenticated, service_role;
    grant select on auth.users to authenticated;
    grant all on auth.sessions, auth.refresh_tokens to anon, authenticated, service_role;
    grant all on sequence auth.refresh_tokens_id_seq to anon, authenticated, service_role;
    grant usage on schema public to anon, authenticated, service_role;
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

// 重复执行必须是安全的（组委会在 SQL Editor 里重跑一次不会炸）
let rerunOk = true, rerunErr = '';
try {
    await db.exec(sql);
} catch (e) {
    rerunOk = false;
    rerunErr = String(e.message || e).split('\n').slice(0, 3).join(' | ');
}
ok('schema.sql 重复执行安全（幂等）', rerunOk, rerunErr);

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
// 2027 的种子是「未开始」；要测报名流程，先像组委会在控制台里那样打开它
await db.exec(`update public.seasons set is_open = true where id = '2027'`);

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
ok('报名落在当前赛季（2027）', r.rows[0].r.season === '2027', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班') as r`);
ok('重复报名被拒（already_enrolled）', r.rows[0].r.code === 'already_enrolled', JSON.stringify(r.rows[0].r));

await asUser(users.bob);
r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班') as r`);
ok('对外版同名同班被拒（duplicate_name）', r.rows[0].r.code === 'duplicate_name', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.enroll_singles('鲍勃','高二','高二2班') as r`);
ok('bob 报名成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

// 显式传赛季：一个人可以同时报测试赛季，互不影响
r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班', null, '2099') as r`);
ok('显式赛季报名成功（2099 测试赛季）', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班', null, '2099') as r`);
ok('同一赛季内仍视为重复报名', r.rows[0].r.code === 'already_enrolled', JSON.stringify(r.rows[0].r));

await asRoot();

// ---------- 6. 建队 / 邀请码 / 满员 / 移除 ----------
console.log('\n[6] 组队流程（create_team / join_team / complete_team_entry）');
await asUser(users.alice);
r = await db.query(`select public.create_team('空信息队') as r`);
ok('建队缺少队长信息被拒（incomplete）', r.rows[0].r.code === 'incomplete', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.create_team('高二1班一队', null, '爱丽丝','高二','高二1班') as r`);
const team = r.rows[0].r;
ok('alice 建队成功', team.ok === true, JSON.stringify(team));
ok('邀请码为 6 位', typeof team.invite_code === 'string' && team.invite_code.length === 6, team.invite_code);
ok('建队返回队长报名 id', typeof team.entry_id === 'string' && team.entry_id.length > 0, team.entry_id);

r = await db.query(`select public.account_mode() as m`);
ok('account_mode = public', r.rows[0].m === 'public');

// 队长本人必须已经在这支队里，页面才能显示「我的队伍」
const captainRows = await db.query(`select count(*)::int as n from public.entries
    where team_id=$1 and status='confirmed'`, [team.team_id]);
ok('建队后队长自动入队（队内 1 人）', captainRows.rows[0].n === 1);

r = await db.query(`select public.complete_team_entry($1,'爱丽丝','高二','高二1班') as r`, [team.team_id]);
ok('队长重复入队被拒（already_in_team）', r.rows[0].r.code === 'already_in_team', JSON.stringify(r.rows[0].r));

// 对外版：同名同班不能再用第二个账号报团体
await asUser(users.bob);
r = await db.query(`select public.create_team('高二1班二队', null, '爱丽丝','高二','高二1班') as r`);
ok('对外版建队重复身份被拒（duplicate_name）', r.rows[0].r.code === 'duplicate_name', JSON.stringify(r.rows[0].r));

for (const [name, uid, real] of [['bob', users.bob, '鲍勃'], ['carol', users.carol, '卡罗尔'], ['dave', users.dave, '戴夫']]) {
    await asUser(uid);
    const j = await db.query(`select public.join_team($1) as r`, [team.invite_code]);
    if (!j.rows[0].r.ok) { ok(name + ' join_team', false, JSON.stringify(j.rows[0].r)); continue; }
    if (name === 'bob') {
        const dup = await db.query(`select public.complete_team_entry($1,'爱丽丝','高二','高二1班') as r`, [team.team_id]);
        ok('入队时重复身份被拒（duplicate_name）', dup.rows[0].r.code === 'duplicate_name', JSON.stringify(dup.rows[0].r));
    }
    const c = await db.query(`select public.complete_team_entry($1,$2,'高二','高二3班') as r`, [team.team_id, real]);
    ok(name + ' 入队', c.rows[0].r.ok === true, JSON.stringify(c.rows[0].r));
}

// 别的赛季用同一个邀请码进不来
await asRoot();
await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,$2,$3::jsonb)`,
    ['66666666-6666-6666-6666-666666666666', 'eve@players.wfls-tt-2027.invalid', JSON.stringify({ username: 'eve', display_name: '夏娃' })]);
await asUser('66666666-6666-6666-6666-666666666666');
r = await db.query(`select public.join_team($1, '2099') as r`, [team.invite_code]);
ok('邀请码跨赛季不可用（team_not_found）', r.rows[0].r.code === 'team_not_found', JSON.stringify(r.rows[0].r));

// 第 5 人应当被拒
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
r = await db.query(`select public.committee_add_entry('bogus','代报名二','高一','高一3班') as r`);
ok('非法项目被拒（bad_event）', r.rows[0].r.code === 'bad_event', JSON.stringify(r.rows[0].r));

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

let rpcEscalated = false;
try {
    await asUser(users.bob);
    const res = await db.query(`select public.admin_set_admin($1, true) as r`, [users.bob]);
    ok('普通账号调 admin_set_admin 被拒（not_admin）', res.rows[0].r.code === 'not_admin', JSON.stringify(res.rows[0].r));
    const chk = await db.query(`select is_admin from public.profiles where id=$1`, [users.bob]);
    rpcEscalated = chk.rows[0].is_admin === true;
} catch (e) {
    rpcEscalated = false;
}
ok('普通账号无法通过 admin_set_admin 提权', !rpcEscalated);

const listBlocked = await db.query(`select public.admin_list_users() as r`);
ok('普通账号读不到账号列表', listBlocked.rows[0].r.code === 'not_admin', JSON.stringify(listBlocked.rows[0].r));
await asRoot();

// ---------- 9. 只读可见性 ----------
console.log('\n[9] anon 只读可见性（报名表需要公开读）');
await asAnon();
let vis = await db.query(`select count(*)::int as n from public.entries where status='confirmed'`);
ok('anon 能读报名表', vis.rows[0].n > 0, 'n=' + vis.rows[0].n);
let teamsVis = await db.query(`select count(*)::int as n from public.teams`);
ok('anon 能读队伍列表', teamsVis.rows[0].n > 0, 'n=' + teamsVis.rows[0].n);
let seasonVis = await db.query(`select count(*)::int as n from public.seasons`);
ok('anon 能读赛季表', seasonVis.rows[0].n > 0, 'n=' + seasonVis.rows[0].n);
let seasonWrite = false;
try {
    await db.exec(`insert into public.seasons(id, name) values ('1', 'x')`);
    seasonWrite = true;
} catch (e) { seasonWrite = false; }
ok('anon 不能写赛季表', !seasonWrite);
await asRoot();

// ---------- 10. beta 模式（一人多号） ----------
console.log('\n[10] 内测模式：account_mode = beta 放开同名同班');
await db.exec(`update public.config set value = '"beta"'::jsonb where key = 'account_mode'`);
await asUser(users.carol);
r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班') as r`);
ok('beta 模式下同名同班放行', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
await asRoot();
await db.exec(`update public.config set value = '"public"'::jsonb where key = 'account_mode'`);

// ---------- 11. 赛季管理 ----------
console.log('\n[11] 赛季管理（控制台建测试赛季 / 封存 / 清空）');
await asUser(users.admin);
r = await db.query(`select public.admin_upsert_season('2099','测试赛季','2026-01-01','2026-12-31',true,true,false,'自动化测试用') as r`);
ok('管理员新建测试赛季', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

r = await db.query(`select public.admin_upsert_season('20','短 id') as r`);
ok('非法赛季 id 被拒（bad_season）', r.rows[0].r.code === 'bad_season', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.admin_upsert_season('2098','窗口错乱','2026-05-01','2026-01-01',true,true,false) as r`);
ok('报名窗口倒置被拒（bad_window）', r.rows[0].r.code === 'bad_window', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.admin_upsert_season('2097','空窗口', null, null, true, true, false) as r`);
ok('不填日期也能建赛季', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
await db.query(`select public.admin_clear_season('2097')`);

r = await db.query(`select public.admin_list_seasons() as r`);
const seasonRows = r.rows[0].r.seasons || [];
const testSeason = seasonRows.find(x => x.id === '2099');
ok('赛季列表含 2099 与统计', !!testSeason && typeof testSeason.entries === 'number', JSON.stringify(testSeason));
ok('2099 被标记为测试赛季', !!testSeason && testSeason.is_test === true);

r = await db.query(`select public.admin_set_active_season('2099') as r`);
ok('切换当前赛季成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
ok('active_season 已更新', (await db.query(`select public.active_season() as s`)).rows[0].s === '2099');

r = await db.query(`select public.admin_set_active_season('0000') as r`);
ok('切到不存在的赛季被拒（bad_season）', r.rows[0].r.code === 'bad_season', JSON.stringify(r.rows[0].r));
await db.query(`select public.admin_set_active_season('2027')`);

// 封存后只读
await db.query(`select public.admin_upsert_season('2099','测试赛季','2026-01-01','2026-12-31',true,true,true,'已封存')`);
await asUser(users.alice);
r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班', null, '2099') as r`);
ok('封存赛季不能再报名（season_closed）', r.rows[0].r.code === 'season_closed', JSON.stringify(r.rows[0].r));

// 关掉报名窗口
await asUser(users.admin);
await db.query(`select public.admin_upsert_season('2099','测试赛季','2026-01-01','2026-12-31',false,true,false,'窗口关闭')`);
await asUser(users.alice);
r = await db.query(`select public.enroll_singles('爱丽丝','高二','高二1班', null, '2099') as r`);
ok('报名窗口关闭时不能报名（enroll_closed）', r.rows[0].r.code === 'enroll_closed', JSON.stringify(r.rows[0].r));

// 清空只对测试赛季开放
await asUser(users.admin);
const before = (await db.query(`select count(*)::int as n from public.entries where season='2099'`)).rows[0].n;
r = await db.query(`select public.admin_clear_season('2099') as r`);
ok('清空测试赛季成功', r.rows[0].r.ok === true && r.rows[0].r.entries === before, JSON.stringify(r.rows[0].r));
ok('清空后 2099 没有报名', (await db.query(`select count(*)::int as n from public.entries where season='2099'`)).rows[0].n === 0);

r = await db.query(`select public.admin_clear_season('2027') as r`);
ok('拒绝清空正式赛季（not_test_season）', r.rows[0].r.code === 'not_test_season', JSON.stringify(r.rows[0].r));
ok('正式赛季报名仍在', (await db.query(`select count(*)::int as n from public.entries where season='2027'`)).rows[0].n > 0);

// ---------- 12. 管理员账号维护 ----------
console.log('\n[12] 管理员账号维护（admin_set_admin）');
r = await db.query(`select public.admin_set_admin($1, true) as r`, [users.bob]);
ok('把 bob 设为管理员', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
ok('bob 现在确实是管理员', (await db.query(`select is_admin from public.profiles where id=$1`, [users.bob])).rows[0].is_admin === true);

r = await db.query(`select public.admin_set_admin($1, false) as r`, [users.admin]);
ok('不能按掉自己（self_demote）', r.rows[0].r.code === 'self_demote', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.admin_set_admin($1, false) as r`, [users.bob]);
ok('撤销 bob 的管理员成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

r = await db.query(`select public.admin_list_users() as r`);
const adminUsers = r.rows[0].r.users || [];
ok('账号列表可用且只有 admin 是管理员',
    adminUsers.length === 6 && adminUsers.filter(u => u.is_admin).length === 1, 'n=' + adminUsers.length);
ok('账号列表带最近登录时间', adminUsers.every(u => Object.prototype.hasOwnProperty.call(u, 'last_sign_in_at')),
    JSON.stringify(adminUsers[0]));

// 本人改显示名
await asUser(users.alice);
r = await db.query(`select public.update_my_display_name('爱丽丝二号') as r`);
ok('本人修改显示名成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
ok('显示名已落库', (await db.query(`select display_name from public.profiles where id=$1`, [users.alice])).rows[0].display_name === '爱丽丝二号');

r = await db.query(`select public.update_my_display_name('   ') as r`);
ok('空显示名被拒（incomplete）', r.rows[0].r.code === 'incomplete', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.update_my_display_name('${'长'.repeat(25)}') as r`);
ok('过长的显示名被拒（incomplete）', r.rows[0].r.code === 'incomplete', JSON.stringify(r.rows[0].r));

// 普通账号不能改别人
await asUser(users.bob);
r = await db.query(`select public.admin_update_user($1, '被改名') as r`, [users.alice]);
ok('普通账号改他人显示名被拒（not_admin）', r.rows[0].r.code === 'not_admin', JSON.stringify(r.rows[0].r));

// 管理员可以改任意账号的显示名
await asUser(users.admin);
r = await db.query(`select public.admin_update_user($1, '爱丽丝') as r`, [users.alice]);
ok('管理员修改他人显示名成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
ok('管理员改名已落库', (await db.query(`select display_name from public.profiles where id=$1`, [users.alice])).rows[0].display_name === '爱丽丝');

r = await db.query(`select public.admin_update_user($1, '谁') as r`, ['99999999-9999-9999-9999-999999999999']);
ok('改不存在的账号被拒（not_found）', r.rows[0].r.code === 'not_found', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.admin_update_user($1, '') as r`, [users.alice]);
ok('管理员提交空显示名被拒（incomplete）', r.rows[0].r.code === 'incomplete', JSON.stringify(r.rows[0].r));

// 未登录调用
await asRoot();
r = await db.query(`select public.update_my_display_name('无名') as r`);
ok('未登录改显示名被拒（not_signed_in）', r.rows[0].r.code === 'not_signed_in', JSON.stringify(r.rows[0].r));
await asUser(users.admin);

// ---------- 13. 报名更正 / 恢复 / 队伍维护 ----------
console.log('\n[13] 名单更正与队伍维护');
const singled = await db.query(`select id from public.entries where user_id=$1 and event='singles' and season='2027' and status='confirmed'`, [users.alice]);
r = await db.query(`select public.committee_update_entry($1,'爱丽丝','高二','高二2班') as r`, [singled.rows[0].id]);
ok('管理员更正班级', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
ok('更正已落库', (await db.query(`select class_name from public.entries where id=$1`, [singled.rows[0].id])).rows[0].class_name === '高二2班');

r = await db.query(`select public.committee_withdraw($1) as r`, [singled.rows[0].id]);
ok('管理员移除报名', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
r = await db.query(`select public.committee_restore_entry($1) as r`, [singled.rows[0].id]);
ok('管理员恢复报名', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
ok('恢复后状态回到 confirmed', (await db.query(`select status from public.entries where id=$1`, [singled.rows[0].id])).rows[0].status === 'confirmed');

r = await db.query(`select public.committee_update_team($1, '高二1班一队改名') as r`, [team.team_id]);
ok('管理员给队伍改名', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

r = await db.query(`select public.admin_set_account_mode('beta') as r`);
ok('管理员切换内测模式', r.rows[0].r.ok === true && (await db.query(`select public.account_mode() as m`)).rows[0].m === 'beta');
r = await db.query(`select public.admin_set_account_mode('nope') as r`);
ok('非法模式被拒（bad_mode）', r.rows[0].r.code === 'bad_mode', JSON.stringify(r.rows[0].r));
await db.query(`select public.admin_set_account_mode('public')`);

r = await db.query(`select public.committee_update_team($1, null, 'dissolved') as r`, [team.team_id]);
ok('管理员解散队伍', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
ok('解散后队伍成员被撤回',
    (await db.query(`select count(*)::int as n from public.entries where team_id=$1 and status='confirmed'`, [team.team_id])).rows[0].n === 0);

// ---------- 14. 找回密码申请 / 管理员重置 ----------
console.log('\n[14] 找回密码申请与管理员重置');
await asAnon();
r = await db.query(`select public.request_password_reset('alice','QQ 12345','忘了密码') as r`);
ok('未登录也能提交找回申请', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
r = await db.query(`select public.request_password_reset('alice','QQ 12345','再交一次') as r`);
ok('10 分钟内重复提交被合并（duplicate）', r.rows[0].r.ok === true && r.rows[0].r.duplicate === true, JSON.stringify(r.rows[0].r));
r = await db.query(`select public.request_password_reset('alice','','') as r`);
ok('缺少联系方式被拒（bad_contact）', r.rows[0].r.code === 'bad_contact', JSON.stringify(r.rows[0].r));

await asUser(users.bob);
r = await db.query(`select public.admin_list_reset_requests() as r`);
ok('普通账号看不到找回申请（not_admin）', r.rows[0].r.code === 'not_admin', JSON.stringify(r.rows[0].r));

await asUser(users.admin);
r = await db.query(`select public.admin_list_reset_requests() as r`);
const reqList = r.rows[0].r.requests || [];
ok('管理员能看到待处理申请', reqList.length === 1 && reqList[0].status === 'pending', JSON.stringify(reqList));
ok('申请关联到 alice 的账号', reqList[0] && reqList[0].user_id === users.alice, JSON.stringify(reqList[0]));
const reqId = reqList[0] && reqList[0].id;

await db.query(`insert into auth.sessions(user_id) values ($1)`, [users.alice]);
await db.query(`insert into auth.refresh_tokens(user_id) values ($1)`, [users.alice]);

r = await db.query(`select public.admin_reset_password($1,'short',$2) as r`, [users.alice, reqId]);
ok('过短的临时密码被拒（weak_password）', r.rows[0].r.code === 'weak_password', JSON.stringify(r.rows[0].r));

r = await db.query(`select public.admin_reset_password($1,'TempPass123',$2) as r`, [users.alice, reqId]);
ok('管理员重置密码成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
const hashRow = (await db.query(`select encrypted_password from auth.users where id=$1`, [users.alice])).rows[0];
ok('密码已写成 bcrypt 哈希', !!hashRow.encrypted_password && hashRow.encrypted_password.startsWith('$2'),
    String(hashRow.encrypted_password).slice(0, 7));
ok('临时密码能通过 bcrypt 校验',
    (await db.query(`select extensions.crypt('TempPass123', $1) = $1 as ok`, [hashRow.encrypted_password])).rows[0].ok === true);
ok('重置后旧会话被清掉', (await db.query(`select count(*)::int as n from auth.sessions where user_id=$1`, [users.alice])).rows[0].n === 0);
ok('重置后旧刷新令牌被清掉', (await db.query(`select count(*)::int as n from auth.refresh_tokens where user_id=$1`, [users.alice])).rows[0].n === 0);
r = await db.query(`select public.admin_list_reset_requests() as r`);
ok('申请已随重置标记为 handled', r.rows[0].r.requests[0].status === 'handled', JSON.stringify(r.rows[0].r.requests[0]));

r = await db.query(`select public.admin_resolve_reset_request($1,'rejected') as r`, [reqId]);
ok('管理员可以改判为已拒绝', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
r = await db.query(`select public.admin_resolve_reset_request($1,'nope') as r`, [reqId]);
ok('非法处理状态被拒（bad_status）', r.rows[0].r.code === 'bad_status', JSON.stringify(r.rows[0].r));
r = await db.query(`select public.admin_sign_out_user($1) as r`, ['99999999-9999-9999-9999-999999999999']);
ok('强制下线不存在的账号被拒（not_found）', r.rows[0].r.code === 'not_found', JSON.stringify(r.rows[0].r));

await asRoot();

console.log('\n' + (fails ? red(fails + ' 项失败') : green('全部通过')));
await db.close();
await new Promise(r => setTimeout(r, 200));
process.exitCode = fails ? 1 : 0;
