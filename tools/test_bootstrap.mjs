// 验证「跑完建表脚本 → 设置第一个管理员」这条首次接入流程
// 用法：node tools/test_bootstrap.mjs
// 重点：脚本跑完 seasons 表必须已经和 data/seasons.json 对齐（否则控制台里会少届次）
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

console.log('\n[1] 原样执行 schema.sql');
await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
ok('建表脚本执行成功', true);

console.log('\n[2] 跑完脚本后，seasons 表里有哪些届次');
const seeded = (await db.query(`select id from public.seasons order by id`)).rows.map(r => r.id);
console.log('      实际:', JSON.stringify(seeded));
const wantIds = JSON.parse(readFileSync(new URL('../data/seasons.json', import.meta.url), 'utf8')).seasons.map(s => s.id);
console.log('      前端清单:', JSON.stringify(wantIds));
ok('前端清单里的届次都在库里', wantIds.every(id => seeded.includes(id)),
    '缺少 ' + wantIds.filter(id => !seeded.includes(id)).join(','));

console.log('\n[3] 注册一个账号（模拟前端 signUp 的触发器建档）');
await db.query(`insert into auth.users (id, email, raw_user_meta_data) values
    ('11111111-1111-1111-1111-111111111111', 'admin@players.wfls-tt-2027.invalid',
     '{"username":"admin","display_name":"组委会"}'::jsonb)`);
const prof = (await db.query(`select username, display_name, is_admin from public.profiles where username='admin'`)).rows[0];
ok('profiles 自动建档', !!prof, JSON.stringify(prof));
ok('新账号默认不是管理员', prof && prof.is_admin === false);

console.log('\n[4] SQL Editor 里执行提权语句（无 JWT 上下文 = 运维操作）');
await db.exec(`reset request.jwt.claim.sub`);
try {
    await db.exec(`update public.profiles set is_admin = true where username = 'admin'`);
    ok('提权语句执行成功', true);
} catch (e) {
    ok('提权语句执行成功', false, String(e.message).split('\n')[0]);
}
const after = (await db.query(`select is_admin from public.profiles where username='admin'`)).rows[0];
ok('admin 已成为管理员', after && after.is_admin === true);

console.log('\n[5] 提权后：管理员能进控制台吗（am_i_admin）');
await db.exec(`set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111'; set role authenticated;`);
const r = await db.query(`select public.am_i_admin() as r`);
ok('am_i_admin 返回 true', r.rows[0].r.is_admin === true, JSON.stringify(r.rows[0].r));

const seasonsRes = await db.query(`select public.admin_list_seasons() as r`);
ok('admin_list_seasons 可读', seasonsRes.rows[0].r.ok === true, JSON.stringify(seasonsRes.rows[0].r).slice(0, 120));

console.log('\n[6] 反向确认：普通账号做同样的事会被拦住');
await db.exec(`reset role`);
await db.query(`insert into auth.users (id, email, raw_user_meta_data) values
    ('22222222-2222-2222-2222-222222222222', 'bob@players.wfls-tt-2027.invalid',
     '{"username":"bob","display_name":"bob"}'::jsonb)`);
await db.exec(`set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222'; set role authenticated;`);
let blocked = false;
try {
    await db.exec(`update public.profiles set is_admin = true where id = '22222222-2222-2222-2222-222222222222'`);
} catch (e) {
    blocked = /权限|policy|denied|42501/i.test(String(e.message));
}
ok('普通账号在 API 上下文里改不了 is_admin', blocked);
await db.exec(`reset role`);
ok('bob 仍然不是管理员',
    (await db.query(`select is_admin from public.profiles where username='bob'`)).rows[0].is_admin === false);

console.log('\n' + (fails ? red(fails + ' 项失败') : green('引导流程全部符合文档')));
await db.close();
process.exitCode = fails ? 1 : 0;
