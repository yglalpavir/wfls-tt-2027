// 验证控制台对每一类届次的开关操作（含 test 这种非纯数字 id）都可用
// 用法：node tools/test_season_switch.mjs
// 背景：admin_upsert_season 曾一律要求 4–8 位纯数字 id，
//       导致控制台里对「测试赛季」开关报名 / 封存直接返回 bad_season。
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';

const db = await new PGlite({ extensions: { pgcrypto } });
const green = s => '\x1b[32m' + s + '\x1b[0m';
const red = s => '\x1b[31m' + s + '\x1b[0m';
let fails = 0;
const ok = (n, c, x) => {
    if (c) console.log(green('  PASS ') + n);
    else { fails++; console.log(red('  FAIL ') + n + (x ? '  ' + x : '')); }
};

await db.exec(`
    create schema if not exists auth;
    create table if not exists auth.users (
        id uuid primary key default gen_random_uuid(),
        email text unique,
        raw_user_meta_data jsonb default '{}'::jsonb,
        created_at timestamptz default now()
    );
    create or replace function auth.uid() returns uuid
    language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon; create role authenticated; create role service_role;
    grant usage on schema auth to anon, authenticated, service_role;
    grant usage on schema public to anon, authenticated, service_role;
`);
await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));

await db.query(`insert into auth.users (id, email, raw_user_meta_data) values
    ('11111111-1111-1111-1111-111111111111','a@x.invalid','{"username":"admin","display_name":"组委会"}'::jsonb)`);
await db.exec(`update public.profiles set is_admin = true where username='admin'`);
await db.exec(`set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111'; set role authenticated;`);

console.log('\n[1] 控制台对 test 届次「关闭报名」');
// 控制台走的正是这条路径：把当前值取出来，翻转 is_open 后整行 upsert
let r = await db.query(`select public.admin_upsert_season(
    'test','测试赛季','2026-01-01','2099-12-31', false, true, false, null) as r`);
ok('toggle-open(test) 成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
ok('test 的 is_open 确实变成 false',
    (await db.query(`select is_open from public.seasons where id='test'`)).rows[0].is_open === false);

console.log('\n[2] 控制台对 test 届次「封存」');
r = await db.query(`select public.admin_upsert_season(
    'test','测试赛季','2026-01-01','2099-12-31', false, true, true, null) as r`);
ok('toggle-archive(test) 成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

console.log('\n[3] 控制台对 2026 届次封存 / 解封');
r = await db.query(`select public.admin_upsert_season(
    '2026','2026 届校锦标赛','2026-03-02','2026-03-13', false, false, true, '已归档') as r`);
ok('2026 封存成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));
r = await db.query(`select public.admin_upsert_season(
    '2026','2026 届校锦标赛','2026-03-02','2026-03-13', false, false, false, '已归档') as r`);
ok('2026 解封成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

console.log('\n[4] 建新届次仍要挡住明显错误的编号');
r = await db.query(`select public.admin_upsert_season('20','短 id') as r`);
ok('两位数被拒（bad_season）', r.rows[0].r.code === 'bad_season', JSON.stringify(r.rows[0].r));
r = await db.query(`select public.admin_upsert_season('abcd','乱码') as r`);
ok('纯字母被拒（bad_season）', r.rows[0].r.code === 'bad_season', JSON.stringify(r.rows[0].r));

console.log('\n[5] 清空测试赛季仍然可用');
r = await db.query(`select public.admin_clear_season('test') as r`);
ok('admin_clear_season(test) 成功', r.rows[0].r.ok === true, JSON.stringify(r.rows[0].r));

console.log('\n' + (fails ? red(fails + ' 项失败') : green('届次开关全部可用')));
await db.close();
process.exitCode = fails ? 1 : 0;
