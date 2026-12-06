/* ========================================
   admin.js - 组委会控制台

   权限：数据库里的 profiles.is_admin（页面自己只做展示，真正的闸门在 RPC 里）。
   四个分区：
     报名名单  —— 代报、更正、移除 / 恢复、按关键词筛选、导出 CSV
     队伍      —— 改名、锁定、解散
     账号与权限 —— 授予 / 撤销管理员、报名校验强度
     赛季      —— 新建 / 修改、切换当前赛季、清空测试赛季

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
        rpc_failed: '操作没有成功，请稍后再试。',
        empty: '操作没有成功，请稍后再试。'
    };

    let state = {
        season: '2027',
        entries: [],      // 赛季内全部报名（含已移除）
        teams: [],
        seasons: [],
        active: '',
        users: [],
        accountMode: 'public',
        filters: { entries: '', teams: '', users: '' },
        showWithdrawn: false,
        onlyAdmins: false,
        seasonMeta: null
    };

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
        const [entries, teams, usersRes, seasonsRes] = await Promise.all([
            TT_AUTH.fetchSeasonEntries(season),
            TT_AUTH.fetchTeams({ season }),
            callPlain('admin_list_users', {}),
            callPlain('admin_list_seasons', {})
        ]);
        state.entries = entries || [];
        state.teams = teams || [];

        if (usersRes && usersRes.ok) state.users = usersRes.users || [];
        if (seasonsRes && seasonsRes.ok) {
            state.seasons = seasonsRes.seasons || [];
            state.active = seasonsRes.active || '';
            const hit = state.seasons.find(s => s.id === season);
            state.seasonMeta = hit || null;
        }

        // 报名校验强度：config 表里的 account_mode 对已登录用户可读，读不到就退回 public
        state.accountMode = await readAccountMode();

        renderSummary();
        renderEntries();
        renderTeams();
        renderUsers();
        renderSeasons();
        renderAccountMode();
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

    /* ---------------- 概览 ---------------- */

    function renderSummary() {
        const host = document.getElementById('adminSummary');
        if (!host) return;
        const seasonLabel = (state.seasonMeta && state.seasonMeta.name) || (state.season + ' 届');
        const confirmed = state.entries.filter(e => e.status === 'confirmed');
        const singles = confirmed.filter(e => e.event === 'singles');
        const teamMembers = confirmed.filter(e => e.event === 'team');
        const committee = confirmed.filter(e => e.source === 'committee');
        const withdrawn = state.entries.length - confirmed.length;
        const admins = state.users.filter(u => u.is_admin).length;
        const isTest = !!(state.seasonMeta && state.seasonMeta.is_test);
        const locked = !!(state.seasonMeta && state.seasonMeta.is_archived);

        host.innerHTML =
            '<div class="tt-admin-summary-head">' +
            '<div><span class="tt-admin-summary-season">' + escapeHtml(seasonLabel) + '</span>' +
            (isTest ? '<span class="tt-admin-chip is-test">测试赛季</span>' : '') +
            (locked ? '<span class="tt-admin-chip is-locked">已封存</span>' : '') +
            (state.active === state.season ? '<span class="tt-admin-chip is-active">当前赛季</span>' : '') +
            '</div>' +
            '<button type="button" class="btn btn-secondary btn-sm" id="adminExport">' +
            '<i class="fa-solid fa-download" aria-hidden="true"></i> 导出名单</button>' +
            '</div>' +
            '<div class="tt-admin-metrics">' +
            metric('单打', singles.length, '人') +
            metric('团体', state.teams.length, '队', teamMembers.length + ' 人') +
            metric('组委会代报', committee.length, '条') +
            metric('已移除', withdrawn, '条') +
            metric('管理员', admins, '人') +
            '</div>';

        const exportBtn = document.getElementById('adminExport');
        if (exportBtn) exportBtn.addEventListener('click', () => exportCsv(exportBtn));
    }

    function metric(label, value, unit, sub) {
        return '<div class="tt-admin-metric">' +
            '<span class="tt-admin-metric-label">' + escapeHtml(label) + '</span>' +
            '<span class="tt-admin-metric-value">' + escapeHtml(String(value)) +
            '<em>' + escapeHtml(unit || '') + '</em></span>' +
            (sub ? '<span class="tt-admin-metric-sub">' + escapeHtml(sub) + '</span>' : '') +
            '</div>';
    }

    /* ---------------- 报名名单 ---------------- */

    function teamNameOf(id) {
        const t = state.teams.find(x => x.id === id);
        return t ? t.name : '';
    }

    function filteredEntries() {
        const q = state.filters.entries.trim().toLowerCase();
        return state.entries
            .filter(e => state.showWithdrawn || e.status === 'confirmed')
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

    function renderEntries() {
        const host = document.getElementById('adminTable');
        if (!host) return;
        const rows = filteredEntries();
        const stat = document.getElementById('adminStats');
        const confirmed = state.entries.filter(e => e.status === 'confirmed');
        if (stat) {
            stat.textContent = '有效报名 ' + confirmed.length + ' 条' +
                (rows.length !== confirmed.length ? '（当前筛选出 ' + rows.length + ' 条）' : '') +
                '；移除后对方可以重新报名';
        }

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
            state.teams.map(t => '<option value="' + escapeHtml(t.id) + '"' +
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

    /* ---------------- 队伍 ---------------- */

    function renderTeams() {
        const host = document.getElementById('adminTeams');
        if (!host) return;
        const q = state.filters.teams.trim().toLowerCase();
        const rows = state.teams.filter(t => !q ||
            (String(t.name) + ' ' + String(t.invite_code)).toLowerCase().indexOf(q) >= 0);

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
                return '<tr data-team="' + escapeHtml(t.id) + '">' +
                    '<td class="tt-name" data-label="队伍">' + escapeHtml(t.name) + '</td>' +
                    '<td data-label="邀请码"><code class="tt-admin-code">' + escapeHtml(t.invite_code || '—') + '</code></td>' +
                    '<td data-label="成员">' + members.map(m => escapeHtml(m.real_name)).join('、') +
                    (members.length ? ' <span class="tt-admin-hint">（' + members.length + ' 人）</span>' : '') + '</td>' +
                    '<td data-label="状态"><span class="tt-admin-state ' +
                    (t.status === 'forming' ? 'is-on' : 'is-off') + '">' + statusLabel + '</span></td>' +
                    '<td data-label="操作"><div class="tt-admin-actions">' +
                    '<button type="button" class="btn btn-secondary btn-sm" data-team-act="rename">改名</button>' +
                    (t.status === 'forming'
                        ? '<button type="button" class="btn btn-secondary btn-sm" data-team-act="lock">锁定</button>'
                        : '<button type="button" class="btn btn-secondary btn-sm" data-team-act="unlock">解锁</button>') +
                    '<button type="button" class="btn btn-secondary btn-sm is-danger" data-team-act="dissolve">解散</button>' +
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

    function renderUsers() {
        const host = document.getElementById('adminUsers');
        if (!host) return;
        const q = state.filters.users.trim().toLowerCase();
        const session = TT_AUTH.getSession() || {};
        const rows = state.users
            .filter(u => !state.onlyAdmins || u.is_admin)
            .filter(u => !q || (String(u.username) + ' ' + String(u.display_name)).toLowerCase().indexOf(q) >= 0);

        if (!rows.length) {
            host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-user"></i><p>没有符合条件的账号。</p></div>';
            return;
        }

        host.innerHTML = '<div class="tt-table-wrap"><table class="tt-table tt-admin-table">' +
            '<thead><tr><th scope="col">用户名</th><th scope="col">显示名</th>' +
            '<th scope="col">报名</th><th scope="col">权限</th><th scope="col">操作</th></tr></thead><tbody>' +
            rows.map(u => {
                const self = String(u.id) === String(session.id);
                return '<tr data-user="' + escapeHtml(u.id) + '">' +
                    '<td class="tt-name" data-label="用户名">' + escapeHtml(u.username) +
                    (self ? ' <span class="tt-admin-hint">（你）</span>' : '') + '</td>' +
                    '<td data-label="显示名">' + escapeHtml(u.display_name) + '</td>' +
                    '<td data-label="报名">' + (u.entries || 0) + '</td>' +
                    '<td data-label="权限">' + (u.is_admin
                        ? '<span class="tt-admin-state is-on">管理员</span>'
                        : '<span class="tt-admin-state is-off">普通账号</span>') + '</td>' +
                    '<td data-label="操作"><div class="tt-admin-actions">' +
                    (u.is_admin
                        ? '<button type="button" class="btn btn-secondary btn-sm' + (self ? ' is-disabled' : ' is-danger') +
                          '" data-user-act="demote"' + (self ? ' disabled title="不能撤销自己"' : '') + '>撤销</button>'
                        : '<button type="button" class="btn btn-secondary btn-sm" data-user-act="promote">设为管理员</button>') +
                    '</div></td>' +
                    '</tr>';
            }).join('') + '</tbody></table></div>';

        host.querySelectorAll('[data-user]').forEach(tr => {
            const id = tr.getAttribute('data-user');
            tr.querySelectorAll('[data-user-act]').forEach(btn => {
                btn.addEventListener('click', () => userAction(btn, id, btn.getAttribute('data-user-act') === 'promote'));
            });
        });
    }

    /** 危险操作统一用两步确认：第一次点变文案，5 秒内再点才真的执行 */
    function confirmTwice(btn, label, hint) {
        if (btn.dataset.confirm === '1') { clearTimeout(btn._t); return true; }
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
            host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-layer-group"></i><p>还没有赛季记录。</p></div>';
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
                (s.is_test ? '<span class="tt-admin-chip is-test">测试</span>' : '') +
                (s.is_archived ? '<span class="tt-admin-chip is-locked">已封存</span>' : '') +
                (s.is_open ? '<span class="tt-admin-chip is-open">报名开放</span>' : '<span class="tt-admin-chip">报名关闭</span>') +
                '</span></div>' +
                '<div class="tt-admin-season-meta">' +
                '<span>' + (s.open_date || '—') + ' 至 ' + (s.close_date || '—') + '</span>' +
                '<span>' + (s.entries || 0) + ' 条报名 · ' + (s.teams || 0) + ' 支队伍</span>' +
                '</div>' +
                '<div class="tt-admin-actions">' +
                '<a class="btn btn-secondary btn-sm" href="?season=' + encodeURIComponent(s.id) + '">查看</a>' +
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

        if (act === 'activate') {
            busy(btn, true, '切换中…');
            const res = await callPlain('admin_set_active_season', { p_season: id });
            busy(btn, false);
            if (!res.ok) { setMsg(msg(res.code), 'error'); return; }
            setMsg('当前赛季已切到 ' + id + '。', 'ok');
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

    /* ---------------- 分页签与筛选 ---------------- */

    function bindTabs() {
        const tabs = Array.from(document.querySelectorAll('[data-admin-tab]'));
        const panes = Array.from(document.querySelectorAll('[data-admin-pane]'));
        if (!tabs.length) return;
        const show = name => {
            tabs.forEach(t => {
                const on = t.getAttribute('data-admin-tab') === name;
                t.classList.toggle('active', on);
                t.setAttribute('aria-selected', on ? 'true' : 'false');
            });
            panes.forEach(p => { p.hidden = p.getAttribute('data-admin-pane') !== name; });
            try { safeStorage.set('wfls-tt-admin-tab', name); } catch (e) { /* 忽略 */ }
        };
        tabs.forEach(t => t.addEventListener('click', () => show(t.getAttribute('data-admin-tab'))));
        const saved = safeStorage.get('wfls-tt-admin-tab');
        if (saved && tabs.some(t => t.getAttribute('data-admin-tab') === saved)) show(saved);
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

        const wd = document.getElementById('adminShowWithdrawn');
        if (wd) wd.addEventListener('change', () => { state.showWithdrawn = wd.checked; renderEntries(); });
        const oa = document.getElementById('adminOnlyAdmins');
        if (oa) oa.addEventListener('change', () => { state.onlyAdmins = oa.checked; renderUsers(); });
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
        // 页面上的赛季跟随地址栏，控制台默认停在当前赛季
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

        await reload();
        if (!state.seasons.length) {
            setMsg('赛季表读不到，先确认数据库脚本已经是最新的。', 'error');
        }
    }

    function init() {
        mount().catch(() => {
            renderGate('控制台加载时出了点问题，刷新页面试试；还不行就找技术组的同学。', {
                title: '加载失败', icon: 'triangle-exclamation'
            });
        });
    }

    return { init, reload };
})();

document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('adminRoot')) TT_ADMIN.init();
});
