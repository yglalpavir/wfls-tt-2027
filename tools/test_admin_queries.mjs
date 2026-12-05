// 验证 supabase/admin-queries.sql 里每条语句都能在真实 Postgres 上跑通
// 用法：node tools/_test_admin_queries.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const db = await new PGlite();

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
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`);

await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));

// 造点数据，让查询有东西可查
await db.query(`insert into auth.users (id,email,raw_user_meta_data) values
    ('11111111-1111-1111-1111-111111111111','a@x.invalid','{"username":"alice","display_name":"Alice"}'::jsonb)`);
await db.exec(`set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111'`);
await db.query(`select public.enroll_singles('张三','高二','高二1班')`);
await db.query(`select public.create_team('高二1班一队')`);
const t = (await db.query(`select id, invite_code from public.teams limit 1`)).rows[0];
await db.query(`select public.complete_team_entry($1,'张三','高二','高二1班')`, [t.id]);
await db.exec(`reset request.jwt.claim.sub`);

// 把 admin-queries.sql 按分号切成单条，逐条执行
const raw = readFileSync(new URL('../supabase/admin-queries.sql', import.meta.url), 'utf8');
const body = raw.replace(/^\s*--.*$/gm, '');            // 去掉整行注释
const stmts = body.split(/;\s*(?:\n|$)/).map(s => s.trim()).filter(Boolean);

let fails = 0;
for (const [i, sql] of stmts.entries()) {
    const preview = sql.replace(/\s+/g, ' ').slice(0, 72);
    try {
        await db.query(sql);
        console.log('\x1b[32m  PASS\x1b[0m ' + (i + 1) + '  ' + preview);
    } catch (e) {
        fails++;
        console.log('\x1b[31m  FAIL\x1b[0m ' + (i + 1) + '  ' + preview);
        console.log('        ' + String(e.message).split('\n')[0]);
    }
}
console.log('\n' + (fails ? '\x1b[31m' + fails + ' 条失败\x1b[0m' : '\x1b[32m全部 ' + stmts.length + ' 条可执行\x1b[0m'));
await db.close();
await new Promise(r => setTimeout(r, 150));
process.exitCode = fails ? 1 : 0;
