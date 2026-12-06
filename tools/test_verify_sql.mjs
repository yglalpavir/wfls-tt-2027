// 验证 supabase/verify.sql 与 bootstrap.sql 里的自检 SQL 在「空库 / 建好表」两种状态下都能跑
// 用法：node tools/test_verify_sql.mjs
// 重点：空库上必须返回 MISSING 而不是整条报错——PostgreSQL 在解析阶段就要求引用的表存在，
//       CASE 分支保护不了子查询，所以 verify.sql 用了 pg_temp 里的动态 SQL 助手。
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

// 从 bootstrap.sql 里把第 3 段的 select 拿出来（以 "select '赛季表'" 开头到文件末尾）
const raw = readFileSync(new URL('../supabase/bootstrap.sql', import.meta.url), 'utf8');
const marker = "select '赛季表'";
const idx = raw.indexOf(marker);
if (idx < 0) { console.log(red('bootstrap.sql 里找不到自检 SQL')); process.exit(1); }
const checkSql = raw.slice(idx);

console.log('\n[1] 空库上跑自检：应当报 MISSING，而不是报错（这是最关键的一条）');
let before;
try {
    before = await db.query(checkSql);
    ok('自检 SQL 在空库上可执行', true);
} catch (e) {
    ok('自检 SQL 在空库上可执行', false, String(e.message).split('\n')[0]);
    await db.close();
    process.exit(1);
}
const beforeMap = Object.fromEntries(before.rows.map(r => [r['检查项'], r['状态']]));
console.log('      ', JSON.stringify(beforeMap));
ok('空库上赛季表为 MISSING', beforeMap['赛季表'] === 'MISSING');
ok('空库上届次字段为 MISSING', beforeMap['届次字段'] === 'MISSING');
ok('空库上带赛季的函数为 MISSING', beforeMap['带赛季的函数'] === 'MISSING');

console.log('\n[2] 跑完 schema.sql 之后，自检应全绿');
await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
const after = await db.query(checkSql);
const afterMap = Object.fromEntries(after.rows.map(r => [r['检查项'], r['状态']]));
console.log('      ', JSON.stringify(afterMap));
ok('赛季表 OK', afterMap['赛季表'] === 'OK');
ok('名单表 OK', afterMap['名单表'] === 'OK');
ok('账号表 OK', afterMap['账号表'] === 'OK');
ok('届次字段 OK', afterMap['届次字段'] === 'OK');
ok('带赛季的函数 OK', afterMap['带赛季的函数'] === 'OK');

console.log('\n[3] verify.sql 在空库上也必须能跑（它是官方自检脚本）');
const verifySql = readFileSync(new URL('../supabase/verify.sql', import.meta.url), 'utf8');
const fresh = new PGlite({ extensions: { pgcrypto } });
await fresh.exec(`
    create schema if not exists auth;
    create or replace function auth.uid() returns uuid
    language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon; create role authenticated; create role service_role;
    grant usage on schema public to anon, authenticated, service_role;
`);
try {
    // verify.sql 现在是「建自检工具函数 + 一条大查询」两段，要用 exec（SQL Editor 也是这样执行）
    const res = await fresh.exec(verifySql);
    const rows = res[res.length - 1].rows;
    ok('verify.sql 在空库上可执行', true);
    ok('verify.sql 空库上全部返回 MISSING', rows.length > 0 && rows.every(r => r['状态'] === 'MISSING'),
        JSON.stringify(rows.filter(r => r['状态'] !== 'MISSING').map(r => r['对象'] + '=' + r['状态'])));
} catch (e) {
    ok('verify.sql 在空库上可执行', false, String(e.message).split('\n')[0]);
}
await fresh.close();

console.log('\n[4] 三个届次都已播种，且 2026 是归档态');
const seeded = await db.query(`select id, is_open, is_test, is_archived from public.seasons order by id`);
const byId = Object.fromEntries(seeded.rows.map(r => [r.id, r]));
ok('2027 存在且报名尚未开放', byId['2027'] && byId['2027'].is_open === false);
ok('2026 存在且已归档', byId['2026'] && byId['2026'].is_archived === true && byId['2026'].is_open === false);
ok('test 存在且标记为测试', byId['test'] && byId['test'].is_test === true);

console.log('\n[5] 重跑 schema.sql 不会覆盖组委会改过的开关');
await db.exec(`update public.seasons set is_open = false where id = '2027'`);
await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
const afterRerun = (await db.query(`select is_open from public.seasons where id='2027'`)).rows[0];
ok('重跑后 2027 的 is_open 仍是 false（没被种子覆盖）', afterRerun.is_open === false);

console.log('\n' + (fails ? red(fails + ' 项失败') : green('bootstrap.sql 自检全部符合预期')));
await db.close();
process.exitCode = fails ? 1 : 0;
