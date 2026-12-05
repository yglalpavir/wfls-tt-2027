/* ========================================
   enroll.js - 报名与组队交互

   三种状态：
     1) 未接入账号服务（site-config 未填）→ 只展示规则与组委会代报通道
     2) 已接入但未登录 → 引导登录
     3) 已登录 → 单打报名 / 建队 / 邀请码入队 / 移除成员 / 退出
   ======================================== */

const TT_ENROLL = (function () {
    const MSG = {
        not_signed_in: '请先登录后再报名。',
        incomplete: '请把姓名、年级、班级填完整。',
        duplicate_name: '这位同学（同名同班）已经报过名了；如果信息有误，请联系组委会更正。',
        already_enrolled: '你已报过单打；比赛开始前可在下方撤回。',
        already_in_team: '你已经在队伍里了；如需换队，请先退出当前队伍。',
        team_not_found: '邀请码无效或该队伍已停止招人。',
        team_full: '这支队伍已满 4 人。',
        name_taken: '这个队名已经被用了，换一个吧。',
        captain_must_transfer: '队长不能直接退出：请先移除其他队员（全部移除后队伍自动解散）。',
        not_captain: '只有队长可以移除队员。',
        bad_username: '用户名需要 2–24 个字符，可用中英文、数字或下划线。',
        weak_password: '密码至少 8 位。',
        login_failed: '用户名或密码不正确。',
        signup_failed: '注册没有成功，请稍后再试，或联系组委会。',
        email_not_confirmed: '这个账号还没有通过邮箱验证，暂时无法登录。请联系组委会处理。',
        not_admin: '当前账号没有组委会权限。',
        offline: '账号服务暂时不可用，可以先联系组委会代报。',
        network: '网络不太稳定，请稍后再试。',
        rpc_failed: '操作没有成功，请稍后再试。',
        empty: '操作没有成功，请稍后再试。',
        bad_event: '项目类型不正确。'
    };

    function msg(code, extra) {
        return MSG[code] || extra || '操作没有成功，请稍后再试。';
    }

    function setMsg(el, text, kind) {
        if (!el) return;
        el.textContent = text || '';
        el.classList.toggle('is-error', kind === 'error');
        el.classList.toggle('is-ok', kind === 'ok');
    }

    /* ---------------- 只读模式 ---------------- */

    function renderOffline(host, ctx) {
        if (ctx === 'account') {
            host.innerHTML = '<div class="tt-note-box">' +
                '<strong>账号功能暂未开放</strong><br>' +
                '目前还不需要登录：报名、组队都可以直接通过社团 QQ 群（' +
                escapeHtml(siteConfig().QQ_GROUP) + '）联系组委会办理。' +
                '</div>' +
                '<div class="tt-form-actions"><a class="btn btn-primary btn-sm" href="entrants.html">查看报名表</a>' +
                '<a class="btn btn-secondary btn-sm" href="rules.html">查看赛制</a></div>';
            return;
        }
        host.innerHTML = '<div class="tt-note-box">' +
            '<strong>报名通道</strong><br>' +
            '在线报名正在准备中。需要报名的同学，请通过社团 QQ 群（' +
            escapeHtml(siteConfig().QQ_GROUP) + '）把「真名 + 年级 + 班级 + 项目（单打/团体）」发给组委会，' +
            '由组委会统一录入后出现在报名表里。<br><br>' +
            '团体赛由队长把队名与全队名单一并发给组委会即可。' +
            '</div>';
    }

    /* ---------------- 登录 / 注册 ---------------- */

    function renderAuth(host) {
        host.innerHTML =
            '<div class="tt-tabs" role="tablist">' +
            '<button type="button" class="tt-tab active" data-auth-tab="login">登录</button>' +
            '<button type="button" class="tt-tab" data-auth-tab="register">注册</button>' +
            '</div>' +
            '<div data-auth-pane="login">' +
            '<div class="tt-form-row"><label for="ttLoginUser">用户名</label>' +
            '<input id="ttLoginUser" type="text" autocomplete="username" placeholder="注册时填的用户名"></div>' +
            '<div class="tt-form-row"><label for="ttLoginPass">密码</label>' +
            '<input id="ttLoginPass" type="password" autocomplete="current-password" placeholder="至少 8 位"></div>' +
            '<div class="tt-form-actions"><button type="button" class="btn btn-primary btn-sm" id="ttLoginBtn">登录</button></div>' +
            '<div class="tt-form-msg" id="ttLoginMsg"></div>' +
            '</div>' +
            '<div data-auth-pane="register" hidden>' +
            '<div class="tt-form-row"><label for="ttRegUser">用户名（登录用，可以是昵称）</label>' +
            '<input id="ttRegUser" type="text" autocomplete="username" placeholder="2–24 个字符">' +
            '<p class="tt-form-hint">账号名可以是昵称；报名的真名在下一步单独填写。</p></div>' +
            '<div class="tt-form-row"><label for="ttRegName">显示名（可选）</label>' +
            '<input id="ttRegName" type="text" placeholder="不填则与用户名相同"></div>' +
            '<div class="tt-form-row"><label for="ttRegPass">密码</label>' +
            '<input id="ttRegPass" type="password" autocomplete="new-password" placeholder="至少 8 位"></div>' +
            '<div class="tt-form-row"><label for="ttRegEmail">找回密码用的邮箱（可选，不会公开）</label>' +
            '<input id="ttRegEmail" type="email" autocomplete="email" placeholder="不填也可以，忘记密码时找组委会重置">' +
            '</div>' +
            '<div class="tt-form-actions"><button type="button" class="btn btn-primary btn-sm" id="ttRegBtn">注册</button></div>' +
            '<div class="tt-form-msg" id="ttRegMsg"></div>' +
            '</div>';

        host.querySelectorAll('[data-auth-tab]').forEach(btn => {
            btn.addEventListener('click', () => {
                const t = btn.getAttribute('data-auth-tab');
                host.querySelectorAll('[data-auth-tab]').forEach(b => b.classList.toggle('active', b === btn));
                host.querySelectorAll('[data-auth-pane]').forEach(p => {
                    p.hidden = p.getAttribute('data-auth-pane') !== t;
                });
            });
        });

        const loginMsg = host.querySelector('#ttLoginMsg');
        host.querySelector('#ttLoginBtn').addEventListener('click', async () => {
            const u = host.querySelector('#ttLoginUser').value;
            const p = host.querySelector('#ttLoginPass').value;
            setMsg(loginMsg, '登录中…');
            const res = await TT_AUTH.login(u, p);
            if (res.ok) {
                setMsg(loginMsg, '登录成功，正在进入报名…', 'ok');
                setTimeout(() => location.reload(), 500);
            } else {
                setMsg(loginMsg, msg(res.code), 'error');
            }
        });

        const regMsg = host.querySelector('#ttRegMsg');
        host.querySelector('#ttRegBtn').addEventListener('click', async () => {
            const u = host.querySelector('#ttRegUser').value;
            const d = host.querySelector('#ttRegName').value;
            const p = host.querySelector('#ttRegPass').value;
            const e = host.querySelector('#ttRegEmail').value;
            setMsg(regMsg, '注册中…');
            const res = await TT_AUTH.register(u, p, d, e);
            if (res.ok) {
                if (res.needConfirm) {
                    setMsg(regMsg, '账号已创建，但还需要邮箱验证才能登录。请联系组委会完成验证。', 'ok');
                } else {
                    setMsg(regMsg, '注册成功，正在进入报名…', 'ok');
                    setTimeout(() => location.reload(), 500);
                }
            } else {
                setMsg(regMsg, msg(res.code, res.message), 'error');
            }
        });
    }

    /* ---------------- 已登录：报名表单与我的报名 ---------------- */

    function gradeOptions() {
        return ['高一', '高二', '高三'].map(g => '<option value="' + g + '">' + g + '</option>').join('');
    }

    function renderSignedIn(host, ctx) {
        const open = TT_AUTH.isEnrollOpen();
        const mine = ctx.myEntries || [];
        const singles = mine.find(e => e.event === 'singles');
        const team = mine.find(e => e.event === 'team');
        const myTeam = ctx.teams.find(t => t.id === (team && team.team_id));
        const lockNote = open ? '' : '<div class="tt-note-box" style="margin-bottom:18px;">报名已截止。需要补报或更正，请联系组委会。</div>';

        host.innerHTML = lockNote +
            '<div class="tt-tabs" role="tablist">' +
            '<button type="button" class="tt-tab active" data-enroll-tab="singles">单打</button>' +
            '<button type="button" class="tt-tab" data-enroll-tab="team">团体</button>' +
            '</div>' +

            '<div data-enroll-pane="singles">' +
            (singles ? renderSinglesDone(singles, open) :
                '<div class="tt-form-row"><label for="ttRealName">真实姓名</label>' +
                '<input id="ttRealName" type="text" placeholder="与学籍一致，用于报名表与对阵" autocomplete="off"></div>' +
                '<div class="tt-form-row"><label for="ttGrade">年级</label>' +
                '<select id="ttGrade">' + gradeOptions() + '</select></div>' +
                '<div class="tt-form-row"><label for="ttClass">班级</label>' +
                '<input id="ttClass" type="text" placeholder="例如 高二6班" autocomplete="off"></div>' +
                '<div class="tt-form-actions"><button type="button" class="btn btn-primary btn-sm" id="ttEnrollSingles"' +
                (open ? '' : ' disabled') + '>提交单打报名</button></div>' +
                '<div class="tt-form-msg" id="ttSinglesMsg"></div>') +
            '</div>' +

            '<div data-enroll-pane="team" hidden>' +
            (team ? renderTeamDone(team, myTeam, ctx, open) : renderTeamJoinForm(open, ctx)) +
            '</div>';

        host.querySelectorAll('[data-enroll-tab]').forEach(btn => {
            btn.addEventListener('click', () => {
                const t = btn.getAttribute('data-enroll-tab');
                host.querySelectorAll('[data-enroll-tab]').forEach(b => b.classList.toggle('active', b === btn));
                host.querySelectorAll('[data-enroll-pane]').forEach(p => {
                    p.hidden = p.getAttribute('data-enroll-pane') !== t;
                });
            });
        });

        const sm = host.querySelector('#ttSinglesMsg');
        const sBtn = host.querySelector('#ttEnrollSingles');
        if (sBtn) {
            sBtn.addEventListener('click', async () => {
                const realName = host.querySelector('#ttRealName').value.trim();
                const grade = host.querySelector('#ttGrade').value;
                const className = host.querySelector('#ttClass').value.trim();
                if (!realName || !className) { setMsg(sm, msg('incomplete'), 'error'); return; }
                setMsg(sm, '提交中…');
                sBtn.disabled = true;
                const res = await TT_AUTH.rpc('enroll_singles', {
                    p_real_name: realName, p_grade: grade, p_class_name: className
                });
                sBtn.disabled = false;
                if (res.ok) { setMsg(sm, '报名成功，正在刷新…', 'ok'); setTimeout(() => location.reload(), 600); }
                else setMsg(sm, msg(res.code), 'error');
            });
        }

        bindTeamActions(host, ctx);
    }

    function renderSinglesDone(entry, open) {
        return '<div class="tt-note-box">' +
            '<strong>已报名单打</strong><br>' +
            escapeHtml(entry.real_name) + ' · ' + escapeHtml(entry.grade) + ' · ' + escapeHtml(entry.class_name) +
            (open ? '<br><button type="button" class="btn btn-secondary btn-sm" id="ttCancelSingles" style="margin-top:10px;">撤回报名</button>' : '') +
            '</div><div class="tt-form-msg" id="ttSinglesMsg"></div>';
    }

    function renderTeamJoinForm(open, ctx) {
        return '<div class="tt-note-box" style="margin-bottom:18px;">' +
            '团体赛由队长建队，再把邀请码发给队友；每队 3–4 人。' +
            '</div>' +
            '<div class="tt-form-row"><label for="ttTeamName">队名（队长填）</label>' +
            '<input id="ttTeamName" type="text" placeholder="例如 高二六班二队"></div>' +
            '<div class="tt-form-actions"><button type="button" class="btn btn-primary btn-sm" id="ttCreateTeam"' +
            (open ? '' : ' disabled') + '>创建队伍</button></div>' +
            '<div class="tt-form-msg" id="ttTeamMsg"></div>' +
            '<hr style="border:none;border-top:1px dashed var(--border-color);margin:22px 0;">' +
            '<div class="tt-form-row"><label for="ttJoinCode">已有邀请码？直接加入</label>' +
            '<input id="ttJoinCode" type="text" placeholder="6 位邀请码" maxlength="6" autocomplete="off"></div>' +
            '<div class="tt-form-row"><label for="ttJoinName">真实姓名</label>' +
            '<input id="ttJoinName" type="text" placeholder="与学籍一致"></div>' +
            '<div class="tt-form-row"><label for="ttJoinGrade">年级</label>' +
            '<select id="ttJoinGrade">' + gradeOptions() + '</select></div>' +
            '<div class="tt-form-row"><label for="ttJoinClass">班级</label>' +
            '<input id="ttJoinClass" type="text" placeholder="例如 高二6班"></div>' +
            '<div class="tt-form-actions"><button type="button" class="btn btn-secondary btn-sm" id="ttJoinTeam"' +
            (open ? '' : ' disabled') + '>加入队伍</button></div>' +
            '<div class="tt-form-msg" id="ttJoinMsg"></div>';
    }

    function renderTeamDone(entry, team, ctx, open) {
        const members = ctx.entries.filter(e => e.team_id === entry.team_id);
        const isCaptain = team && String(team.captain_id) === String(ctx.sessionId);
        return '<div class="tt-note-box">' +
            '<strong>' + escapeHtml(team ? team.name : '我的队伍') + '</strong>' +
            (isCaptain ? '（你是队长）' : '') + '<br>' +
            (team && open && isCaptain ? '邀请码 <code>' + escapeHtml(team.invite_code) + '</code>，发给队友即可加入。<br>' : '') +
            '<ul style="margin:10px 0 0;padding-left:18px;list-style:disc;">' +
            members.map(m => '<li>' + escapeHtml(m.real_name) + ' · ' + escapeHtml(m.grade) + ' ' + escapeHtml(m.class_name) +
                (isCaptain && open && m.user_id !== ctx.sessionId
                    ? ' <button type="button" class="btn btn-secondary btn-sm" data-remove-member="' + escapeHtml(m.id) + '">移除</button>' : '') +
                '</li>').join('') +
            '</ul>' +
            (open ? '<button type="button" class="btn btn-secondary btn-sm" id="ttLeaveTeam" style="margin-top:12px;">退出队伍</button>' : '') +
            '</div><div class="tt-form-msg" id="ttTeamMsg"></div>';
    }

    function bindTeamActions(host, ctx) {
        const tm = host.querySelector('#ttTeamMsg');

        const createBtn = host.querySelector('#ttCreateTeam');
        if (createBtn) {
            createBtn.addEventListener('click', async () => {
                const name = host.querySelector('#ttTeamName').value.trim();
                if (!name) { setMsg(tm, '请先填队名。', 'error'); return; }
                setMsg(tm, '创建中…');
                createBtn.disabled = true;
                const res = await TT_AUTH.rpc('create_team', { p_name: name });
                createBtn.disabled = false;
                if (res.ok) { setMsg(tm, '队伍已创建，邀请码 ' + res.invite_code + '，正在刷新…', 'ok'); setTimeout(() => location.reload(), 900); }
                else setMsg(tm, msg(res.code), 'error');
            });
        }

        const joinBtn = host.querySelector('#ttJoinTeam');
        if (joinBtn) {
            joinBtn.addEventListener('click', async () => {
                const code = host.querySelector('#ttJoinCode').value.trim();
                const realName = host.querySelector('#ttJoinName').value.trim();
                const grade = host.querySelector('#ttJoinGrade').value;
                const className = host.querySelector('#ttJoinClass').value.trim();
                const jm = host.querySelector('#ttJoinMsg');
                if (!code) { setMsg(jm, '请填写邀请码。', 'error'); return; }
                if (!realName || !className) { setMsg(jm, msg('incomplete'), 'error'); return; }
                setMsg(jm, '加入中…');
                const check = await TT_AUTH.rpc('join_team', { p_code: code });
                if (!check.ok) { setMsg(jm, msg(check.code), 'error'); return; }
                const res = await TT_AUTH.rpc('complete_team_entry', {
                    p_team_id: check.team_id, p_real_name: realName,
                    p_grade: grade, p_class_name: className
                });
                if (res.ok) { setMsg(jm, '已加入，正在刷新…', 'ok'); setTimeout(() => location.reload(), 600); }
                else setMsg(jm, msg(res.code), 'error');
            });
        }

        const cancelBtn = host.querySelector('#ttCancelSingles');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', async () => {
                cancelBtn.disabled = true;
                const res = await TT_AUTH.rpc('withdraw_singles', {});
                if (!res.ok) { setMsg(sm || tm, msg(res.code), 'error'); cancelBtn.disabled = false; return; }
                location.reload();
            });
        }

        const leaveBtn = host.querySelector('#ttLeaveTeam');
        if (leaveBtn) {
            leaveBtn.addEventListener('click', async () => {
                leaveBtn.disabled = true;
                const res = await TT_AUTH.rpc('leave_team', {});
                if (!res.ok) { setMsg(tm, msg(res.code), 'error'); leaveBtn.disabled = false; return; }
                setMsg(tm, '已退出，正在刷新…', 'ok');
                setTimeout(() => location.reload(), 500);
            });
        }

        host.querySelectorAll('[data-remove-member]').forEach(btn => {
            btn.addEventListener('click', async () => {
                btn.disabled = true;
                const res = await TT_AUTH.rpc('remove_member', { p_member_entry: btn.getAttribute('data-remove-member') });
                if (!res.ok) { setMsg(tm, msg(res.code), 'error'); btn.disabled = false; return; }
                setMsg(tm, '已移除，正在刷新…', 'ok');
                setTimeout(() => location.reload(), 500);
            });
        });
    }

    /* ---------------- 页面挂载 ---------------- */

    async function mount() {
        const host = document.querySelector('[data-enroll-host]');
        const authOnly = document.querySelector('[data-auth-host]');
        if (!host && !authOnly) return;

        if (!TT_AUTH.ready()) {
            if (host) renderOffline(host);
            if (authOnly) renderOffline(authOnly, 'account');
            return;
        }

        const session = await TT_AUTH.restore();

        if (authOnly) {
            if (session) {
                authOnly.innerHTML = '<div class="tt-note-box">' +
                    '已登录：<strong>' + escapeHtml(session.name || session.username) + '</strong><br>' +
                    '可以直接去 <a href="enroll.html">报名页</a> 报名单打或组建队伍。' +
                    '</div>' +
                    '<div class="tt-form-actions"><a class="btn btn-primary btn-sm" href="enroll.html">去报名</a>' +
                    '<button type="button" class="btn btn-secondary btn-sm" data-logout>退出登录</button></div>';
                const out = authOnly.querySelector('[data-logout]');
                if (out) out.addEventListener('click', async () => {
                    await TT_AUTH.logout();
                    location.reload();
                });
            } else {
                renderAuth(authOnly);
            }
            return;
        }

        if (!session) { renderAuth(host); return; }

        const [entries, teams] = await Promise.all([TT_AUTH.fetchEntries(), TT_AUTH.fetchTeams()]);
        const ctx = {
            entries: entries || [],
            teams: teams || [],
            sessionId: session.id,
            myEntries: (entries || []).filter(e => e.user_id === session.id)
        };
        renderSignedIn(host, ctx);
    }

    function init() {
        mount();
    }

    return { init, msg };
})();

document.addEventListener('DOMContentLoaded', () => {
    if (document.querySelector('[data-enroll-host]') || document.querySelector('[data-auth-host]')) TT_ENROLL.init();
});
