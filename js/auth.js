/* ========================================
   auth.js - 账号与会话（Supabase Auth）

   * 未配置 SUPABASE_URL / ANON_KEY 时进入「只读模式」：不抛错，报名页显示组委会代报入口。
   * Supabase Auth 只认 email，因此用户名被映射成 <username>@players.wfls-tt-2027.invalid；
     用户可选填真实邮箱用于找回密码（存进 auth 用户，不展示给任何人）。
   * 会话保存在 localStorage（Supabase 默认行为），跨页面共享。
   * 赛季：所有写操作都把当前赛季（?season= 或 localStorage）传给数据库函数，
     默认赛季由 site-config 的 TT_SEASON 指定，数据库侧再兜一次 active_season。
   ======================================== */

const TT_AUTH = (function () {
    const EMAIL_DOMAIN = 'players.wfls-tt-2027.invalid';
    const SESSION_KEY = 'wfls-tt-2027-session';
    /* 旧版本直接拿用户名拼邮箱，中文名会被 Supabase 拒掉（invalid format），
       账号就永久注册不上。现在用户名只做「登录代号」，真正发给 Supabase 的邮箱
       一律由 emailLocalPart() 归一化成 ASCII。 */
    const USERNAME_RE = /^[\p{L}\p{N}_]{2,24}$/u;
    let client = null;
    let session = null;

    function cfg() { return siteConfig(); }

    /**
     * 用户名 → 邮箱本地部分。
     * 只保留 ASCII 字母数字与下划线；其余（中文、空格、点号、连字符）按码位
     * 转义成 `-<hex>-`，并在整体前加 `x` 前缀。
     *
     * 为什么用 `-` 做分隔符：用户名允许的字符集里没有 `-`，所以转义结果
     * 不可能和「纯 ASCII 用户名」撞车。早先写成 `u<hex>` 会出事——
     * `Li Ming` 和 `au20b` 都会变成同一个邮箱。
     *
     * 纯 ASCII 用户名保持原样（全小写），老账号仍然能登。
     */
    function emailLocalPart(username) {
        const raw = String(username == null ? '' : username).trim();
        if (!raw) return '';
        // 纯 ASCII 合法邮箱本地部分：原样保留（统一小写）
        if (/^[A-Za-z0-9_]{2,24}$/.test(raw)) return raw.toLowerCase();
        let out = 'x';
        for (const ch of raw) {
            if (/[A-Za-z0-9_]/.test(ch)) out += ch.toLowerCase();
            else out += '-' + ch.codePointAt(0).toString(16) + '-';
        }
        // 兜底：邮箱本地部分上限 64 个字符
        return out.slice(0, 64);
    }

    function usernameToEmail(username) {
        return emailLocalPart(username) + '@' + EMAIL_DOMAIN;
    }

    /** 与注册时的校验保持一致：任意语言字母 / 数字 / 下划线，2–24 个字符 */
    function isValidUsername(username) {
        return USERNAME_RE.test(String(username == null ? '' : username).trim());
    }

    function ready() { return supabaseReady(); }

    /** 懒加载 Supabase SDK（CDN 全局 supabase）
     *  版本要求 ≥2.7x：新项目签发的 `sb_publishable_...` 新格式 key 只有新 SDK 认，
     *  旧版（如 2.45）会把新 key 当 JWT 解析而失败。
     *  学校网络经常把 cdn.jsdelivr.net 掐掉，所以这里必须有超时与多源回退：
     *  失败时抛错，由调用方给出「网络不通」的可见提示，而不是让按钮一直卡在「登录中…」。 */
    const SDK_SOURCES = [
        'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.min.js',
        'https://unpkg.com/@supabase/supabase-js@2.120.0/dist/umd/supabase.min.js',
        'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js'
    ];
    const SDK_TIMEOUT_MS = 12000;
    let _sdkPromise = null;

    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            let done = false;
            const timer = setTimeout(() => {
                if (done) return;
                done = true;
                s.remove();
                reject(new Error('timeout'));
            }, SDK_TIMEOUT_MS);
            s.src = src;
            s.crossOrigin = 'anonymous';
            s.onload = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                if (window.supabase && window.supabase.createClient) resolve(window.supabase);
                else reject(new Error('bad_sdk'));
            };
            s.onerror = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                s.remove();
                reject(new Error('network'));
            };
            document.head.appendChild(s);
        });
    }

    function ensureSdk() {
        if (window.supabase && window.supabase.createClient) return Promise.resolve(window.supabase);
        // 并发调用（restore + login 同时发生）共用同一次加载，避免注入多个 <script>
        if (_sdkPromise) return _sdkPromise;
        _sdkPromise = (async () => {
            let lastErr = new Error('network');
            for (const src of SDK_SOURCES) {
                try {
                    return await loadScript(src);
                } catch (e) {
                    lastErr = e;
                }
            }
            _sdkPromise = null; // 允许下次重试
            throw lastErr;
        })();
        return _sdkPromise;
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
        const prev = session;      // 上一份档案（用来继承 isAdmin，别每次换页都闪一下）
        session = s || null;
        if (s && s.user) {
            const meta = s.user.user_metadata || {};
            // is_admin 的权威来源是 profiles 表（靠 am_i_admin 探测），auth 的 metadata 里没有它
            const inherited = (prev && prev.id === s.user.id) ? !!prev.isAdmin : false;
            session = {
                id: s.user.id,
                email: s.user.email || '',
                username: meta.username || '',
                name: meta.display_name || meta.username || '',
                isAdmin: inherited
            };
        } else {
            session = null;
        }
        safeStorage.setJSON(SESSION_KEY + '-profile', session);
        if (typeof setNavAccount === 'function') setNavAccount(session);
        return session;
    }

    /**
     * 记下「这个账号是不是管理员」。
     * profiles.is_admin 只在数据库里，auth 的 user_metadata 里没有它，
     * 所以登录后要靠一次 am_i_admin 探测才知道——管理台入口就是靠这个值放出来的。
     */
    function markAdmin(flag) {
        if (!session) return null;
        session.isAdmin = !!flag;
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
            if (!c) return null;
            const { data } = await c.auth.getSession();
            return cacheSession(data && data.session);
        } catch (e) {
            // 拉 SDK 失败时退回本地缓存的档案，至少导航上的登录态不会突然变成「未登录」
            return getSession();
        }
    }

    async function register(username, password, displayName, realEmail) {
        let c = null;
        try {
            c = await getClient();
        } catch (e) {
            return { ok: false, code: 'sdk_offline' };
        }
        if (!c) return { ok: false, code: 'offline' };
        const uname = String(username || '').trim();
        if (!isValidUsername(uname)) {
            return { ok: false, code: 'bad_username' };
        }
        if (String(password || '').length < 8) return { ok: false, code: 'weak_password' };
        const contact = String(realEmail || '').trim();
        if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
            return { ok: false, code: 'bad_email' };
        }

        // 用户名 → 合成邮箱；用户填了真实邮箱时作为备用联系方式写进 metadata
        const email = usernameToEmail(uname);
        let data, error;
        try {
            ({ data, error } = await c.auth.signUp({
                email,
                password,
                options: {
                    data: {
                        username: uname,
                        display_name: String(displayName || uname).trim(),
                        contact_email: contact
                    }
                }
            }));
        } catch (e) {
            return { ok: false, code: 'network' };
        }
        if (error) {
            const m = error.message || '';
            if (/already registered|already exists|user already/i.test(m)) {
                return { ok: false, code: 'username_taken' };
            }
            if (/email address.*invalid|invalid format/i.test(m)) {
                return { ok: false, code: 'bad_username' };
            }
            if (/rate limit|too many/i.test(m)) return { ok: false, code: 'rate_limit' };
            return { ok: false, code: 'signup_failed', message: m };
        }
        // 若项目开启了邮箱确认，signUp 后没有 session
        if (data && data.session) cacheSession(data.session);
        return { ok: true, needConfirm: !(data && data.session) };
    }

    async function login(username, password) {
        const uname = String(username || '').trim();
        if (!uname) return { ok: false, code: 'empty_username' };
        if (!password) return { ok: false, code: 'empty_password' };
        let c = null;
        try {
            c = await getClient();
        } catch (e) {
            // SDK 拉不到 ≠ 用户名密码错。必须区分，否则用户只会反复改密码。
            return { ok: false, code: 'sdk_offline' };
        }
        if (!c) return { ok: false, code: 'offline' };
        let data, error;
        try {
            ({ data, error } = await c.auth.signInWithPassword({
                email: usernameToEmail(uname),
                password: String(password)
            }));
        } catch (e) {
            return { ok: false, code: 'network' };
        }
        if (error) {
            // 合成邮箱收不到确认信：项目若开着「Confirm email」，注册后永远登录不上。
            // 这种情况必须给出准确原因，否则用户只会看到「用户名或密码不正确」而反复重试。
            const m = error.message || '';
            if (/email not confirmed/i.test(m)) return { ok: false, code: 'email_not_confirmed' };
            if (/invalid login credentials/i.test(m)) return { ok: false, code: 'login_failed' };
            if (/rate limit|too many/i.test(m)) return { ok: false, code: 'rate_limit' };
            if (/fetch|network|load failed/i.test(m)) return { ok: false, code: 'network' };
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
        let c = null;
        try {
            c = await getClient();
        } catch (e) {
            return { ok: false, code: 'sdk_offline' };
        }
        if (!c) return { ok: false, code: 'offline' };
        try {
            const { data, error } = await c.rpc(name, params || {});
            if (error) return { ok: false, code: 'rpc_failed' };
            return data || { ok: false, code: 'empty' };
        } catch (e) {
            return { ok: false, code: 'network' };
        }
    }

    /** 当前赛季：报名与组队写库时统一带上，避免跨届串数据 */
    function season() {
        return (typeof ttCurrentSeason === 'function') ? ttCurrentSeason() : '2027';
    }

    /**
     * 带赛季的 RPC 包装。
     * 数据库函数的赛季参数一律是「最后一个可选参数」，命名 p_season；
     * 这里统一补上，调用点就不用每处都记得传。
     */
    async function seasonRpc(name, params) {
        const p = Object.assign({}, params || {});
        if (!Object.prototype.hasOwnProperty.call(p, 'p_season')) p.p_season = season();
        return rpc(name, p);
    }

    async function fetchEntries(opts) {
        const se = (opts && opts.season) || season();
        let c = null;
        try { c = await getClient(); } catch (e) { return null; }
        if (!c) return null;
        try {
            const { data, error } = await c
                .from('entries')
                .select('id,season,user_id,source,event,real_name,grade,class_name,team_id,status,created_at')
                .eq('season', se)
                .eq('status', 'confirmed')
                .order('created_at', { ascending: true });
            if (error) return null;
            return data || [];
        } catch (e) {
            return null;
        }
    }

    async function fetchTeams(opts) {
        const se = (opts && opts.season) || season();
        let c = null;
        try { c = await getClient(); } catch (e) { return null; }
        if (!c) return null;
        try {
            const { data, error } = await c
                .from('teams')
                .select('id,season,name,captain_id,invite_code,status,created_at')
                .eq('season', se)
                .neq('status', 'dissolved');
            if (error) return null;
            return data || [];
        } catch (e) {
            return null;
        }
    }

    /** 某个赛季的全部报名（含已撤回），管理台用 */
    async function fetchSeasonEntries(seasonId) {
        const se = seasonId || season();
        let c = null;
        try { c = await getClient(); } catch (e) { return null; }
        if (!c) return null;
        try {
            const { data, error } = await c
                .from('entries')
                .select('id,season,user_id,source,event,real_name,grade,class_name,team_id,status,created_at,withdrawn_at')
                .eq('season', se)
                .order('created_at', { ascending: true });
            if (error) return null;
            return data || [];
        } catch (e) {
            return null;
        }
    }

    /** 管理员：只读探测，不改任何数据；探测结果顺手记进会话，导航入口靠它显示 */
    async function amIAdmin() {
        const res = await rpc('am_i_admin', {});
        const flag = !!(res && res.ok && res.is_admin);
        markAdmin(flag);
        return flag;
    }

    /** 读 config 表里的账号校验强度（public / beta）；config 对所有角色可读 */
    async function fetchAccountMode() {
        let c = null;
        try { c = await getClient(); } catch (e) { return null; }
        if (!c) return null;
        try {
            const { data, error } = await c
                .from('config')
                .select('key,value')
                .eq('key', 'account_mode')
                .limit(1);
            if (error || !data || !data.length) return null;
            const v = data[0].value;
            const mode = (typeof v === 'string') ? v : (v && v.value);
            return (mode === 'public' || mode === 'beta') ? mode : null;
        } catch (e) {
            return null;
        }
    }

    /** 报名窗口：边界日期以 tournament.json 为准，赛季封存 / 关闭由数据库把关。
     *  数据库里 is_open 为 false 时会由 enroll_singles 返回 enroll_closed，
     *  前端这里只看本地赛程配置，不猜服务端状态。 */
    function isEnrollOpen(seasonMeta) {
        const t = (window.TT && TT.state && TT.state.tournament) ? TT.state.tournament : null;
        // 测试赛季：配置里就写着不限时间，别被日期判断挡住
        if (t && t.test) return true;
        if (!t || !t.enroll) return true;
        const today = todayStr();
        return today >= t.enroll.open && today <= t.enroll.close;
    }

    return {
        ready, getSession, restore, register, login, logout, rpc, seasonRpc,
        season, fetchEntries, fetchTeams, fetchSeasonEntries, amIAdmin, fetchAccountMode, markAdmin,
        usernameToEmail, emailLocalPart, isValidUsername, isEnrollOpen
    };
})();

window.TT_AUTH = TT_AUTH;
