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

    /* ---------- 线上库能力探测 ----------
       赛季化改造给库加了三样东西：public.seasons 表、entries/teams 的 season 列、
       以及带 p_season 参数的函数签名。如果线上还跑着上一版脚本，那么每次带赛季的调用
       都会被 PostgREST 拒成 PGRST202（Could not find the function ... p_season），
       而调用方只能看到一个笼统的失败码——访客看到的就是「操作没有成功，请稍后再试。」
       这就是「提交单打报名 / 创建队伍」一直报错的根因。

       这里不再靠猜：先读一次表结构判断能力，再决定走新签名还是旧签名；
       老库缺赛季列时也退回到不过滤赛季，至少让当前主届报名能继续用。 */
    const CAP_KEY = 'wfls-tt-db-caps';
    const CAP_TTL = 5 * 60 * 1000;
    let _caps = null;

    function cfg() { return siteConfig(); }

    /**
     * 是不是「当前主届」：老库只有一份名单，只允许主届往里写，避免测试数据混进正式名单。
     * 判据必须严格——清单还没加载出来时 ttSeasonMeta() 会给兜底对象，
     * 那种情况下把非主届当成主届，就会往正式名单里写测试数据。
     */
    function seasonIsDefault(id) {
        const target = String(id == null ? '' : id).trim();
        if (!target) return true;
        const fallback = (typeof TT_DEFAULT_SEASON === 'string') ? TT_DEFAULT_SEASON : '2027';
        if (target === fallback) return true;
        // 只有清单里明确标成 active 的届次才算主届；清单没加载时一律不算
        const list = (typeof _seasonList !== 'undefined') ? _seasonList : null;
        const meta = list ? list.find(s => s.id === target) : null;
        return !!(meta && meta.state === 'active');
    }

    function invalidateCaps() {
        _caps = null;
        safeStorage.remove(CAP_KEY);
    }

    /**
     * 探测线上库的能力（只读，两次轻量查询）：
     *   { seasonsTable, seasonColumn, seasonSupport, unknown }
     * unknown = 连 SDK 都没拉起来（多半是网络），调用方按「照新签名试一次」处理。
     */
    async function capabilities() {
        const now = Date.now();
        if (_caps && (now - _caps.at) < CAP_TTL) return _caps;
        try {
            const cached = safeStorage.getJSON(CAP_KEY);
            if (cached && cached.url === cfg().SUPABASE_URL && (now - cached.at) < CAP_TTL) {
                _caps = cached;
                return _caps;
            }
        } catch (e) { /* 忽略 */ }

        const base = {
            at: now, url: cfg().SUPABASE_URL,
            seasonsTable: false, seasonColumn: false, seasonSupport: false, unknown: false
        };
        let c = null;
        try { c = await getClient(); } catch (e) { return Object.assign(base, { unknown: true }); }
        if (!c) return Object.assign(base, { unknown: true });
        try {
            const [seasons, entries] = await Promise.all([
                c.from('seasons').select('id').limit(1),
                c.from('entries').select('season').limit(1)
            ]);
            base.seasonsTable = !seasons.error;
            base.seasonColumn = !entries.error;
            base.seasonSupport = base.seasonsTable && base.seasonColumn;
        } catch (e) {
            return Object.assign(base, { unknown: true });
        }
        _caps = base;
        safeStorage.setJSON(CAP_KEY, base);
        return base;
    }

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
            if (error) {
                /* 把「库里没有这个函数 / 参数对不上」单独标出来：这叫脚本没升级，
                   不是访客操作错了，页面上要给出能照着做的提示，而不是「请稍后再试」。 */
                const text = [error.code, error.message, error.details, error.hint]
                    .filter(Boolean).join(' ');
                if (/PGRST202|PGRST203|does not exist|Could not find the function/i.test(text)) {
                    invalidateCaps();
                    return { ok: false, code: 'schema_outdated', message: text };
                }
                if (/permission denied|42501/i.test(text)) return { ok: false, code: 'not_allowed', message: text };
                return { ok: false, code: 'rpc_failed', message: text };
            }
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
     *
     * 线上库如果还停在上一版脚本（没有 p_season），带参数的调用会被 PostgREST 直接拒掉。
     * 这时：主届退回旧签名重试一次（让报名能继续用），非主届明确告诉调用方「这一届还没开通」。
     */
    async function seasonRpc(name, params) {
        const p = Object.assign({}, params || {});
        const want = season();
        const already = Object.prototype.hasOwnProperty.call(p, 'p_season');
        const target = already ? p.p_season : want;

        const caps = await capabilities();
        if (!caps.unknown && !caps.seasonSupport && !seasonIsDefault(target)) {
            return { ok: false, code: 'season_unavailable' };
        }
        if (!already) p.p_season = want;

        let res = await rpc(name, p);
        if (res.code !== 'schema_outdated') return res;

        // 旧库：去掉赛季参数再试。只有主届允许落到旧签名上。
        if (!seasonIsDefault(target)) return { ok: false, code: 'season_unavailable' };
        const legacy = Object.assign({}, p);
        delete legacy.p_season;
        const retry = await rpc(name, legacy);
        if (retry.ok) {
            invalidateCaps();
            retry.legacy = true;
            retry.season = '';
        }
        return retry;
    }

    /**
     * 读表：schema 里可能还缺 season 列（老库），拿不到就退回不带赛季的查询，
     * 并把「全库只有一份名单」这件事如实标出来，而不是让报名表整块空掉。
     */
    async function selectRows(withSeason, withoutSeason, seasonId) {
        let c = null;
        try { c = await getClient(); } catch (e) { return null; }
        if (!c) return null;
        try {
            const { data, error } = await withSeason(c);
            if (!error) return data || [];
        } catch (e) { /* 落到下面 */ }
        try {
            const { data, error } = await withoutSeason(c);
            if (error) return null;
            const rows = (data || []).map(r => Object.assign({ season: seasonId || null }, r));
            const caps = await capabilities();
            if (caps.seasonSupport) invalidateCaps();
            return rows;
        } catch (e) {
            return null;
        }
    }

    async function fetchEntries(opts) {
        const se = (opts && opts.season) || season();
        return selectRows(
            c => c.from('entries')
                .select('id,season,user_id,source,event,real_name,grade,class_name,club_uid,team_id,status,created_at')
                .eq('season', se).eq('status', 'confirmed')
                .order('created_at', { ascending: true }),
            c => c.from('entries')
                .select('id,user_id,source,event,real_name,grade,class_name,club_uid,team_id,status,created_at')
                .eq('status', 'confirmed')
                .order('created_at', { ascending: true }),
            se);
    }

    async function fetchTeams(opts) {
        const se = (opts && opts.season) || season();
        return selectRows(
            c => c.from('teams')
                .select('id,season,name,captain_id,invite_code,status,created_at')
                .eq('season', se).neq('status', 'dissolved'),
            c => c.from('teams')
                .select('id,name,captain_id,invite_code,status,created_at')
                .neq('status', 'dissolved'),
            se);
    }

    /** 某个赛季的全部报名（含已撤回），管理台用 */
    async function fetchSeasonEntries(seasonId) {
        const se = seasonId || season();
        return selectRows(
            c => c.from('entries')
                .select('id,season,user_id,source,event,real_name,grade,class_name,club_uid,team_id,status,created_at,withdrawn_at')
                .eq('season', se)
                .order('created_at', { ascending: true }),
            c => c.from('entries')
                .select('id,user_id,source,event,real_name,grade,class_name,club_uid,team_id,status,created_at,withdrawn_at')
                .order('created_at', { ascending: true }),
            se);
    }

    /** 读某个赛季的报名开关（公开表）；老库没有 seasons 表时返回 null */
    async function fetchSeasonState(seasonId) {
        let c = null;
        try { c = await getClient(); } catch (e) { return null; }
        if (!c) return null;
        try {
            const { data, error } = await c
                .from('seasons')
                .select('id,is_open,is_archived,is_test,open_date,close_date')
                .eq('id', seasonId || season())
                .limit(1);
            if (error || !data || !data.length) return null;
            return data[0];
        } catch (e) {
            return null;
        }
    }

    /** 提交找回密码申请：不要求登录，由组委会在控制台处理 */
    async function requestPasswordReset(username, contact, note) {
        const u = String(username == null ? '' : username).trim();
        const c = String(contact == null ? '' : contact).trim();
        const n = String(note == null ? '' : note).trim();
        if (!isValidUsername(u)) return { ok: false, code: 'bad_username' };
        if (!c || c.length > 100) return { ok: false, code: 'bad_contact' };
        if (n.length > 300) return { ok: false, code: 'bad_contact' };
        return rpc('request_password_reset', {
            p_username: u, p_contact: c, p_note: n || null
        });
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

    /**
     * 改显示名：页面上的称呼由 profiles.display_name 决定。
     * 数据库函数是权威来源；auth.updateUser 只是顺手同步元数据，失败也不影响结果。
     */
    async function updateDisplayName(displayName) {
        const name = String(displayName == null ? '' : displayName).trim();
        if (name.length < 1 || name.length > 24) return { ok: false, code: 'incomplete' };
        const res = await rpc('update_my_display_name', { p_display_name: name });
        if (!res || !res.ok) return res || { ok: false, code: 'network' };
        try {
            const c = await getClient();
            if (c && c.auth && typeof c.auth.updateUser === 'function') {
                await c.auth.updateUser({ data: { display_name: name } });
            }
        } catch (e) { /* 元数据同步失败不影响改名本身 */ }
        const s = getSession();
        if (s) {
            s.name = name;
            safeStorage.setJSON(SESSION_KEY + '-profile', s);
            if (typeof setNavAccount === 'function') setNavAccount(s);
        }
        return { ok: true, display_name: name };
    }

    /** 改密码（登录后自助）。Supabase Auth 直接处理，不需要走 RPC。 */
    async function changePassword(password) {
        const pass = String(password == null ? '' : password);
        if (pass.length < 8) return { ok: false, code: 'weak_password' };
        let c = null;
        try { c = await getClient(); } catch (e) { return { ok: false, code: 'sdk_offline' }; }
        if (!c) return { ok: false, code: 'offline' };
        try {
            const { error } = await c.auth.updateUser({ password: pass });
            if (!error) return { ok: true };
            const m = String(error.message || error);
            if (/weak|at least|should be/i.test(m)) return { ok: false, code: 'weak_password', message: m };
            if (/fetch|network|load failed/i.test(m)) return { ok: false, code: 'network' };
            return { ok: false, code: 'password_failed', message: m };
        } catch (e) {
            return { ok: false, code: 'network' };
        }
    }

    /** 报名窗口。
     *  赛季清单告诉页面「这一届是什么状态」，tournament.json 给出日期边界，
     *  数据库 seasons 行才是报名开关的真源。任何一份缺失都不能默认「开放」，
     *  否则配置还没加载完（或往届已归档）时会把报名表放出来。
     *  status: open | upcoming | closed | archived | unknown */
    function enrollWindow(seasonMeta, seasonState) {
        const meta = seasonMeta || {};
        const db = seasonState || null;
        const t = (window.TT && TT.state && TT.state.tournament) ? TT.state.tournament : null;
        const test = !!(t && t.test) || !!(db && db.is_test) || meta.state === 'test';
        const archived = meta.state === 'archive' || meta.is_archived === true || !!(db && db.is_archived);
        const opensAt = (t && t.enroll && t.enroll.open) || (db && db.open_date) || '';
        const closesAt = (t && t.enroll && t.enroll.close) || (db && db.close_date) || '';
        const base = { opensAt: opensAt || '', closesAt: closesAt || '', test: test, archived: archived };
        if (archived) return Object.assign(base, { status: 'archived' });
        if (test) return Object.assign(base, { status: 'open' });

        const today = todayStr();
        if (opensAt && today < opensAt) return Object.assign(base, { status: 'upcoming' });
        if (closesAt && today > closesAt) return Object.assign(base, { status: 'closed' });
        if (db && db.is_open === false) {
            return Object.assign(base, { status: 'closed' });
        }
        if ((opensAt && today >= opensAt) || (closesAt && today <= closesAt)) {
            return Object.assign(base, { status: 'open' });
        }
        if (db && db.is_open === true) return Object.assign(base, { status: 'open' });
        // 没有赛程配置、也没有赛季行：宁可挡住报名，也不把表单放出去
        return Object.assign(base, { status: 'unknown' });
    }

    /** 兼容旧调用点：只有明确开放才算开放 */
    function isEnrollOpen(seasonMeta, seasonState) {
        return enrollWindow(seasonMeta, seasonState).status === 'open';
    }

    return {
        ready, getSession, restore, register, login, logout, rpc, seasonRpc,
        season, fetchEntries, fetchTeams, fetchSeasonEntries, amIAdmin, fetchAccountMode, markAdmin,
        fetchSeasonState, requestPasswordReset,
        updateDisplayName, changePassword,
        usernameToEmail, emailLocalPart, isValidUsername, enrollWindow, isEnrollOpen,
        capabilities, invalidateCaps
    };
})();

window.TT_AUTH = TT_AUTH;
