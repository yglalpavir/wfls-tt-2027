/* ========================================
   auth.js - 账号与会话（Supabase Auth）

   * 未配置 SUPABASE_URL / ANON_KEY 时进入「只读模式」：不抛错，报名页显示组委会代报入口。
   * Supabase Auth 只认 email，因此用户名被映射成 <username>@players.wfls-tt-2027.invalid；
     用户可选填真实邮箱用于找回密码（存进 auth 用户，不展示给任何人）。
   * 会话保存在 localStorage（Supabase 默认行为），跨页面共享。
   ======================================== */

const TT_AUTH = (function () {
    const EMAIL_DOMAIN = 'players.wfls-tt-2027.invalid';
    const SESSION_KEY = 'wfls-tt-2027-session';
    let client = null;
    let session = null;

    function cfg() { return siteConfig(); }

    function usernameToEmail(username) {
        return String(username || '').trim().toLowerCase() + '@' + EMAIL_DOMAIN;
    }

    function ready() { return supabaseReady(); }

    /** 懒加载 Supabase SDK（CDN 全局 supabase）
     *  版本要求 ≥2.7x：新项目签发的 `sb_publishable_...` 新格式 key 只有新 SDK 认，
     *  旧版（如 2.45）会把新 key 当 JWT 解析而失败。 */
    function ensureSdk() {
        return new Promise((resolve, reject) => {
            if (window.supabase && window.supabase.createClient) return resolve(window.supabase);
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.min.js';
            s.crossOrigin = 'anonymous';
            s.onload = () => resolve(window.supabase);
            s.onerror = () => reject(new Error('sdk'));
            document.head.appendChild(s);
        });
    }

    async function getClient() {
        if (client) return client;
        if (!ready()) return null;
        await ensureSdk();
        const c = cfg();
        client = window.supabase.createClient(c.SUPABASE_URL, c.SUPABASE_ANON_KEY, {
            auth: { persistSession: true, autoRefreshToken: true, storageKey: SESSION_KEY }
        });
        return client;
    }

    function cacheSession(s) {
        session = s || null;
        if (s && s.user) {
            const meta = s.user.user_metadata || {};
            session = {
                id: s.user.id,
                email: s.user.email || '',
                username: meta.username || '',
                name: meta.display_name || meta.username || '',
                isAdmin: !!meta.is_admin
            };
        } else {
            session = null;
        }
        safeStorage.setJSON(SESSION_KEY + '-profile', session);
        if (typeof setNavAccount === 'function') setNavAccount(session);
        return session;
    }

    function getSession() {
        if (session) return session;
        const cached = safeStorage.getJSON(SESSION_KEY + '-profile');
        return cached || null;
    }

    async function restore() {
        if (!ready()) return null;
        try {
            const c = await getClient();
            const { data } = await c.auth.getSession();
            return cacheSession(data && data.session);
        } catch (e) {
            return null;
        }
    }

    async function register(username, password, displayName, realEmail) {
        const c = await getClient();
        if (!c) return { ok: false, code: 'offline' };
        const uname = String(username || '').trim();
        if (!/^[A-Za-z0-9_\u4e00-\u9fa5]{2,24}$/.test(uname)) {
            return { ok: false, code: 'bad_username' };
        }
        if (String(password || '').length < 8) return { ok: false, code: 'weak_password' };

        // 用户名 → 合成邮箱；用户填了真实邮箱时作为备用联系方式写进 metadata
        const email = usernameToEmail(uname);
        const { data, error } = await c.auth.signUp({
            email,
            password,
            options: {
                data: {
                    username: uname,
                    display_name: String(displayName || uname).trim(),
                    contact_email: String(realEmail || '').trim()
                }
            }
        });
        if (error) return { ok: false, code: 'signup_failed', message: error.message };
        // 若项目开启了邮箱确认，signUp 后没有 session
        if (data && data.session) cacheSession(data.session);
        return { ok: true, needConfirm: !(data && data.session) };
    }

    async function login(username, password) {
        const c = await getClient();
        if (!c) return { ok: false, code: 'offline' };
        const { data, error } = await c.auth.signInWithPassword({
            email: usernameToEmail(username),
            password: String(password || '')
        });
        if (error) {
            // 合成邮箱收不到确认信：项目若开着「Confirm email」，注册后永远登录不上。
            // 这种情况必须给出准确原因，否则用户只会看到「用户名或密码不正确」而反复重试。
            if (/email not confirmed/i.test(error.message || '')) {
                return { ok: false, code: 'email_not_confirmed' };
            }
            return { ok: false, code: 'login_failed' };
        }
        cacheSession(data.session);
        return { ok: true, session: getSession() };
    }

    async function logout() {
        try {
            const c = await getClient();
            if (c) await c.auth.signOut();
        } catch (e) { /* 忽略 */ }
        safeStorage.remove(SESSION_KEY + '-profile');
        cacheSession(null);
        return { ok: true };
    }

    /** 调用 security definer 函数；返回 { ok, code, ... } */
    async function rpc(name, params) {
        const c = await getClient();
        if (!c) return { ok: false, code: 'offline' };
        try {
            const { data, error } = await c.rpc(name, params || {});
            if (error) return { ok: false, code: 'rpc_failed' };
            return data || { ok: false, code: 'empty' };
        } catch (e) {
            return { ok: false, code: 'network' };
        }
    }

    async function fetchEntries() {
        const c = await getClient();
        if (!c) return null;
        try {
            const { data, error } = await c
                .from('entries')
                .select('id,user_id,source,event,real_name,grade,class_name,team_id,status,created_at')
                .eq('status', 'confirmed')
                .order('created_at', { ascending: true });
            if (error) return null;
            return data || [];
        } catch (e) {
            return null;
        }
    }

    async function fetchTeams() {
        const c = await getClient();
        if (!c) return null;
        try {
            const { data, error } = await c
                .from('teams')
                .select('id,name,captain_id,invite_code,status,created_at')
                .neq('status', 'dissolved');
            if (error) return null;
            return data || [];
        } catch (e) {
            return null;
        }
    }

    return {
        ready, getSession, restore, register, login, logout, rpc,
        fetchEntries, fetchTeams, usernameToEmail,
        isEnrollOpen() {
            const t = TT.state && TT.state.tournament;
            if (!t || !t.enroll) return true;
            const today = todayStr();
            return today >= t.enroll.open && today <= t.enroll.close;
        }
    };
})();

window.TT_AUTH = TT_AUTH;
