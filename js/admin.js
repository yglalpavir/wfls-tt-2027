/* ========================================
   admin.js - 组委会控制台

   权限：数据库里的 profiles.is_admin（页面自己只做展示，真正的闸门在 RPC 里）。
   六个分区：
     概览       —— 本届关键数字、待处理清单、报名开关 / 封存的一键操作
     报名名单   —— 代报、更正、移除 / 恢复、按条件筛选、导出 CSV
     队伍       —— 改名、锁定、解散
     账号与权限 —— 授予 / 撤销管理员、报名校验强度
     赛季       —— 新建 / 修改、切换当前赛季、封存、清空测试赛季
     连接自检   —— 线上库是否已升到这一版（报名失败的头号原因）

   这一版的重点是「有条理」：左栏固定分区 + 当前届次，右栏只放当前分区该看的东西；
   手机上左栏折叠成横向标签条，操作按钮一律 ≥44px。
   本页 noindex，且只在管理员登录后从导航里放出来。
   ======================================== */

const TT_ADMIN = (function () {
    const MSG = {
        not_admin: '当前账号没有组委会权限。',
        duplicate_name: '同名同班的报名已存在。',
        incomplete: '请把必填项填完整。',
        bad_event: '项目类型不正确。',
        bad_status: '队伍状态不正确。',
        bad_season: '赛季编号不对（应为 4–8 位数字）。',
        bad_window: '报名开始日期不能晚于截止日期。',
        bad_mode: '模式不正确。',
        name_taken: '这个队名已经被用了。',
        not_found: '这条记录已经不在了，刷新一下看看。',
        season_closed: '这个赛季已封存，名单只能看不能改。',
        not_test_season: '只有测试赛季可以清空。',
        self_demote: '不能撤销自己的管理员权限，请让另一位管理员操作。',
        last_admin: '至少要留一位管理员。',
        offline: '账号服务不可用。',
        sdk_offline: '登录组件没有加载出来（多半是网络把 CDN 拦了）。刷新页面再试。',
        network: '网络不稳定，请稍后再试。',
        season_unavailable: '这一届还没在报名系统里开通，改不了。先到「连接自检」看看缺什么。',
        schema_outdated: '线上数据库还没升到这一版，这个操作暂时不能做。到「连接自检」页签看具体缺什么。',
        not_allowed: '当前账号没有权限做这件事。',
        rpc_failed: '操作没有成功，请稍后再试。',
        empty: '操作没有成功，请稍后再试。',
        bad_contact: '联系方式需要 1–100 个字符。',
        bad_note: '补充说明最多 300 个字符。',
        password_failed: '密码没有重置成功，请稍后再试。',
        request_not_found: '这条找回申请已经不在了，刷新一下看看。',
        reset_done: '临时密码已生成，请让选手登录后立即修改。'
    };

    const state = {
        season: '2027',
        entries: [],      // 赛季内全部报名（含已移除）
        teams: [],
        seasons: [],
        active: '',
        users: [],
        resetRequests: [],
        accountMode: 'public',
        caps: null,
        filters: {
            entries: '', teams: '', users: '',
            entryEvent: 'all',      // all | singles | team
            entrySource: 'all',     // all | self | committee
            showWithdrawn: false,
            teamStatus: 'all',      // all | forming | locked | dissolved
            userView: 'all',        // all | admins | members | none | captains
            userSort: 'role'        // role | recent | entries | name
        },
        seasonMeta: null,
        openUser: '',
        loaded: false
    };

    const ENTRY_EVENT_TABS = [
        { key: 'all', label: '全部' },
        { key: 'singles', label: '单打' },
        { key: 'team', label: '团体' }
    ];
    const ENTRY_SOURCE_TABS = [
        { key: 'all', label: '全部来源' },
        { key: 'self', label: '本人报名' },
        { key: 'committee', label: '组委会代报' }
    ];
    const TEAM_STATUS_TABS = [
        { key: 'all', label: '全部' },
        { key: 'forming', label: '招人中' },
        { key: 'locked', label: '已锁定' },
        { key: 'dissolved', label: '已解散' }
    ];
    const USER_VIEW_TABS = [
        { key: 'all', label: '全部账号' },
        { key: 'admins', label: '管理员' },
        { key: 'members', label: '本届已报名' },
        { key: 'none', label: '本届未报名' },
        { key: 'captains', label: '队长' }
    ];

    function msg(code, extra) {
        return MSG[code] || extra || '操作没有成功，请稍后再试。';
    }

    function setMsg(text, kind) {
        const el = document.getElementById('adminMsg');
        if (!el) return;
        el.textContent = text || '';
        el.hidden = !text;
        el.classList.toggle('is-error', kind === 'error');
        el.classList.toggle('is-ok', kind === 'ok');
        if (text) {
            el.classList.remove('is-pop');
            void el.offsetWidth;
            el.classList.add('is-pop');
        }
    }

    /** 提交期间锁按钮 + 转圈，结束一律解锁（失败也解锁，否则页面就废了） */
    function busy(btn, on, label) {
        if (!btn) return;
        if (on) {
            if (!btn.dataset.idle) btn.dataset.idle = btn.innerHTML;
            btn.disabled = true;
            btn.classList.add('is-busy');
            btn.innerHTML = '<span class="tt-spinner" aria-hidden="true"></span>' + escapeHtml(label || '处理中…');
        } else {
            btn.disabled = false;
            btn.classList.remove('is-busy');
            if (btn.dataset.idle) btn.innerHTML = btn.dataset.idle;
        }
    }

    /** 统一的 RPC 调用：任何异常都收敛成 {ok:false, code} */
    async function call(name, params) {
        try {
            const res = await TT_AUTH.seasonRpc(name, params);
            return res || { ok: false, code: 'empty' };
        } catch (e) {
            return { ok: false, code: 'network' };
        }
    }

    async function callPlain(name, params) {
        try {
            const res = await TT_AUTH.rpc(name, params);
            return res || { ok: false, code: 'empty' };
        } catch (e) {
            return { ok: false, code: 'network' };
        }
    }

    /* ---------------- 门槛 ---------------- */

    function renderGate(text, opts) {
        const gate = document.getElementById('adminGate');
        const root = document.getElementById('adminRoot');
        const o = opts || {};
        if (root) root.hidden = true;
        if (!gate) return;
        gate.hidden = false;
        gate.innerHTML = '<div class="tt-note-box tt-gate-box">' +
            '<i class="fa-solid fa-' + escapeHtml(o.icon || 'lock') + '" aria-hidden="true"></i>' +
            '<div><strong>' + escapeHtml(o.title || '暂不可用') + '</strong><br>' + escapeHtml(text) + '</div>' +
            '</div>' +
            (o.actions ? '<div class="tt-form-actions">' + o.actions + '</div>' : '');
    }

    function gateNoSession() {
        renderGate('控制台只对组委会账号开放。先用组委会给的账号登录，再回到这个页面。', {
            title: '请先登录',
            icon: 'right-to-bracket',
            actions: '<a class="btn btn-primary btn-sm" href="register.html">去登录</a>' +
                '<a class="btn btn-secondary btn-sm" href="index.html">回首页</a>'
        });
    }

    /* ---------------- 数据加载 ---------------- */

    async function reload() {
        const season = state.season;
        const [entries, teams, usersRes, seasonsRes, caps, resetsRes] = await Promise.all([
            TT_AUTH.fetchSeasonEntries(season),
            TT_AUTH.fetchTeams({ season }),
            callPlain('admin_list_users', {}),
            callPlain('admin_list_seasons', {}),
            (typeof TT_AUTH.capabilities === 'function') ? TT_AUTH.capabilities() : Promise.resolve(null),
            callPlain('admin_list_reset_requests', { p_limit: 50 })
        ]);
        state.entries = entries || [];
        state.teams = teams || [];
        state.caps = caps || null;

        // 赛季表缺了就是老库：这两次调用都会返回 not_admin / 空，不该刷一条红字吓人
        if (usersRes && usersRes.ok) state.users = usersRes.users || [];
        if (seasonsRes && seasonsRes.ok) {
            state.seasons = seasonsRes.seasons || [];
            state.active = seasonsRes.active || '';
            state.seasonMeta = state.seasons.find(s => s.id === season) || null;
        } else {
            state.seasons = [];
            state.active = '';
            state.seasonMeta = null;
        }

        state.accountMode = await readAccountMode();
        state.resetRequests = (resetsRes && resetsRes.ok) ? (resetsRes.requests || []) : [];
        state.loaded = true;

        renderTopSeason();
        renderSummary();
        renderTodos();
        renderQuickSeasons();
        renderEntries();
        renderTeams();
        renderUsers();
        renderResetRequests();
        renderSeasons();
        renderAccountMode();
        renderCheckup();
        renderTabCounts();
        fillTeamOptions();
    }

    async function readAccountMode() {
        // 以 config 表为准（它能被所有登录用户读到），读不到再退回 tournament.json 的声明
        let mode = null;
        try { mode = await TT_AUTH.fetchAccountMode(); } catch (e) { mode = null; }
        if (mode === 'public' || mode === 'beta') return mode;
        const c = (window.TT && TT.state && TT.state.tournament) ? TT.state.tournament.accountMode : null;
        return (c === 'beta') ? 'beta' : 'public';
    }

    /* ---------------- 顶栏：当前届次 ---------------- */

    function renderTopSeason() {
        const host = document.getElementById('adminTopSeason');
        const rail = document.getElementById('adminRailSeason');
        const meta = state.seasonMeta;
        const label = (meta && meta.name) || (state.season + ' 届');
        const isTest = !!(meta && meta.is_test);
        const locked = !!(meta && meta.is_archived);
        const isCurrent = state.active === state.season;

        const chips = [
            isCurrent ? '<span class="tt-admin-chip is-active">当前赛季</span>' : '',
            isTest ? '<span class="tt-admin-chip is-test">测试赛季</span>' : '',
            locked ? '<span class="tt-admin-chip is-locked">已封存</span>' : '',
            meta ? (meta.is_open
                ? '<span class="tt-admin-chip is-open">报名开放</span>'
                : '<span class="tt-admin-chip">报名关闭</span>') : ''
        ].filter(Boolean).join('');

        const seasonSwitch = '<select class="tt-admin-season-select" id="adminSeasonSelect" aria-label="切换控制台届次"></select>';

        if (host) {
            host.innerHTML = '<span class="tt-admin-topline-name">' + escapeHtml(label) + '</span>' +
                '<span class="tt-admin-chips">' + chips + '</span>';
        }
        if (rail) {
            rail.innerHTML = '<span class="tt-admin-rail-season-label">正在查看</span>' +
                '<strong class="tt-admin-rail-season-name">' + escapeHtml(label) + '</strong>' +
                '<div class="tt-admin-chips">' + chips + '</div>' +
                seasonSwitch;
            const sel = rail.querySelector('#adminSeasonSelect');
            if (sel) {
                const list = state.seasons.length
                    ? state.seasons.map(s => ({ id: s.id, label: s.name || (s.id + ' 届') }))
                    : [{ id: state.season, label: label }];
                sel.innerHTML = list.map(s =>
                    '<option value="' + escapeHtml(s.id) + '"' +
                    (s.id === state.season ? ' selected' : '') + '>' + escapeHtml(s.label) + '</option>').join('');
                sel.addEventListener('change', () => {
                    const id = sel.value;
                    if (!id || id === state.season) return;
                    // 控制台内部换届不整页刷新：换完就地重取这一届的数据
                    state.season = id;
                    state.seasonMeta = state.seasons.find(s => s.id === id) || null;
                    state.filters.entries = '';
                    state.filters.teams = '';
                    const ef = document.getElementById('adminFilter');
                    if (ef) ef.value = '';
                    const tf = document.getElementById('adminTeamFilter');
                    if (tf) tf.value = '';
                    const url = new URL(window.location.href);
                    url.searchParams.set('season', id);
                    safeStorage.set('wfls-tt-season', id);
                    window.history.replaceState(null, '', url.toString());
                    setMsg('已切换到 ' + (labelOf(id)) + '。', 'ok');
                    reload();
                });
            }
        }
    }

    function labelOf(id) {
        const s = state.seasons.find(x => x.id === id);
        return (s && (s.name || s.id)) || id;
    }

    /* ---------------- 概览 ---------------- */

    function confirmedEntries() {
        return state.entries.filter(e => e.status === 'confirmed');
    }

    function metric(label, value, unit, sub, tone) {
        return '<div class="tt-admin-metric' + (tone ? ' is-' + tone : '') + '">' +
            '<span class="tt-admin-metric-label">' + escapeHtml(label) + '</span>' +
            '<span class="tt-admin-metric-value">' + escapeHtml(String(value)) +
            '<em>' + escapeHtml(unit || '') + '</em></span>' +
            (sub ? '<span class="tt-admin-metric-sub">' + escapeHtml(sub) + '</span>' : '') +
            '</div>';
    }

    function renderSummary() {
        const host = document.getElementById('adminSummary');
        if (!host) return;
        const confirmed = confirmedEntries();
        const singles = confirmed.filter(e => e.event === 'singles');
        const teamMembers = confirmed.filter(e => e.event === 'team');
        const committee = confirmed.filter(e => e.source === 'committee');
        const withdrawn = state.entries.length - confirmed.length;
        const activeTeams = state.teams.filter(t => t.status !== 'dissolved');
        const forming = activeTeams.filter(t => t.status === 'forming');
        const admins = state.users.filter(u => u.is_admin).length;

        host.innerHTML = '<div class="tt-admin-metrics">' +
            metric('单打', singles.length, '人') +
            metric('团体', activeTeams.length, '队', teamMembers.length + ' 人') +
            metric('还在招人', forming.length, '队', forming.length ? '可继续进人' : '都锁定了', forming.length ? 'attention' : '') +
            metric('组委会代报', committee.length, '条') +
            metric('已移除', withdrawn, '条', withdrawn ? '可恢复' : '') +
            metric('管理员', admins, '人') +
            '</div>';
    }

    /** 待处理：把「名单里明显不对」的地方自动列出来，点一下直达对应分区 */
    function renderTodos() {
        const host = document.getElementById('adminTodos');
        if (!host) return;
        const confirmed = confirmedEntries();
        const items = [];

        const teamMembers = confirmed.filter(e => e.event === 'team');
        const byTeam = {};
        teamMembers.forEach(e => { if (e.team_id) (byTeam[e.team_id] = byTeam[e.team_id] || []).push(e); });
        const activeTeams = state.teams.filter(t => t.status !== 'dissolved');
        const solo = activeTeams.filter(t => !(byTeam[t.id] || []).length);
        const under = activeTeams.filter(t => {
            const n = (byTeam[t.id] || []).length;
            return n > 0 && n < 3;
        });
        const over = activeTeams.filter(t => (byTeam[t.id] || []).length > 4);

        if (under.length) {
            items.push({
                tone: 'warn', icon: 'user-plus', tab: 'teams',
                title: under.length + ' 支队伍不足 3 人',
                desc: '团体赛每队 3–4 人；把邀请码再发一遍，或先在名单里核对是否有人报错队。'
            });
        }
        if (over.length) {
            items.push({
                tone: 'error', icon: 'triangle-exclamation', tab: 'teams',
                title: over.length + ' 支队伍超过 4 人',
                desc: '报名函数会拦住第 5 人，但如果是从旧数据带过来的，需要手工核对。'
            });
        }
        if (solo.length) {
            items.push({
                tone: 'muted', icon: 'user-slash', tab: 'teams',
                title: solo.length + ' 支队伍还没有队员',
                desc: '队长建完队可能没走完入队这一步；没人就直接解散，名单更干净。'
            });
        }

        const teamNoTeam = confirmed.filter(e => e.event === 'team' && !e.team_id);
        if (teamNoTeam.length) {
            items.push({
                tone: 'warn', icon: 'link-slash', tab: 'entries',
                title: teamNoTeam.length + ' 条团体报名没挂队伍',
                desc: '多半是队伍被解散后留下的记录，在名单里点「更正」把它们重新分配或移除。'
            });
        }

        const dupes = {};
        confirmed.filter(e => e.event === 'singles').forEach(e => {
            const k = [e.real_name, e.grade, e.class_name].join('|');
            (dupes[k] = dupes[k] || []).push(e);
        });
        const dupList = Object.keys(dupes).filter(k => dupes[k].length > 1);
        if (dupList.length) {
            items.push({
                tone: 'error', icon: 'clone', tab: 'entries',
                title: dupList.length + ' 组同名同班的单打报名',
                desc: '对外版规则下一人只能报一条；用名单里的「移除」保留正确的那条。'
            });
        }

        const noDate = !state.seasonMeta || (!state.seasonMeta.open_date && !state.seasonMeta.close_date);
        if (state.seasons.length && noDate) {
            items.push({
                tone: 'muted', icon: 'calendar-xmark', tab: 'seasons',
                title: '这一届还没填报名窗口',
                desc: '选手页面会显示「报名未开始」；在「赛季」里补上开始与截止日期。'
            });
        }

        if (!items.length) {
            host.innerHTML = '<div class="tt-admin-todo-empty">' +
                '<i class="fa-solid fa-circle-check" aria-hidden="true"></i>' +
                '<div><strong>没发现问题</strong><br>名单人数、队伍人数、同名同班都符合当前规则。</div></div>';
            return;
        }

        host.innerHTML = '<div class="tt-admin-todo-list">' + items.map(it =>
            '<button type="button" class="tt-admin-todo is-' + it.tone + '" data-goto="' + it.tab + '">' +
            '<i class="fa-solid fa-' + it.icon + '" aria-hidden="true"></i>' +
            '<span class="tt-admin-todo-body">' +
            '<strong>' + escapeHtml(it.title) + '</strong>' +
            '<em>' + escapeHtml(it.desc) + '</em>' +
            '</span>' +
            '<i class="fa-solid fa-chevron-right tt-admin-todo-go" aria-hidden="true"></i>' +
            '</button>').join('') + '</div>';

        host.querySelectorAll('[data-goto]').forEach(btn => {
            btn.addEventListener('click', () => showPane(btn.getAttribute('data-goto')));
        });
    }

    /** 概览里的「本届开合」：报名开关 / 封存 / 设为当前 三个一键操作 */
    function renderQuickSeasons() {
        const host = document.getElementById('adminQuickSeasons');
        if (!host) return;
        const meta = state.seasonMeta;
        if (!meta) {
            host.innerHTML = '<div class="tt-admin-todo-empty">' +
                '<i class="fa-solid fa-plug-circle-xmark" aria-hidden="true"></i>' +
                '<div><strong>读不到赛季设置</strong><br>线上数据库还是上一版脚本。到「连接自检」看看缺什么，' +
                '报名本身仍然可用。</div></div>';
            return;
        }
        const isCurrent = state.active === meta.id;
        host.innerHTML = '<div class="tt-admin-quick-row">' +
            '<div class="tt-admin-quick-cell">' +
            '<span class="tt-admin-quick-label">报名开关</span>' +
            '<button type="button" class="tt-admin-switch-btn' + (meta.is_open ? ' is-on' : '') + '" data-quick="toggle-open">' +
            '<span class="tt-admin-switch-knob"></span>' + (meta.is_open ? '开放中' : '已关闭') + '</button>' +
            '</div>' +
            '<div class="tt-admin-quick-cell">' +
            '<span class="tt-admin-quick-label">归档</span>' +
            '<button type="button" class="tt-admin-switch-btn' + (meta.is_archived ? ' is-on' : '') + '" data-quick="toggle-archive">' +
            '<span class="tt-admin-switch-knob"></span>' + (meta.is_archived ? '已封存' : '正常可改') + '</button>' +
            '</div>' +
            '<div class="tt-admin-quick-cell">' +
            '<span class="tt-admin-quick-label">全站默认</span>' +
            (isCurrent
                ? '<span class="tt-admin-quick-static"><i class="fa-solid fa-check" aria-hidden="true"></i>就是这一届</span>'
                : '<button type="button" class="btn btn-secondary btn-sm" data-quick="activate">设为当前赛季</button>') +
            '</div>' +
            '</div>';

        host.querySelectorAll('[data-quick]').forEach(btn => {
            btn.addEventListener('click', () => quickSeasonAction(btn, btn.getAttribute('data-quick')));
        });
    }

    async function quickSeasonAction(btn, act) {
        if (btn.disabled) return;
        const meta = state.seasonMeta;
        if (!meta) return;
        if (act === 'toggle-open' || act === 'toggle-archive') {
            const archiving = act === 'toggle-archive' && !meta.is_archived;
            if (archiving && !confirmTwice(btn, '确认封存？', '封存后这一届名单只读，报名页也会提示已归档。')) return;
            busy(btn, true, '保存中…');
            const res = await callPlain('admin_upsert_season', {
                p_id: meta.id, p_name: meta.name,
                p_open_date: meta.open_date, p_close_date: meta.close_date,
                p_is_open: act === 'toggle-open' ? !meta.is_open : (archiving ? false : meta.is_open),
                p_is_test: meta.is_test, p_is_archived: act === 'toggle-archive' ? !meta.is_archived : meta.is_archived,
                p_note: meta.note || null
            });
            busy(btn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg(act === 'toggle-open'
                ? (meta.is_open ? '报名已关闭。' : '报名已开放。')
                : (archiving ? '已封存，这一届从此刻起只读。' : '已解除封存。'), 'ok');
            await reload();
            return;
        }
        if (act === 'activate') {
            busy(btn, true, '切换中…');
            const res = await callPlain('admin_set_active_season', { p_season: meta.id });
            busy(btn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg('全站默认届次已切到 ' + meta.id + '。', 'ok');
            await reload();
        }
    }

    /* ---------------- 报名名单 ---------------- */

    function teamNameOf(id) {
        const t = state.teams.find(x => x.id === id);
        return t ? t.name : '';
    }

    function filteredEntries() {
        const q = state.filters.entries.trim().toLowerCase();
        const ev = state.filters.entryEvent;
        const src = state.filters.entrySource;
        return state.entries
            .filter(e => state.filters.showWithdrawn || e.status === 'confirmed')
            .filter(e => ev === 'all' || e.event === ev)
            .filter(e => src === 'all' || e.source === src)
            .filter(e => {
                if (!q) return true;
                return [e.real_name, e.grade, e.class_name, teamNameOf(e.team_id), e.event]
                    .filter(Boolean).join(' ').toLowerCase().indexOf(q) >= 0;
            })
            .sort((a, b) => {
                if (a.status !== b.status) return a.status === 'confirmed' ? -1 : 1;
                return (a.event || '').localeCompare(b.event || '') ||
                    String(a.real_name).localeCompare(String(b.real_name), 'zh-Hans-CN');
            });
    }

    function chipbar(host, tabs, current, onPick) {
        if (!host) return;
        host.innerHTML = tabs.map(t =>
            '<button type="button" class="tt-admin-chip-btn' + (t.key === current ? ' active' : '') +
            '" data-chip="' + escapeHtml(t.key) + '" aria-pressed="' + (t.key === current ? 'true' : 'false') + '">' +
            escapeHtml(t.label) +
            (t.count != null ? '<em>' + t.count + '</em>' : '') +
            '</button>').join('');
        host.querySelectorAll('[data-chip]').forEach(btn => {
            btn.addEventListener('click', () => onPick(btn.getAttribute('data-chip')));
        });
    }

    function renderEntryFilters() {
        const host = document.getElementById('adminEntryFilters');
        if (!host) return;
        const confirmed = confirmedEntries();
        const tabs = ENTRY_EVENT_TABS.map(t => Object.assign({}, t, {
            count: t.key === 'all' ? confirmed.length : confirmed.filter(e => e.event === t.key).length
        })).concat(ENTRY_SOURCE_TABS.filter(t => t.key !== 'all').map(t => Object.assign({}, t, {
            count: confirmed.filter(e => e.source === t.key).length,
            group: 'source'
        })));
        // 一条 chipbar 同时放「项目」和「来源」：手机上多一行就是多一次滚动
        const cur = state.filters.entrySource !== 'all' ? state.filters.entrySource : state.filters.entryEvent;
        host.innerHTML = tabs.map(t =>
            '<button type="button" class="tt-admin-chip-btn' + (t.key === cur ? ' active' : '') +
            '" data-chip="' + escapeHtml(t.key) + '" data-group="' + (t.group || 'event') + '"' +
            ' aria-pressed="' + (t.key === cur ? 'true' : 'false') + '">' +
            '<i class="fa-solid fa-' + (t.group === 'source' ? (t.key === 'committee' ? 'user-shield' : 'user-pen') : 'circle') + '" aria-hidden="true"></i>' +
            escapeHtml(t.label) + (t.count != null ? '<em>' + t.count + '</em>' : '') +
            '</button>').join('') +
            '<button type="button" class="tt-admin-chip-btn' + (state.filters.showWithdrawn ? ' active' : '') +
            '" data-chip="withdrawn" data-group="extra" aria-pressed="' + (state.filters.showWithdrawn ? 'true' : 'false') + '">' +
            '<i class="fa-solid fa-eye" aria-hidden="true"></i>显示已移除' +
            (state.entries.length - confirmed.length ? '<em>' + (state.entries.length - confirmed.length) + '</em>' : '') +
            '</button>';
        host.querySelectorAll('[data-chip]').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-chip');
                const group = btn.getAttribute('data-group');
                if (group === 'extra') {
                    state.filters.showWithdrawn = !state.filters.showWithdrawn;
                } else if (group === 'source') {
                    state.filters.entrySource = state.filters.entrySource === key ? 'all' : key;
                } else {
                    state.filters.entryEvent = key;
                }
                renderEntries();
            });
        });
    }

    function renderEntries() {
        const host = document.getElementById('adminTable');
        if (!host) return;
        const rows = filteredEntries();
        const stat = document.getElementById('adminStats');
        const confirmed = confirmedEntries();
        if (stat) {
            stat.textContent = '有效报名 ' + confirmed.length + ' 条' +
                (rows.length !== confirmed.length ? '（当前筛选出 ' + rows.length + ' 条）' : '') +
                '；移除是软删除，随时能恢复';
        }
        renderEntryFilters();

        if (!rows.length) {
            host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-folder-open"></i>' +
                '<p>' + (state.entries.length ? '没有符合条件的报名。' : '这个赛季还没有报名。') + '</p></div>';
            return;
        }

        host.innerHTML = '<div class="tt-table-wrap"><table class="tt-table tt-admin-table">' +
            '<thead><tr><th scope="col">项目</th><th scope="col">姓名</th><th scope="col">年级 / 班级</th>' +
            '<th scope="col">队伍</th><th scope="col">来源</th><th scope="col">状态</th><th scope="col">操作</th>' +
            '</tr></thead><tbody>' +
            rows.map(e => {
                const withdrawn = e.status !== 'confirmed';
                return '<tr class="' + (withdrawn ? 'is-withdrawn' : '') + '" data-entry="' + escapeHtml(e.id) + '">' +
                    '<td data-label="项目"><span class="tt-type-pill">' + (e.event === 'team' ? '团体' : '单打') + '</span></td>' +
                    '<td class="tt-name" data-label="姓名">' + escapeHtml(e.real_name) + '</td>' +
                    '<td data-label="年级 / 班级">' + escapeHtml([e.grade, e.class_name].filter(Boolean).join(' · ')) + '</td>' +
                    '<td data-label="队伍">' + escapeHtml(teamNameOf(e.team_id) || '—') + '</td>' +
                    '<td data-label="来源">' + (e.source === 'committee' ? '组委会代报' : '本人报名') + '</td>' +
                    '<td data-label="状态">' + (withdrawn
                        ? '<span class="tt-admin-state is-off">已移除</span>'
                        : '<span class="tt-admin-state is-on">有效</span>') + '</td>' +
                    '<td data-label="操作"><div class="tt-admin-actions">' +
                    (withdrawn
                        ? '<button type="button" class="btn btn-secondary btn-sm" data-act="restore">恢复</button>'
                        : '<button type="button" class="btn btn-secondary btn-sm" data-act="edit">更正</button>' +
                          '<button type="button" class="btn btn-secondary btn-sm is-danger" data-act="withdraw">移除</button>') +
                    '</div></td>' +
                    '</tr>';
            }).join('') +
            '</tbody></table></div>';

        host.querySelectorAll('[data-entry]').forEach(tr => {
            const id = tr.getAttribute('data-entry');
            tr.querySelectorAll('[data-act]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const act = btn.getAttribute('data-act');
                    if (act === 'withdraw') withdrawEntry(btn, id);
                    else if (act === 'restore') restoreEntry(btn, id);
                    else editEntry(btn, id);
                });
            });
        });
    }

    function lockedSeason() {
        return !!(state.seasonMeta && state.seasonMeta.is_archived);
    }

    async function withdrawEntry(btn, id) {
        if (btn.disabled) return;
        if (lockedSeason()) { setMsg(msg('season_closed'), 'error'); return; }
        busy(btn, true, '移除中…');
        const res = await callPlain('committee_withdraw', { p_entry: id });
        busy(btn, false);
        if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
        setMsg('已移除。对方重新登录后可以再报一次。', 'ok');
        await reload();
    }

    async function restoreEntry(btn, id) {
        if (btn.disabled) return;
        if (lockedSeason()) { setMsg(msg('season_closed'), 'error'); return; }
        busy(btn, true, '恢复中…');
        const res = await callPlain('committee_restore_entry', { p_entry: id });
        busy(btn, false);
        if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
        setMsg('已恢复。', 'ok');
        await reload();
    }

    /** 就地编辑：把那一行换成输入框，确认后调 committee_update_entry */
    function editEntry(btn, id) {
        const entry = state.entries.find(e => e.id === id);
        const tr = btn.closest('tr');
        if (!entry || !tr) return;
        if (lockedSeason()) { setMsg(msg('season_closed'), 'error'); return; }

        const teamOpts = ['<option value="">未分配</option>'].concat(
            state.teams.filter(t => t.status !== 'dissolved').map(t => '<option value="' + escapeHtml(t.id) + '"' +
                (t.id === entry.team_id ? ' selected' : '') + '>' + escapeHtml(t.name) + '</option>')
        ).join('');

        tr.classList.add('is-editing');
        tr.innerHTML =
            '<td data-label="项目"><span class="tt-type-pill">' + (entry.event === 'team' ? '团体' : '单打') + '</span></td>' +
            '<td data-label="姓名"><input class="tt-admin-inline" name="real_name" value="' + escapeHtml(entry.real_name) + '" aria-label="姓名"></td>' +
            '<td data-label="年级 / 班级"><div class="tt-admin-inline-pair">' +
            '<input class="tt-admin-inline" name="grade" value="' + escapeHtml(entry.grade) + '" aria-label="年级">' +
            '<input class="tt-admin-inline" name="class_name" value="' + escapeHtml(entry.class_name) + '" aria-label="班级"></div></td>' +
            '<td data-label="队伍"><select class="tt-admin-inline" name="team_id" aria-label="队伍">' + teamOpts + '</select></td>' +
            '<td data-label="来源">' + (entry.source === 'committee' ? '组委会代报' : '本人报名') + '</td>' +
            '<td data-label="状态"><span class="tt-admin-state is-on">有效</span></td>' +
            '<td data-label="操作"><div class="tt-admin-actions">' +
            '<button type="button" class="btn btn-primary btn-sm" data-act="save">保存</button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-act="cancel">取消</button>' +
            '</div></td>';

        const save = tr.querySelector('[data-act="save"]');
        const cancel = tr.querySelector('[data-act="cancel"]');
        cancel.addEventListener('click', () => renderEntries());
        save.addEventListener('click', async () => {
            const get = n => (tr.querySelector('[name="' + n + '"]') || {}).value || '';
            if (!get('real_name').trim() || !get('grade').trim() || !get('class_name').trim()) {
                setMsg(msg('incomplete'), 'error');
                return;
            }
            busy(save, true, '保存中…');
            const res = await callPlain('committee_update_entry', {
                p_entry: id,
                p_real_name: get('real_name').trim(),
                p_grade: get('grade').trim(),
                p_class_name: get('class_name').trim(),
                p_team_id: get('team_id') || null
            });
            busy(save, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg('已保存。', 'ok');
            await reload();
        });
    }

    function fillTeamOptions() {
        const sel = document.getElementById('adminTeam');
        if (!sel) return;
        const cur = sel.value;
        sel.innerHTML = '<option value="">暂不分配</option>' + state.teams
            .filter(t => t.status !== 'dissolved')
            .map(t => '<option value="' + escapeHtml(t.id) + '">' + escapeHtml(t.name) + '</option>').join('');
        if (cur && Array.from(sel.options).some(o => o.value === cur)) sel.value = cur;
    }

    /* ---------------- 导出 ---------------- */

    function exportCsv(btn) {
        const rows = filteredEntries();
        if (!rows.length) { setMsg('当前没有可导出的报名。', 'error'); return; }
        const head = ['项目', '姓名', '年级', '班级', '队伍', '来源', '状态', '报名时间'];
        const lines = [head.join(',')].concat(rows.map(e => [
            e.event === 'team' ? '团体' : '单打',
            e.real_name, e.grade, e.class_name,
            teamNameOf(e.team_id) || '',
            e.source === 'committee' ? '组委会代报' : '本人报名',
            e.status === 'confirmed' ? '有效' : '已移除',
            (e.created_at || '').slice(0, 10)
        ].map(csvCell).join(',')));
        // BOM：Excel 打开中文不乱码
        const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = '报名名单-' + state.season + '.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        setMsg('已导出 ' + rows.length + ' 条报名。', 'ok');
        if (btn) {
            btn.classList.add('is-flash');
            setTimeout(() => btn.classList.remove('is-flash'), 700);
        }
    }

    function csvCell(v) {
        const s = String(v == null ? '' : v);
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }

    /** 账号一览：每行一个账号，附本届报名概况与登录时间 */
    function exportUsers(btn) {
        if (!state.users.length) { setMsg('当前没有可导出的账号。', 'error'); return; }
        const head = ['用户名', '显示名', '权限', '本届报名', '单打', '队伍', '队长',
            '累计报名', '注册时间', '最近登录'];
        const lines = [head.join(',')].concat(state.users.map(u => {
            const info = userSeasonInfo(u);
            return [
                u.username,
                u.display_name,
                u.is_admin ? '管理员' : '普通账号',
                info.entries.length,
                info.singles ? '已报名' : '',
                info.teamName || '',
                info.captain ? '是' : '',
                u.entries || 0,
                fmtDay(u.created_at),
                fmtDayTime(u.last_sign_in_at)
            ].map(csvCell).join(',');
        }));
        const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = '账号一览-' + state.season + '.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        setMsg('已导出 ' + state.users.length + ' 个账号。', 'ok');
        if (btn) {
            btn.classList.add('is-flash');
            setTimeout(() => btn.classList.remove('is-flash'), 700);
        }
    }

    /* ---------------- 队伍 ---------------- */

    function renderTeamFilters() {
        const host = document.getElementById('adminTeamFilters');
        if (!host) return;
        const tabs = TEAM_STATUS_TABS.map(t => Object.assign({}, t, {
            count: t.key === 'all' ? state.teams.length : state.teams.filter(x => x.status === t.key).length
        }));
        chipbar(host, tabs, state.filters.teamStatus, key => {
            state.filters.teamStatus = key;
            renderTeams();
        });
    }

    function renderTeams() {
        const host = document.getElementById('adminTeams');
        if (!host) return;
        renderTeamFilters();
        const q = state.filters.teams.trim().toLowerCase();
        const status = state.filters.teamStatus;
        const rows = state.teams.filter(t => status === 'all' || t.status === status).filter(t => {
            if (!q) return true;
            const members = state.entries.filter(e => e.status === 'confirmed' && e.team_id === t.id)
                .map(m => m.real_name).join(' ');
            return (String(t.name) + ' ' + String(t.invite_code) + ' ' + members).toLowerCase().indexOf(q) >= 0;
        });

        if (!rows.length) {
            host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-users-slash"></i>' +
                '<p>' + (state.teams.length ? '没有符合条件的队伍。' : '这个赛季还没有队伍。') + '</p></div>';
            return;
        }

        const membersOf = id => state.entries.filter(e => e.status === 'confirmed' && e.team_id === id);
        host.innerHTML = '<div class="tt-table-wrap"><table class="tt-table tt-admin-table">' +
            '<thead><tr><th scope="col">队伍</th><th scope="col">邀请码</th><th scope="col">成员</th>' +
            '<th scope="col">状态</th><th scope="col">操作</th></tr></thead><tbody>' +
            rows.map(t => {
                const members = membersOf(t.id);
                const statusLabel = t.status === 'locked' ? '已锁定' : (t.status === 'dissolved' ? '已解散' : '招人中');
                const short = members.length > 0 && members.length < 3;
                return '<tr data-team="' + escapeHtml(t.id) + '">' +
                    '<td class="tt-name" data-label="队伍">' + escapeHtml(t.name) + '</td>' +
                    '<td data-label="邀请码"><code class="tt-admin-code">' + escapeHtml(t.invite_code || '—') + '</code></td>' +
                    '<td data-label="成员">' + (members.length
                        ? members.map(m => escapeHtml(m.real_name)).join('、')
                        : '<span class="tt-admin-hint">还没有队员</span>') +
                    (members.length ? ' <span class="tt-admin-hint">（' + members.length + ' 人' +
                        (short ? '，不足 3 人' : '') + '）</span>' : '') + '</td>' +
                    '<td data-label="状态"><span class="tt-admin-state ' +
                    (t.status === 'forming' ? 'is-on' : 'is-off') + '">' + statusLabel + '</span></td>' +
                    '<td data-label="操作"><div class="tt-admin-actions">' +
                    '<button type="button" class="btn btn-secondary btn-sm" data-team-act="copy">复制邀请码</button>' +
                    '<button type="button" class="btn btn-secondary btn-sm" data-team-act="rename">改名</button>' +
                    (t.status === 'dissolved'
                        ? ''
                        : (t.status === 'forming'
                            ? '<button type="button" class="btn btn-secondary btn-sm" data-team-act="lock">锁定</button>'
                            : '<button type="button" class="btn btn-secondary btn-sm" data-team-act="unlock">解锁</button>')) +
                    (t.status === 'dissolved' ? '' :
                        '<button type="button" class="btn btn-secondary btn-sm is-danger" data-team-act="dissolve">解散</button>') +
                    '</div></td>' +
                    '</tr>';
            }).join('') + '</tbody></table></div>';

        host.querySelectorAll('[data-team]').forEach(tr => {
            const id = tr.getAttribute('data-team');
            tr.querySelectorAll('[data-team-act]').forEach(btn => {
                btn.addEventListener('click', () => teamAction(btn, id, btn.getAttribute('data-team-act')));
            });
        });
    }

    async function teamAction(btn, id, act) {
        if (btn.disabled) return;
        if (lockedSeason()) { setMsg(msg('season_closed'), 'error'); return; }
        const team = state.teams.find(t => t.id === id);
        if (!team) return;

        if (act === 'copy') {
            const code = String(team.invite_code || '');
            if (!code) { setMsg('这支队伍没有邀请码。', 'error'); return; }
            try {
                await navigator.clipboard.writeText(code);
                setMsg('邀请码 ' + code + ' 已复制，可以直接发给队长。', 'ok');
            } catch (e) {
                // 剪贴板要 https 与授权；拿不到就把码亮出来让人手抄
                setMsg('邀请码：' + code, 'ok');
            }
            return;
        }

        if (act === 'rename') {
            // 就地改：把队名那格换成输入框，比浏览器的 prompt 弹窗更适合手机
            const tr = btn.closest('tr');
            const cell = tr && tr.querySelector('td[data-label="队伍"]');
            if (!cell) return;
            if (cell.querySelector('input')) return;
            cell.innerHTML = '<input class="tt-admin-inline" name="team_name" value="' +
                escapeHtml(team.name) + '" aria-label="队名" maxlength="24">' +
                '<div class="tt-admin-actions" style="margin-top:6px;">' +
                '<button type="button" class="btn btn-primary btn-sm" data-team-save>保存</button>' +
                '<button type="button" class="btn btn-secondary btn-sm" data-team-cancel>取消</button></div>';
            const input = cell.querySelector('input');
            input.focus();
            input.select();
            const save = async () => {
                const name = input.value.trim();
                if (name.length < 2) { setMsg('队名至少 2 个字。', 'error'); input.focus(); return; }
                busy(cell.querySelector('[data-team-save]'), true, '保存中…');
                const res = await callPlain('committee_update_team', { p_team: id, p_name: name });
                if (!res.ok) { setMsg(msg(res.code), 'error'); await reload(); return; }
                setMsg('队名已更新。', 'ok');
                await reload();
            };
            cell.querySelector('[data-team-save]').addEventListener('click', save);
            cell.querySelector('[data-team-cancel]').addEventListener('click', () => renderTeams());
            input.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); save(); }
                if (e.key === 'Escape') renderTeams();
            });
            return;
        }

        if (act === 'dissolve') {
            if (!confirmTwice(btn, '确认解散？',
                '再点一次「确认解散」，「' + team.name + '」的队员会一起被撤下团体报名。')) return;
            busy(btn, true, '解散中…');
            const res = await callPlain('committee_update_team', { p_team: id, p_status: 'dissolved' });
            busy(btn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg('队伍已解散。', 'ok');
            await reload();
            return;
        }

        const next = act === 'lock' ? 'locked' : 'forming';
        busy(btn, true, '处理中…');
        const res = await callPlain('committee_update_team', { p_team: id, p_status: next });
        busy(btn, false);
        if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
        setMsg(next === 'locked' ? '队伍已锁定，不能再进人。' : '队伍已解锁。', 'ok');
        await reload();
    }

    /* ---------------- 账号与权限 ---------------- */

    /** 一个账号在「当前届次」的报名情况：单打 / 团体 / 是否队长 */
    function userSeasonInfo(u) {
        const mine = state.entries.filter(e => String(e.user_id) === String(u.id) && e.status === 'confirmed');
        const singles = mine.find(e => e.event === 'singles') || null;
        const teamEntry = mine.find(e => e.event === 'team') || null;
        const team = teamEntry ? (state.teams.find(t => t.id === teamEntry.team_id) || null) : null;
        return {
            entries: mine,
            singles,
            teamEntry,
            team,
            captain: !!(team && String(team.captain_id) === String(u.id)),
            teamName: team ? team.name : (teamEntry ? '队伍已解散' : '')
        };
    }

    function fmtDay(v) {
        const s = String(v || '');
        return s ? s.slice(0, 10) : '';
    }

    function fmtDayTime(v) {
        const s = String(v || '');
        return s ? s.slice(0, 16).replace('T', ' ') : '';
    }

    /** 生成一个易读但足够随机的临时密码（去掉 0/O/1/l/I 这类容易抄错的字符） */
    function tempPassword(len) {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
        const n = len || 12;
        let out = '';
        try {
            const buf = new Uint32Array(n);
            if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(buf);
            else for (let i = 0; i < n; i++) buf[i] = Math.floor(Math.random() * 4294967296);
            for (let i = 0; i < n; i++) out += chars[buf[i] % chars.length];
        } catch (e) {
            for (let i = 0; i < n; i++) out += chars[Math.floor(Math.random() * chars.length)];
        }
        return out;
    }

    async function copyText(text) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (e) { /* 落到 execCommand */ }
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return ok;
        } catch (e) { return false; }
    }

    function renderUserSummary() {
        const host = document.getElementById('adminUserSummary');
        if (!host) return;
        const total = state.users.length;
        const admins = state.users.filter(u => u.is_admin).length;
        let joined = 0, captains = 0;
        state.users.forEach(u => {
            const info = userSeasonInfo(u);
            if (info.entries.length) joined++;
            if (info.captain) captains++;
        });
        const idle = Math.max(total - joined, 0);
        const resets = state.resetRequests.filter(r => r.status === 'pending').length;
        host.innerHTML = '<div class="tt-admin-metrics">' +
            metric('账号', total, '个') +
            metric('管理员', admins, '人') +
            metric('本届已报名', joined, '人') +
            metric('本届未报名', idle, '人', idle ? '还没报名' : '全员到齐', idle ? 'attention' : '') +
            metric('队长', captains, '人') +
            metric('待处理找回', resets, '条', resets ? '需要处理' : '没有新申请', resets ? 'attention' : '') +
            '</div>';
    }

    function renderUserFilters(counts) {
        const host = document.getElementById('adminUserFilters');
        if (!host) return;
        chipbar(host, USER_VIEW_TABS.map(t => Object.assign({}, t, { count: counts[t.key] })),
            state.filters.userView, key => {
                state.filters.userView = key;
                renderUsers();
            });
    }

    function renderUsers() {
        const host = document.getElementById('adminUsers');
        if (!host) return;
        const q = state.filters.users.trim().toLowerCase();
        const view = state.filters.userView;
        const sort = state.filters.userSort;
        const session = TT_AUTH.getSession() || {};

        let rows = state.users.map(u => Object.assign({}, u, { info: userSeasonInfo(u) }));
        const counts = {
            all: rows.length,
            admins: rows.filter(u => u.is_admin).length,
            members: rows.filter(u => u.info.entries.length).length,
            none: rows.filter(u => !u.info.entries.length).length,
            captains: rows.filter(u => u.info.captain).length
        };
        renderUserSummary();
        renderUserFilters(counts);

        rows = rows.filter(u => {
            if (view === 'admins') return u.is_admin;
            if (view === 'members') return u.info.entries.length > 0;
            if (view === 'none') return u.info.entries.length === 0;
            if (view === 'captains') return u.info.captain;
            return true;
        }).filter(u => !q || (String(u.username) + ' ' + String(u.display_name)).toLowerCase().indexOf(q) >= 0);

        const byName = (a, b) => String(a.username).localeCompare(String(b.username), 'zh-Hans-CN');
        if (sort === 'recent') rows.sort((a, b) =>
            String(b.last_sign_in_at || '').localeCompare(String(a.last_sign_in_at || '')) || byName(a, b));
        else if (sort === 'entries') rows.sort((a, b) => (b.info.entries.length - a.info.entries.length) || byName(a, b));
        else if (sort === 'name') rows.sort(byName);
        else rows.sort((a, b) => (b.is_admin ? 1 : 0) - (a.is_admin ? 1 : 0) || byName(a, b));

        if (!rows.length) {
            host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-user"></i><p>没有符合条件的账号。</p></div>';
            return;
        }

        host.innerHTML = '<div class="tt-table-wrap"><table class="tt-table tt-admin-table">' +
            '<thead><tr><th scope="col">账号</th><th scope="col">本届报名</th>' +
            '<th scope="col">注册</th><th scope="col">最近登录</th><th scope="col">权限</th><th scope="col">操作</th></tr></thead><tbody>' +
            rows.map(u => {
                const self = String(u.id) === String(session.id);
                const info = u.info;
                const open = String(state.openUser || '') === String(u.id);
                const signup = info.singles
                    ? '<span class="tt-type-pill">单打</span>' : '';
                const teamBit = info.teamEntry
                    ? '<span class="tt-admin-team-chip">' + escapeHtml(info.teamName || '团体') +
                      (info.captain ? '<em>队长</em>' : '') + '</span>'
                    : '';
                const joinCell = (signup || teamBit)
                    ? signup + teamBit
                    : '<span class="tt-admin-hint">本届未报名</span>';
                return '<tr data-user="' + escapeHtml(u.id) + '" class="tt-admin-user-row' + (open ? ' is-open' : '') + '">' +
                    '<td class="tt-name" data-label="账号"><strong>' + escapeHtml(u.username) + '</strong>' +
                    (self ? ' <span class="tt-admin-hint">（你）</span>' : '') +
                    '<span class="tt-admin-user-sub">' + escapeHtml(u.display_name || '') + '</span></td>' +
                    '<td data-label="本届报名">' + joinCell + '</td>' +
                    '<td data-label="注册">' + escapeHtml(fmtDay(u.created_at) || '—') + '</td>' +
                    '<td data-label="最近登录">' + escapeHtml(fmtDayTime(u.last_sign_in_at) || '—') + '</td>' +
                    '<td data-label="权限">' + (u.is_admin
                        ? '<span class="tt-admin-state is-on">管理员</span>'
                        : '<span class="tt-admin-state is-off">普通账号</span>') + '</td>' +
                    '<td data-label="操作"><div class="tt-admin-actions">' +
                    '<button type="button" class="btn btn-secondary btn-sm" data-user-toggle="' + escapeHtml(u.id) + '">' +
                    (open ? '收起' : '详情') + '</button>' +
                    (u.is_admin
                        ? '<button type="button" class="btn btn-secondary btn-sm' + (self ? ' is-disabled' : ' is-danger') +
                          '" data-user-act="demote"' + (self ? ' disabled title="不能撤销自己"' : '') + '>撤销</button>'
                        : '<button type="button" class="btn btn-secondary btn-sm" data-user-act="promote">设为管理员</button>') +
                    '</div></td></tr>' +
                    '<tr class="tt-admin-user-detail' + (open ? ' is-open' : '') + '" data-detail="' + escapeHtml(u.id) + '">' +
                    '<td colspan="6">' + userDetailHtml(u, info) + '</td></tr>';
            }).join('') + '</tbody></table></div>';

        host.querySelectorAll('[data-user-toggle]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-user-toggle');
                state.openUser = String(state.openUser || '') === String(id) ? '' : id;
                renderUsers();
            });
        });

        host.querySelectorAll('[data-rename-save]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-rename-save');
                const input = host.querySelector('[data-rename-input="' + id + '"]');
                renameUser(btn, id, input);
            });
        });

        host.querySelectorAll('[data-user-reset]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-user-reset');
                const input = host.querySelector('[data-reset-pass="' + id + '"]');
                const out = host.querySelector('[data-reset-result="' + id + '"]');
                resetUserPassword(btn, id, input, out);
            });
        });

        host.querySelectorAll('[data-copy-pass]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.getAttribute('data-copy-pass');
                const input = host.querySelector('[data-reset-pass="' + id + '"]');
                const out = host.querySelector('[data-reset-result="' + id + '"]');
                const pass = input ? input.value.trim() : '';
                if (!pass) { setMsg(out, '先点「重置密码」生成临时密码，或手动填一个。', 'error'); return; }
                const ok = await copyText(pass);
                setMsg(out, ok ? '临时密码已复制。' : '复制没有成功，请手动选中复制。', ok ? 'ok' : 'error');
            });
        });

        host.querySelectorAll('[data-user-signout]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-user-signout');
                const out = host.querySelector('[data-reset-result="' + id + '"]');
                signOutUser(btn, id, out);
            });
        });

        host.querySelectorAll('[data-user-act]').forEach(btn => {
            const id = btn.getAttribute('data-user');
            const tr = btn.closest('tr');
            const uid = (tr && tr.getAttribute('data-user')) || '';
            btn.addEventListener('click', () => userAction(btn, uid, btn.getAttribute('data-user-act') === 'promote'));
        });
    }

    /** 找回密码申请列表 */
    function renderResetRequests() {
        const host = document.getElementById('adminResetRequests');
        const sum = document.getElementById('adminResetSummary');
        if (!host) return;
        const list = state.resetRequests || [];
        const pending = list.filter(r => r.status === 'pending').length;
        if (sum) {
            sum.textContent = list.length
                ? ('共 ' + list.length + ' 条申请，其中 ' + pending + ' 条待处理。')
                : '还没有找回密码申请。';
        }
        if (!list.length) {
            host.innerHTML = '<div class="tt-empty"><i class="fa-solid fa-key"></i>' +
                '<p>暂时没有找回密码申请。选手在登录页提交后会出现在这里。</p></div>';
            return;
        }
        host.innerHTML = '<div class="tt-admin-reset-list">' + list.map(r => {
            const isPending = r.status === 'pending';
            const statusText = r.status === 'pending' ? '待处理' : (r.status === 'handled' ? '已处理' : '已拒绝');
            const chip = '<span class="tt-admin-chip ' + (isPending ? 'is-test' : (r.status === 'handled' ? 'is-open' : 'is-locked')) + '">' + statusText + '</span>';
            const who = r.display_name ? ('<span class="tt-admin-hint">' + escapeHtml(r.display_name) + '</span>') : '';
            const contactEmail = (r.contact_email && r.contact_email !== r.contact)
                ? '<span class="tt-admin-hint">注册邮箱：' + escapeHtml(r.contact_email) + '</span>' : '';
            const actions = isPending
                ? '<div class="tt-admin-actions">' +
                  (r.user_id
                      ? '<button type="button" class="btn btn-primary btn-sm" data-reset-request="' + escapeHtml(r.id) +
                        '" data-request-user="' + escapeHtml(r.user_id) + '">生成临时密码并重置</button>'
                      : '<span class="tt-admin-hint">这个用户名没有对应账号，无法直接重置。</span>') +
                  '<button type="button" class="btn btn-secondary btn-sm" data-resolve-request="' + escapeHtml(r.id) + '" data-resolve-status="handled">标记已处理</button>' +
                  '<button type="button" class="btn btn-secondary btn-sm is-danger" data-resolve-request="' + escapeHtml(r.id) + '" data-resolve-status="rejected">拒绝</button>' +
                  '</div>'
                : '<p class="tt-admin-hint">处理时间：' + escapeHtml(fmtDayTime(r.handled_at) || '—') + '</p>';
            return '<div class="tt-admin-reset-card' + (isPending ? ' is-pending' : '') + '" data-request-card="' + escapeHtml(r.id) + '">' +
                '<div class="tt-admin-reset-head"><strong>' + escapeHtml(r.username) + '</strong>' + who + chip + '</div>' +
                '<p class="tt-admin-hint">联系方式：' + escapeHtml(r.contact) + ' · 提交：' + escapeHtml(fmtDayTime(r.created_at) || '—') +
                (r.last_sign_in_at ? ' · 最近登录：' + escapeHtml(fmtDayTime(r.last_sign_in_at)) : '') + '</p>' +
                contactEmail +
                (r.note ? '<p class="tt-admin-hint">补充说明：' + escapeHtml(r.note) + '</p>' : '') +
                actions +
                '<div class="tt-form-msg" data-request-msg="' + escapeHtml(r.id) + '" role="status" aria-live="polite"></div>' +
                '</div>';
        }).join('') + '</div>';

        host.querySelectorAll('[data-reset-request]').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (btn.disabled) return;
                const rid = btn.getAttribute('data-reset-request');
                const uid = btn.getAttribute('data-request-user');
                const out = host.querySelector('[data-request-msg="' + rid + '"]');
                if (!confirmTwice(btn, '确认重置？', '再点一次「确认重置」，将为该账号生成临时密码并让旧登录失效。')) return;
                const pass = tempPassword(12);
                busy(btn, true, '重置中…');
                const res = await callPlain('admin_reset_password', {
                    p_user: uid, p_password: pass, p_request: rid
                });
                busy(btn, false);
                if (!res.ok) { setMsg(out, msg(res.code), 'error'); return; }
                const req = state.resetRequests.find(r => String(r.id) === String(rid));
                if (req) req.status = 'handled';
                setMsg(out, '临时密码：' + pass + '（请让选手登录后立即修改）', 'ok');
                await copyText(pass);
                btn.disabled = true;
                const card = btn.closest('.tt-admin-reset-card');
                if (card) {
                    card.classList.remove('is-pending');
                    const chip = card.querySelector('.tt-admin-chip');
                    if (chip) { chip.className = 'tt-admin-chip is-open'; chip.textContent = '已处理'; }
                    card.querySelectorAll('[data-reset-request], [data-resolve-request]').forEach(b => b.remove());
                }
                const left = state.resetRequests.filter(r => r.status === 'pending').length;
                if (sum) sum.textContent = '共 ' + state.resetRequests.length + ' 条申请，其中 ' + left + ' 条待处理。';
                renderUserSummary();
            });
        });

        host.querySelectorAll('[data-resolve-request]').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (btn.disabled) return;
                const rid = btn.getAttribute('data-resolve-request');
                const status = btn.getAttribute('data-resolve-status');
                const out = host.querySelector('[data-request-msg="' + rid + '"]');
                if (status === 'rejected' && !confirmTwice(btn, '确认拒绝？', '再点一次「确认拒绝」，这条申请会标记为已拒绝。')) return;
                busy(btn, true, '处理中…');
                const res = await callPlain('admin_resolve_reset_request', {
                    p_request: rid, p_status: status
                });
                busy(btn, false);
                if (!res.ok) { setMsg(out, msg(res.code), 'error'); return; }
                await reload();
            });
        });
    }

    /** 展开行：改显示名 + 本届每一条报名（含项目、队伍、来源、状态、时间） */
    function userDetailHtml(u, info) {
        const list = info.entries.length
            ? '<ul class="tt-admin-user-entries">' + info.entries.map(e =>
                '<li>' +
                '<span class="tt-type-pill">' + escapeHtml(ttEventLabel(e.event)) + '</span>' +
                '<span>' + escapeHtml(e.real_name) + ' · ' + escapeHtml([e.grade, e.class_name].filter(Boolean).join(' ')) + '</span>' +
                (e.event === 'team' ? '<span class="tt-admin-hint">' + escapeHtml(info.teamName || '未编队') + '</span>' : '') +
                '<span class="tt-admin-hint">' + escapeHtml(e.source === 'committee' ? '组委会代报' : '本人报名') + '</span>' +
                '<span class="tt-admin-hint">' + escapeHtml(e.status === 'confirmed' ? '有效' : '已移除') + '</span>' +
                '<span class="tt-admin-hint">' + escapeHtml(fmtDay(e.created_at)) + '</span>' +
                '</li>').join('') + '</ul>'
            : '<p class="tt-admin-hint">本届还没有报名。</p>';
        const self = String((TT_AUTH.getSession() || {}).id || '') === String(u.id);
        return '<div class="tt-admin-user-detail-inner">' +
            '<div class="tt-admin-inline-pair">' +
            '<label class="tt-admin-inline-label">显示名' +
            '<input class="tt-admin-inline" type="text" maxlength="24" data-rename-input="' + escapeHtml(u.id) + '" value="' + escapeHtml(u.display_name || '') + '">' +
            '</label>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-rename-save="' + escapeHtml(u.id) + '">保存显示名</button>' +
            '</div>' +
            '<p class="tt-admin-hint">最近登录：' + escapeHtml(fmtDayTime(u.last_sign_in_at) || '没有记录') +
            ' · 累计有效报名 ' + (u.entries || 0) + ' 条' +
            (u.contact_email ? ' · 联系邮箱：' + escapeHtml(u.contact_email) : '') + '</p>' +
            '<div class="tt-admin-inline-pair">' +
            '<label class="tt-admin-inline-label">临时密码' +
            '<input class="tt-admin-inline" type="text" maxlength="72" autocomplete="new-password" data-reset-pass="' + escapeHtml(u.id) + '" placeholder="留空自动生成（至少 8 位）">' +
            '</label>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-user-reset="' + escapeHtml(u.id) + '">重置密码</button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-copy-pass="' + escapeHtml(u.id) + '">复制</button>' +
            '</div>' +
            '<p class="tt-admin-hint">重置后旧登录会失效。把临时密码当面或私聊发给本人，并提醒登录后立即改密码。</p>' +
            '<div class="tt-form-msg" data-reset-result="' + escapeHtml(u.id) + '" role="status" aria-live="polite"></div>' +
            '<div class="tt-admin-actions" style="margin-top:8px;">' +
            '<button type="button" class="btn btn-secondary btn-sm' + (self ? ' is-disabled' : ' is-danger') +
            '" data-user-signout="' + escapeHtml(u.id) + '"' + (self ? ' disabled title="不能强制自己下线"' : '') + '>强制下线</button>' +
            '</div>' +
            '<h4 class="tt-admin-user-detail-title">本届报名</h4>' +
            list +
            '</div>';
    }

    async function renameUser(btn, id, input) {
        if (!input || btn.disabled) return;
        const name = input.value.trim();
        if (!name || name.length > 24) {
            input.classList.add('is-invalid');
            setMsg('显示名需要 1–24 个字符。', 'error');
            input.focus();
            return;
        }
        input.classList.remove('is-invalid');
        busy(btn, true, '保存中…');
        const res = await callPlain('admin_update_user', { p_user: id, p_display_name: name });
        busy(btn, false);
        if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
        setMsg('显示名已更新。', 'ok');
        await reload();
    }

    async function resetUserPassword(btn, id, input, out) {
        if (btn.disabled) return;
        let pass = input ? input.value.trim() : '';
        if (pass && (pass.length < 8 || pass.length > 72)) {
            if (input) { input.classList.add('is-invalid'); input.focus(); }
            setMsg(out, '密码需要 8–72 位。', 'error');
            return;
        }
        if (!pass) pass = tempPassword(12);

        if (!confirmTwice(btn, '确认重置？',
            '再点一次「确认重置」。「' + (input ? pass : '') + '」将作为临时密码，该账号会被强制下线。')) return;

        if (input) input.classList.remove('is-invalid');
        busy(btn, true, '重置中…');
        const res = await callPlain('admin_reset_password', {
            p_user: id, p_password: pass, p_request: null
        });
        busy(btn, false);
        if (!res.ok) { setMsg(out, msg(res.code), 'error'); return; }
        if (input) input.value = pass;
        setMsg(out, '临时密码：' + pass + '（请让选手登录后立即修改）', 'ok');
        await copyText(pass);
    }

    async function signOutUser(btn, id, out) {
        if (btn.disabled) return;
        if (!confirmTwice(btn, '确认下线？', '再点一次「确认下线」，该账号在所有设备上的登录都会失效。')) return;
        busy(btn, true, '下线中…');
        const res = await callPlain('admin_sign_out_user', { p_user: id });
        busy(btn, false);
        if (!res.ok) { setMsg(out, msg(res.code), 'error'); return; }
        setMsg(out, '已强制下线；对方重新登录即可。', 'ok');
    }

    /** 危险操作统一用两步确认：第一次点变文案，5 秒内再点才真的执行 */
    function confirmTwice(btn, label, hint) {
        if (btn.dataset.confirm === '1') { clearTimeout(btn._t); btn.dataset.confirm = ''; return true; }
        if (!btn.dataset.idleLabel) btn.dataset.idleLabel = btn.innerHTML;
        btn.dataset.confirm = '1';
        btn.textContent = label;
        setMsg(hint, 'error');
        clearTimeout(btn._t);
        btn._t = setTimeout(() => {
            if (!btn.isConnected) return;
            btn.dataset.confirm = '';
            btn.innerHTML = btn.dataset.idleLabel;
        }, 5000);
        return false;
    }

    async function userAction(btn, id, promote) {
        if (btn.disabled) return;
        const user = state.users.find(u => String(u.id) === String(id));
        if (!user) return;
        if (!promote && !confirmTwice(btn, '确认撤销？',
            '再点一次「确认撤销」，「' + user.username + '」就会失去代报与改名单的权限。')) return;
        busy(btn, true, promote ? '授予中…' : '撤销中…');
        const res = await callPlain('admin_set_admin', { p_user: id, p_admin: promote });
        busy(btn, false);
        if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
        setMsg(promote ? '已设为管理员。' : '已撤销管理员权限。', 'ok');
        await reload();
    }

    function renderAccountMode() {
        const host = document.getElementById('adminAccountMode');
        if (!host) return;
        const options = [
            { value: 'public', title: '对外版（一人一号）', desc: '同一真名 + 年级 + 班级，在同一项目里只能有一条有效报名。正式报名前用这个。' },
            { value: 'beta', title: '内测版（一人多号）', desc: '放开同名同班检查，方便一个人开几个号把流程走一遍。' }
        ];
        host.innerHTML = options.map(o =>
            '<button type="button" class="tt-admin-choice-item' + (state.accountMode === o.value ? ' active' : '') +
            '" role="radio" aria-checked="' + (state.accountMode === o.value ? 'true' : 'false') +
            '" data-mode="' + o.value + '">' +
            '<span class="tt-admin-choice-title">' + escapeHtml(o.title) +
            '<i class="fa-solid fa-circle-check" aria-hidden="true"></i></span>' +
            '<span class="tt-admin-choice-desc">' + escapeHtml(o.desc) + '</span>' +
            '</button>').join('');

        host.querySelectorAll('[data-mode]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const mode = btn.getAttribute('data-mode');
                if (mode === state.accountMode || btn.disabled) return;
                btn.disabled = true;
                const res = await callPlain('admin_set_account_mode', { p_mode: mode });
                btn.disabled = false;
                if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
                state.accountMode = mode;
                renderAccountMode();
                setMsg('已切换到' + (mode === 'beta' ? '内测版' : '对外版') + '。', 'ok');
            });
        });
    }

    /* ---------------- 赛季 ---------------- */

    function renderSeasons() {
        const host = document.getElementById('adminSeasons');
        if (!host) return;
        if (!state.seasons.length) {
            host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-layer-group"></i>' +
                '<p>还没有赛季记录。多半是线上数据库还是上一版脚本——到「连接自检」看看缺什么。</p></div>';
            return;
        }
        host.innerHTML = '<div class="tt-admin-season-list">' + state.seasons.map(s => {
            const isCurrent = state.active === s.id;
            const isViewing = state.season === s.id;
            return '<div class="tt-admin-season' + (isViewing ? ' is-viewing' : '') + '" data-season-row="' + escapeHtml(s.id) + '">' +
                '<div class="tt-admin-season-main">' +
                '<span class="tt-admin-season-id">' + escapeHtml(s.id) + '</span>' +
                '<span class="tt-admin-season-name">' + escapeHtml(s.name) + '</span>' +
                '<span class="tt-admin-chips">' +
                (isCurrent ? '<span class="tt-admin-chip is-active">当前赛季</span>' : '') +
                (isViewing ? '<span class="tt-admin-chip">正在查看</span>' : '') +
                (s.is_test ? '<span class="tt-admin-chip is-test">测试</span>' : '') +
                (s.is_archived ? '<span class="tt-admin-chip is-locked">已封存</span>' : '') +
                (s.is_open ? '<span class="tt-admin-chip is-open">报名开放</span>' : '<span class="tt-admin-chip">报名关闭</span>') +
                '</span></div>' +
                '<div class="tt-admin-season-meta">' +
                '<span><i class="fa-regular fa-calendar" aria-hidden="true"></i> ' +
                (s.open_date || '未设开始') + ' 至 ' + (s.close_date || '未设截止') + '</span>' +
                '<span><i class="fa-solid fa-user-group" aria-hidden="true"></i> ' + (s.entries || 0) + ' 条报名 · ' +
                (s.teams || 0) + ' 支队伍</span>' +
                (s.note ? '<span><i class="fa-regular fa-note-sticky" aria-hidden="true"></i> ' + escapeHtml(s.note) + '</span>' : '') +
                '</div>' +
                '<div class="tt-admin-actions">' +
                '<button type="button" class="btn btn-secondary btn-sm" data-season-act="view">查看名单</button>' +
                (isCurrent ? '' : '<button type="button" class="btn btn-secondary btn-sm" data-season-act="activate">设为当前</button>') +
                '<button type="button" class="btn btn-secondary btn-sm" data-season-act="toggle-open">' +
                (s.is_open ? '关闭报名' : '开放报名') + '</button>' +
                '<button type="button" class="btn btn-secondary btn-sm" data-season-act="toggle-archive">' +
                (s.is_archived ? '解除封存' : '封存') + '</button>' +
                (s.is_test
                    ? '<button type="button" class="btn btn-secondary btn-sm is-danger" data-season-act="clear">清空数据</button>'
                    : '') +
                '</div></div>';
        }).join('') + '</div>';

        host.querySelectorAll('[data-season-row]').forEach(row => {
            const id = row.getAttribute('data-season-row');
            row.querySelectorAll('[data-season-act]').forEach(btn => {
                btn.addEventListener('click', () => seasonAction(btn, id, btn.getAttribute('data-season-act')));
            });
        });
    }

    async function seasonAction(btn, id, act) {
        if (btn.disabled) return;
        const s = state.seasons.find(x => x.id === id);
        if (!s) return;

        if (act === 'view') {
            const sel = document.getElementById('adminSeasonSelect');
            if (sel) { sel.value = id; }
            state.season = id;
            state.seasonMeta = s;
            const url = new URL(window.location.href);
            url.searchParams.set('season', id);
            safeStorage.set('wfls-tt-season', id);
            window.history.replaceState(null, '', url.toString());
            await reload();
            showPane('entries');
            return;
        }

        if (act === 'activate') {
            busy(btn, true, '切换中…');
            const res = await callPlain('admin_set_active_season', { p_season: id });
            busy(btn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg('全站默认届次已切到 ' + id + '。', 'ok');
            await reload();
            return;
        }

        if (act === 'toggle-open') {
            busy(btn, true, '保存中…');
            const res = await callPlain('admin_upsert_season', {
                p_id: s.id, p_name: s.name,
                p_open_date: s.open_date, p_close_date: s.close_date,
                p_is_open: !s.is_open, p_is_test: s.is_test, p_is_archived: s.is_archived,
                p_note: s.note || null
            });
            busy(btn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg(s.is_open ? '报名已关闭。' : '报名已开放。', 'ok');
            await reload();
            return;
        }

        if (act === 'toggle-archive') {
            if (!s.is_archived && !confirmTwice(btn, '确认封存？',
                '封存后这一届名单只读，选手页面会提示已归档。')) return;
            busy(btn, true, '保存中…');
            const res = await callPlain('admin_upsert_season', {
                p_id: s.id, p_name: s.name,
                p_open_date: s.open_date, p_close_date: s.close_date,
                p_is_open: s.is_archived ? s.is_open : false,
                p_is_test: s.is_test, p_is_archived: !s.is_archived,
                p_note: s.note || null
            });
            busy(btn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg(s.is_archived ? '已解除封存。' : '已封存，这份名单从此刻起只读。', 'ok');
            await reload();
            return;
        }

        if (act === 'clear') {
            if (!confirmTwice(btn, '确认清空？',
                '再点一次「确认清空」，「' + s.name + '」的 ' + (s.entries || 0) + ' 条报名和 ' +
                (s.teams || 0) + ' 支队伍会被删掉，不可撤销。')) return;
            busy(btn, true, '清空中…');
            const res = await callPlain('admin_clear_season', { p_season: id });
            busy(btn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg('已清空：' + (res.entries || 0) + ' 条报名、' + (res.teams || 0) + ' 支队伍。', 'ok');
            await reload();
        }
    }

    /* ---------------- 连接自检 ---------------- */

    /**
     * 报名失败的头号原因不是选手操作，而是线上库还停在上一版脚本：
     * 没有 public.seasons、entries/teams 没有 season 列、函数没有 p_season。
     * 这三项在页面上直接列出来，组委会一眼就能判断「要不要去跑一次建表脚本」。
     */
    function renderCheckup() {
        const host = document.getElementById('adminCheckup');
        if (!host) return;
        const caps = state.caps || {};
        const dot = document.getElementById('adminTabDotCheckup');
        const rows = [
            {
                key: 'sdk', name: '账号服务',
                ok: !caps.unknown, text: '浏览器能连上账号服务',
                bad: '连不上账号服务：多半是网络把 CDN 拦了，或本机离线'
            },
            {
                key: 'seasonColumn', name: '名单带届次',
                ok: !!caps.seasonColumn,
                text: '报名与队伍都记录了所属届次',
                bad: '名单表还没有届次字段，所有届次共用一份名单'
            },
            {
                key: 'seasonsTable', name: '赛季表',
                ok: !!caps.seasonsTable,
                text: '可以开关报名、封存、建测试赛季',
                bad: '没有赛季表：报名开关与封存用不了'
            }
        ];
        const needFix = rows.filter(r => !r.ok && !caps.unknown);
        if (dot) dot.hidden = !needFix.length;

        host.innerHTML = rows.map(r =>
            '<div class="tt-admin-check is-' + (r.ok ? 'ok' : (caps.unknown ? 'unknown' : 'bad')) + '">' +
            '<i class="fa-solid fa-' + (r.ok ? 'circle-check' : (caps.unknown ? 'circle-question' : 'circle-xmark')) + '" aria-hidden="true"></i>' +
            '<div><strong>' + escapeHtml(r.name) + '</strong><br>' + escapeHtml(r.ok ? r.text : r.bad) + '</div>' +
            '</div>').join('') +
            (caps.unknown
                ? '<p class="tt-admin-checkup-note">这次没查到结果（网络问题）。点下面的「重新检查」再试一次。</p>'
                : (needFix.length
                    ? '<p class="tt-admin-checkup-note is-bad">有 ' + needFix.length + ' 项要修：照下面的三步走一遍。' +
                      (caps.seasonColumn ? '' : '目前只有正在进行的届次能报名，测试赛季与往届切换会提示「还没开通」。') + '</p>'
                    : '<p class="tt-admin-checkup-note is-ok">三项都正常，报名、建队、赛季管理都能用。</p>'));
    }

    /* ---------------- 分页签与筛选 ---------------- */

    function renderTabCounts() {
        const ce = document.getElementById('adminTabCountEntries');
        const ct = document.getElementById('adminTabCountTeams');
        if (ce) ce.textContent = confirmedEntries().length || '';
        if (ct) ct.textContent = state.teams.filter(t => t.status !== 'dissolved').length || '';
    }

    function showPane(name) {
        const tabs = Array.from(document.querySelectorAll('[data-admin-tab]'));
        const panes = Array.from(document.querySelectorAll('[data-admin-pane]'));
        if (!tabs.length) return;
        tabs.forEach(t => {
            const on = t.getAttribute('data-admin-tab') === name;
            t.classList.toggle('active', on);
            t.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        panes.forEach(p => { p.hidden = p.getAttribute('data-admin-pane') !== name; });
        safeStorage.set('wfls-tt-admin-tab', name);
        // 分区切走时把提示清掉，避免上一区的红字留在下一区
        setMsg('');
    }

    function bindTabs() {
        const tabs = Array.from(document.querySelectorAll('[data-admin-tab]'));
        if (!tabs.length) return;
        tabs.forEach(t => t.addEventListener('click', () => showPane(t.getAttribute('data-admin-tab'))));
        const saved = safeStorage.get('wfls-tt-admin-tab');
        if (saved && tabs.some(t => t.getAttribute('data-admin-tab') === saved)) showPane(saved);
    }

    function bindFilters() {
        const bind = (id, key, rerender, evt) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener(evt || 'input', () => {
                state.filters[key] = el.value;
                rerender();
            });
        };
        bind('adminFilter', 'entries', renderEntries);
        bind('adminTeamFilter', 'teams', renderTeams);
        bind('adminUserFilter', 'users', renderUsers);

        const sort = document.getElementById('adminUserSort');
        if (sort) sort.addEventListener('change', () => {
            state.filters.userSort = sort.value;
            renderUsers();
        });

        const refresh = document.getElementById('adminRefresh');
        if (refresh) {
            refresh.addEventListener('click', async () => {
                busy(refresh, true, '刷新中…');
                if (typeof TT_AUTH.invalidateCaps === 'function') TT_AUTH.invalidateCaps();
                await reload();
                busy(refresh, false);
                setMsg('数据已刷新。', 'ok');
            });
        }

        const recheck = document.getElementById('adminRecheck');
        if (recheck) {
            recheck.addEventListener('click', async () => {
                busy(recheck, true, '检查中…');
                if (typeof TT_AUTH.invalidateCaps === 'function') TT_AUTH.invalidateCaps();
                state.caps = (typeof TT_AUTH.capabilities === 'function') ? await TT_AUTH.capabilities() : null;
                busy(recheck, false);
                renderCheckup();
                setMsg('', 'ok');
            });
        }
    }

    function bindForm() {
        const form = document.getElementById('adminForm');
        if (!form) return;
        const submitBtn = form.querySelector('button[type="submit"]');
        const FIELDS = [
            { key: 'p_real_name', id: 'adminName' },
            { key: 'p_grade', id: 'adminGrade' },
            { key: 'p_class_name', id: 'adminClass' }
        ];
        form.addEventListener('submit', async ev => {
            ev.preventDefault();
            if (submitBtn && submitBtn.disabled) return;
            if (lockedSeason()) { setMsg(msg('season_closed'), 'error'); return; }
            const fd = new FormData(form);
            const payload = {
                p_event: fd.get('event'),
                p_real_name: String(fd.get('realName') || '').trim(),
                p_grade: String(fd.get('grade') || '').trim(),
                p_class_name: String(fd.get('className') || '').trim(),
                p_team_id: fd.get('teamId') || null
            };
            let missing = false;
            FIELDS.forEach(f => {
                const el = document.getElementById(f.id);
                const bad = !payload[f.key];
                if (el) el.classList.toggle('is-invalid', bad);
                if (bad) missing = true;
            });
            if (missing) {
                setMsg(msg('incomplete'), 'error');
                const first = FIELDS.map(f => document.getElementById(f.id)).find((el, i) => el && !payload[FIELDS[i].key]);
                if (first) first.focus();
                return;
            }

            busy(submitBtn, true, '添加中…');
            const res = await call('committee_add_entry', payload);
            busy(submitBtn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg('已添加 ' + payload.p_real_name + '，名单已更新。', 'ok');
            form.reset();
            fillTeamOptions();
            await reload();
        });

        // 有输入就清掉红框与旧提示
        form.querySelectorAll('input, select').forEach(el => {
            el.addEventListener('input', () => el.classList.remove('is-invalid'));
        });
    }

    function bindSeasonForm() {
        const form = document.getElementById('adminSeasonForm');
        if (!form) return;
        const btn = form.querySelector('button[type="submit"]');
        form.addEventListener('submit', async ev => {
            ev.preventDefault();
            if (btn && btn.disabled) return;
            const fd = new FormData(form);
            const id = String(fd.get('id') || '').trim();
            if (!/^[0-9]{4,8}$/.test(id)) { setMsg(msg('bad_season'), 'error'); return; }
            const open = String(fd.get('openDate') || '').trim() || null;
            const close = String(fd.get('closeDate') || '').trim() || null;
            if (open && close && open > close) { setMsg(msg('bad_window'), 'error'); return; }

            busy(btn, true, '保存中…');
            const res = await callPlain('admin_upsert_season', {
                p_id: id,
                p_name: String(fd.get('name') || '').trim() || (id + ' 届'),
                p_open_date: open,
                p_close_date: close,
                p_is_open: !!fd.get('isOpen'),
                p_is_test: !!fd.get('isTest'),
                p_is_archived: !!fd.get('isArchived'),
                p_note: null
            });
            busy(btn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg('赛季 ' + id + ' 已保存。', 'ok');
            await reload();
        });
    }

    /* ---------------- 启动 ---------------- */

    async function mount() {
        const root = document.getElementById('adminRoot');
        if (!root) return;
        state.season = (typeof ttCurrentSeason === 'function') ? ttCurrentSeason() : '2027';

        if (!TT_AUTH.ready()) {
            renderGate('账号服务还没接上，控制台暂时用不了。需要录入名单请直接找组委会。', {
                title: '暂不可用', icon: 'plug-circle-xmark'
            });
            return;
        }

        let session = null;
        try { session = await TT_AUTH.restore(); } catch (e) { session = TT_AUTH.getSession(); }
        if (!session) { gateNoSession(); return; }

        // 只读探测权限，不写入任何数据
        const isAdmin = await TT_AUTH.amIAdmin();
        if (!isAdmin) {
            renderGate('这个账号还不是管理员。需要权限的话，请让现任管理员在控制台的「账号与权限」里给你加上。', {
                title: '没有组委会权限',
                icon: 'shield-halved',
                actions: '<a class="btn btn-secondary btn-sm" href="enroll.html">去报名页</a>' +
                    '<a class="btn btn-secondary btn-sm" href="index.html">回首页</a>'
            });
            return;
        }

        document.getElementById('adminGate').hidden = true;
        root.hidden = false;

        bindTabs();
        bindFilters();
        bindForm();
        bindSeasonForm();

        const exportBtn = document.getElementById('adminExport');
        if (exportBtn) exportBtn.addEventListener('click', () => exportCsv(exportBtn));

        const resetRefresh = document.getElementById('adminResetRefresh');
        if (resetRefresh) resetRefresh.addEventListener('click', async () => {
            if (resetRefresh.disabled) return;
            busy(resetRefresh, true, '刷新中…');
            await reload();
            busy(resetRefresh, false);
        });

        const exportUsersBtn = document.getElementById('adminUserExport');
        if (exportUsersBtn) exportUsersBtn.addEventListener('click', () => exportUsers(exportUsersBtn));

        await reload();
        if (!state.seasons.length && state.caps && !state.caps.seasonsTable) {
            // 老库：这不是错误页面该做的事，直接把人领到自检页看要补什么
            showPane('checkup');
        }
    }

    function init() {
        mount().catch(e => {
            renderGate('控制台加载时出了点问题，刷新页面试试；还不行就找技术组的同学。', {
                title: '加载失败', icon: 'triangle-exclamation'
            });
            if (window.console && console.error) console.error(e);
        });
    }

    return { init, reload };
})();

document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('adminRoot')) TT_ADMIN.init();
});
