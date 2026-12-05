/* ========================================
   admin.js - 组委会控制台
   仅 is_admin 账号可用：查看报名、代报（无账号也能录）、移除报名、导出名单。
   本页 noindex，且不在导航 / 页脚 / sitemap 里出现。
   ======================================== */

const TT_ADMIN = (function () {
    let entries = [];
    let teams = [];

    function msg(code) {
        const M = {
            not_admin: '当前账号没有组委会权限。',
            duplicate_name: '同名同班的报名已存在。',
            incomplete: '请把必填项填完整。',
            offline: '账号服务不可用。',
            network: '网络不稳定，请稍后再试。'
        };
        return M[code] || '操作没有成功，请稍后再试。';
    }

    function setMsg(el, text, kind) {
        if (!el) return;
        el.textContent = text || '';
        el.classList.toggle('is-error', kind === 'error');
        el.classList.toggle('is-ok', kind === 'ok');
    }

    function renderGate(host, text) {
        const gate = document.getElementById('adminGate');
        if (gate) { gate.hidden = false; gate.innerHTML = '<div class="tt-note-box">' + escapeHtml(text) + '</div>'; }
        host.hidden = true;
    }

    function renderTable(host) {
        const rows = entries.slice().sort((a, b) => (a.event || '').localeCompare(b.event || '') || String(a.real_name).localeCompare(String(b.real_name)));
        const teamName = {};
        teams.forEach(t => { teamName[t.id] = t.name; });

        host.innerHTML =
            '<div class="tt-table-wrap"><table class="tt-table">' +
            '<thead><tr><th scope="col">项目</th><th scope="col">姓名</th><th scope="col">年级</th>' +
            '<th scope="col">班级</th><th scope="col">队伍</th><th scope="col">来源</th><th scope="col">操作</th></tr></thead><tbody>' +
            rows.map(e => '<tr>' +
                '<td><span class="tt-type-pill">' + (e.event === 'team' ? '团体' : '单打') + '</span></td>' +
                '<td class="tt-name">' + escapeHtml(e.real_name) + '</td>' +
                '<td>' + escapeHtml(e.grade) + '</td>' +
                '<td>' + escapeHtml(e.class_name) + '</td>' +
                '<td>' + escapeHtml(teamName[e.team_id] || '—') + '</td>' +
                '<td>' + (e.source === 'committee' ? '组委会代报' : '本人报名') + '</td>' +
                '<td><button type="button" class="btn btn-secondary btn-sm" data-admin-withdraw="' + escapeHtml(e.id) + '">移除</button></td>' +
                '</tr>').join('') +
            '</tbody></table></div>' +
            '<p class="tt-table-note">共 ' + rows.length + ' 条有效报名；删除后对方可以重新报名。</p>';

        host.querySelectorAll('[data-admin-withdraw]').forEach(btn => {
            btn.addEventListener('click', async () => {
                btn.disabled = true;
                const res = await TT_AUTH.rpc('committee_withdraw', { p_entry: btn.getAttribute('data-admin-withdraw') });
                if (!res.ok) { alert(msg(res.code)); btn.disabled = false; return; }
                await reload();
            });
        });
    }

    async function reload() {
        const [e, t] = await Promise.all([TT_AUTH.fetchEntries(), TT_AUTH.fetchTeams()]);
        entries = e || [];
        teams = t || [];
        const tableHost = document.getElementById('adminTable');
        if (tableHost) renderTable(tableHost);
        const stat = document.getElementById('adminStats');
        if (stat) {
            const singles = entries.filter(x => x.event === 'singles').length;
            const teamMembers = entries.filter(x => x.event === 'team').length;
            stat.textContent = '单打 ' + singles + " 人 · 团体 " + teams.length + ' 队 / ' + teamMembers + ' 人';
        }
    }

    async function mount() {
        const host = document.getElementById('adminRoot');
        if (!host) return;

        if (!TT_AUTH.ready()) {
            renderGate(host, '账号服务尚未配置，控制台不可用。数据仍可通过赛事数据文件维护。');
            return;
        }
        const session = await TT_AUTH.restore();
        if (!session) {
            renderGate(host, '请先登录组委会账号。');
            return;
        }

        // 只读探测权限，不写入任何数据
        const probe = await TT_AUTH.rpc('am_i_admin', {});
        if (!probe || !probe.ok || !probe.is_admin) {
            renderGate(host, '当前账号没有组委会权限。');
            return;
        }

        host.hidden = false;
        await reload();

        const form = document.getElementById('adminForm');
        if (form) {
            form.addEventListener('submit', async ev => {
                ev.preventDefault();
                const out = document.getElementById('adminMsg');
                const fd = new FormData(form);
                setMsg(out, '提交中…');
                const res = await TT_AUTH.rpc('committee_add_entry', {
                    p_event: fd.get('event'),
                    p_real_name: String(fd.get('realName') || '').trim(),
                    p_grade: String(fd.get('grade') || '').trim(),
                    p_class_name: String(fd.get('className') || '').trim(),
                    p_team_id: fd.get('teamId') || null
                });
                if (!res.ok) { setMsg(out, msg(res.code), 'error'); return; }
                setMsg(out, '已添加，正在刷新…', 'ok');
                form.reset();
                await reload();
            });
        }
    }

    function init() { mount(); }
    return { init, reload };
})();

document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('adminRoot')) TT_ADMIN.init();
});
