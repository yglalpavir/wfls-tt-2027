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
        password_failed: '密码没有改成，请稍后再试。',
        bad_email: '这个邮箱格式看起来不对，也可以留空。',
        username_taken: '这个用户名已经被注册了，换一个试试。',
        rate_limit: '尝试次数有点多，请等一两分钟再试。',
        login_failed: '用户名或密码不正确。',
        empty_username: '请先填用户名。',
        empty_password: '请先填密码。',
        signup_failed: '注册没有成功，请稍后再试，或联系组委会。',
        email_not_confirmed: '这个账号还没有通过邮箱验证，暂时无法登录。请联系组委会处理。',
        not_admin: '当前账号没有组委会权限。',
        offline: '账号服务暂时不可用，可以先联系组委会代报。',
        sdk_offline: '登录组件没有加载出来（多半是网络把 CDN 拦了）。换 Wi-Fi 或流量再试，也可以直接找组委会代报。',
        network: '网络不太稳定，请稍后再试。',
        /* 这两条以前都并成「操作没有成功，请稍后再试」，把可自愈的问题说成了玄学故障。
           现在分开：schema_outdated = 报名服务还没准备好（组委会那边处理一次就好），
           not_allowed = 当前账号没权限做这件事。面向选手，不写脚本名与文件名。 */
        schema_outdated: '报名通道正在维护，暂时提交不了。请稍后再试；着急的话可以先在社团 QQ 群里找组委会代报。',
        season_unavailable: '这一届还没开通报名。目前只有正在进行的届次可以报名，往届名单只作留存展示。',
        not_allowed: '当前账号没有权限做这件事。想改报名信息，请在社团 QQ 群里找组委会。',
        rpc_failed: '操作没有成功，请稍后再试。',
        empty: '操作没有成功，请稍后再试。',
        bad_event: '项目类型不正确。',
        not_found: '这条记录已经不在了，刷新一下看看。',
        enroll_closed: '这一届的报名窗口已经关闭。需要补报，请到社团 QQ 群找组委会。',
        season_closed: '这一届已经封存，名单只读。需要改动请联系组委会。',
        bad_contact: '请填一个能联系到你的方式（QQ、微信或邮箱），100 个字符以内。',
        bad_note: '补充说明最多 300 个字符。',
        request_sent: '申请已提交。组委会核对后会尽快处理，请留意你留下的联系方式。',
        request_duplicate: '你已经提交过申请了，组委会会尽快处理；不用重复提交。',
        reset_failed: '申请没有提交成功，请稍后再试，或直接到社团 QQ 群找组委会。'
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

    /** 提交期间把按钮锁住并显示转圈；结束时无论成败都解锁，避免永久卡死 */
    function busy(btn, on, label) {
        if (!btn) return;
        if (on) {
            if (!btn.dataset.idleLabel) btn.dataset.idleLabel = btn.innerHTML;
            btn.disabled = true;
            btn.classList.add('is-busy');
            btn.innerHTML = '<span class="tt-spinner" aria-hidden="true"></span>' + escapeHtml(label || '处理中…');
        } else {
            btn.disabled = false;
            btn.classList.remove('is-busy');
            if (btn.dataset.idleLabel) btn.innerHTML = btn.dataset.idleLabel;
        }
    }

    /** 在输入框上标出问题字段，比只在底部写一行字更容易被看到 */
    function flag(el, bad) {
        if (!el) return;
        el.classList.toggle('is-invalid', !!bad);
        el.setAttribute('aria-invalid', bad ? 'true' : 'false');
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
            '<button type="button" class="tt-tab active" data-auth-tab="login" role="tab" aria-selected="true">登录</button>' +
            '<button type="button" class="tt-tab" data-auth-tab="register" role="tab" aria-selected="false">注册</button>' +
            '<button type="button" class="tt-tab" data-auth-tab="forgot" role="tab" aria-selected="false">找回密码</button>' +
            '</div>' +
            '<div data-auth-pane="login">' +
            '<div class="tt-form-row"><label for="ttLoginUser">用户名</label>' +
            '<input id="ttLoginUser" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="注册时填的用户名"></div>' +
            '<div class="tt-form-row"><label for="ttLoginPass">密码</label>' +
            '<input id="ttLoginPass" type="password" autocomplete="current-password" placeholder="至少 8 位">' +
            '<p class="tt-form-hint">忘记密码？切到「找回密码」提交申请，或到社团 QQ 群（' + escapeHtml(siteConfig().QQ_GROUP) + '）找组委会重置。</p></div>' +
            '<div class="tt-form-actions"><button type="button" class="btn btn-primary btn-sm" id="ttLoginBtn">登录</button></div>' +
            '<div class="tt-form-msg" id="ttLoginMsg" role="status" aria-live="polite"></div>' +
            '</div>' +
            '<div data-auth-pane="register" hidden>' +
            '<div class="tt-form-row"><label for="ttRegUser">用户名（登录用，可以是昵称）</label>' +
            '<input id="ttRegUser" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="2–24 个字符">' +
            '<p class="tt-form-hint">中英文、数字、下划线都可以；报名的真名在下一步单独填。</p></div>' +
            '<div class="tt-form-row"><label for="ttRegName">显示名（可选）</label>' +
            '<input id="ttRegName" type="text" placeholder="不填则与用户名相同"></div>' +
            '<div class="tt-form-row"><label for="ttRegPass">密码</label>' +
            '<input id="ttRegPass" type="password" autocomplete="new-password" placeholder="至少 8 位"></div>' +
            '<div class="tt-form-row"><label for="ttRegEmail">找回密码用的邮箱（可选，不会公开）</label>' +
            '<input id="ttRegEmail" type="email" autocomplete="email" placeholder="不填也可以，忘记密码时找组委会重置">' +
            '</div>' +
            '<div class="tt-form-actions"><button type="button" class="btn btn-primary btn-sm" id="ttRegBtn">注册</button></div>' +
            '<div class="tt-form-msg" id="ttRegMsg" role="status" aria-live="polite"></div>' +
            '</div>' +
            '<div data-auth-pane="forgot" hidden>' +
            '<div class="tt-note-box">忘记密码不用重新注册。填一下用户名和能联系到你的方式，组委会核对后会把密码重置好并联系你。</div>' +
            '<div class="tt-form-row"><label for="ttForgotUser">用户名</label>' +
            '<input id="ttForgotUser" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="注册时填的用户名"></div>' +
            '<div class="tt-form-row"><label for="ttForgotContact">联系方式</label>' +
            '<input id="ttForgotContact" type="text" maxlength="100" placeholder="QQ、微信或邮箱，方便组委会找到你"></div>' +
            '<div class="tt-form-row"><label for="ttForgotNote">补充说明（可选）</label>' +
            '<textarea id="ttForgotNote" rows="2" maxlength="300" placeholder="例如：记得注册时用的显示名"></textarea></div>' +
            '<div class="tt-form-actions"><button type="button" class="btn btn-primary btn-sm" id="ttForgotBtn">提交申请</button></div>' +
            '<div class="tt-form-msg" id="ttForgotMsg" role="status" aria-live="polite"></div>' +
            '</div>';

        host.querySelectorAll('[data-auth-tab]').forEach(btn => {
            btn.addEventListener('click', () => {
                const t = btn.getAttribute('data-auth-tab');
                host.querySelectorAll('[data-auth-tab]').forEach(b => {
                    const on = b === btn;
                    b.classList.toggle('active', on);
                    b.setAttribute('aria-selected', on ? 'true' : 'false');
                });
                host.querySelectorAll('[data-auth-pane]').forEach(p => {
                    p.hidden = p.getAttribute('data-auth-pane') !== t;
                });
                // 切到哪一栏就把光标放过去，手机上少点一次
                const first = host.querySelector('[data-auth-pane]:not([hidden]) input');
                if (first) setTimeout(() => first.focus(), 80);
            });
        });

        const loginBtn = host.querySelector('#ttLoginBtn');
        const loginMsg = host.querySelector('#ttLoginMsg');
        const userInput = host.querySelector('#ttLoginUser');
        const passInput = host.querySelector('#ttLoginPass');

        async function doLogin() {
            if (loginBtn.disabled) return;
            const u = userInput.value.trim();
            const p = passInput.value;
            if (!u) { flag(userInput, true); setMsg(loginMsg, msg('empty_username'), 'error'); userInput.focus(); return; }
            if (!p) { flag(passInput, true); setMsg(loginMsg, msg('empty_password'), 'error'); passInput.focus(); return; }
            flag(userInput, false); flag(passInput, false);
            setMsg(loginMsg, '登录中…');
            busy(loginBtn, true, '登录中…');
            let res;
            try {
                res = await TT_AUTH.login(u, p);
            } catch (e) {
                res = { ok: false, code: 'network' };
            }
            busy(loginBtn, false);
            if (res.ok) {
                setMsg(loginMsg, '登录成功，正在进入报名…', 'ok');
                setTimeout(() => location.reload(), 500);
            } else {
                if (res.code === 'login_failed') flag(passInput, true);
                setMsg(loginMsg, msg(res.code), 'error');
            }
        }

        loginBtn.addEventListener('click', doLogin);
        [userInput, passInput].forEach(el => {
            el.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); doLogin(); }
            });
            el.addEventListener('input', () => {
                flag(el, false);
                if (loginMsg.classList.contains('is-error')) setMsg(loginMsg, '');
            });
        });

        const regBtn = host.querySelector('#ttRegBtn');
        const regMsg = host.querySelector('#ttRegMsg');
        const regUser = host.querySelector('#ttRegUser');
        const regPass = host.querySelector('#ttRegPass');
        const regEmail = host.querySelector('#ttRegEmail');

        async function doRegister() {
            if (regBtn.disabled) return;
            const u = regUser.value.trim();
            const d = host.querySelector('#ttRegName').value.trim();
            const p = regPass.value;
            const e = regEmail.value.trim();
            if (!TT_AUTH.isValidUsername(u)) {
                flag(regUser, true); setMsg(regMsg, msg('bad_username'), 'error'); regUser.focus(); return;
            }
            if (p.length < 8) {
                flag(regPass, true); setMsg(regMsg, msg('weak_password'), 'error'); regPass.focus(); return;
            }
            flag(regUser, false); flag(regPass, false); flag(regEmail, false);
            setMsg(regMsg, '注册中…');
            busy(regBtn, true, '注册中…');
            let res;
            try {
                res = await TT_AUTH.register(u, p, d, e);
            } catch (err) {
                res = { ok: false, code: 'network' };
            }
            busy(regBtn, false);
            if (res.ok) {
                if (res.needConfirm) {
                    setMsg(regMsg, '账号已创建，但还需要邮箱验证才能登录。请联系组委会完成验证。', 'ok');
                } else {
                    setMsg(regMsg, '注册成功，正在进入报名…', 'ok');
                    setTimeout(() => location.reload(), 500);
                }
            } else {
                if (res.code === 'bad_username' || res.code === 'username_taken') flag(regUser, true);
                if (res.code === 'weak_password') flag(regPass, true);
                if (res.code === 'bad_email') flag(regEmail, true);
                setMsg(regMsg, msg(res.code, res.message), 'error');
            }
        }

        regBtn.addEventListener('click', doRegister);
        [regUser, regPass, regEmail].forEach(el => {
            el.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); doRegister(); }
            });
            el.addEventListener('input', () => {
                flag(el, false);
                if (regMsg.classList.contains('is-error')) setMsg(regMsg, '');
            });
        });

        const forgotBtn = host.querySelector('#ttForgotBtn');
        const forgotMsg = host.querySelector('#ttForgotMsg');
        const forgotUser = host.querySelector('#ttForgotUser');
        const forgotContact = host.querySelector('#ttForgotContact');
        const forgotNote = host.querySelector('#ttForgotNote');

        async function doForgot() {
            if (forgotBtn.disabled) return;
            const u = forgotUser.value.trim();
            const c = forgotContact.value.trim();
            const n = forgotNote.value.trim();
            if (!TT_AUTH.isValidUsername(u)) {
                flag(forgotUser, true); setMsg(forgotMsg, msg('bad_username'), 'error'); forgotUser.focus(); return;
            }
            if (!c) {
                flag(forgotContact, true); setMsg(forgotMsg, msg('bad_contact'), 'error'); forgotContact.focus(); return;
            }
            if (n.length > 300) {
                flag(forgotNote, true); setMsg(forgotMsg, msg('bad_note'), 'error'); forgotNote.focus(); return;
            }
            flag(forgotUser, false); flag(forgotContact, false); flag(forgotNote, false);
            setMsg(forgotMsg, '提交中…');
            busy(forgotBtn, true, '提交中…');
            let res;
            try {
                res = await TT_AUTH.requestPasswordReset(u, c, n);
            } catch (e) {
                res = { ok: false, code: 'network' };
            }
            busy(forgotBtn, false);
            if (res.ok) {
                setMsg(forgotMsg, res.duplicate ? msg('request_duplicate') : msg('request_sent'), 'ok');
                forgotNote.value = '';
            } else {
                const code = res.code === 'schema_outdated' ? 'schema_outdated' : (res.code || 'reset_failed');
                setMsg(forgotMsg, msg(code, msg('reset_failed')), 'error');
            }
        }

        forgotBtn.addEventListener('click', doForgot);
        [forgotUser, forgotContact, forgotNote].forEach(el => {
            el.addEventListener('keydown', e => {
                if (e.key === 'Enter' && el.tagName !== 'TEXTAREA') { e.preventDefault(); doForgot(); }
            });
            el.addEventListener('input', () => {
                flag(el, false);
                if (forgotMsg.classList.contains('is-error')) setMsg(forgotMsg, '');
            });
        });
    }

    /* ---------------- 已登录：报名表单与我的报名 ---------------- */

    function gradeOptions() {
        return ['高一', '高二', '高三'].map(g => '<option value="' + g + '">' + g + '</option>').join('');
    }

    function fmtDate(value) {
        const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(String(value || ''));
        return m ? (m[1] + ' 年 ' + Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日') : '';
    }

    /** 报名窗口提示：不同状态说清楚「为什么现在不能报 / 什么时候能报」 */
    function enrollNoticeHtml(win, seasonLabel) {
        const status = win && win.status;
        if (status === 'open') return '';
        let title = '', body = '';
        if (status === 'archived') {
            title = seasonLabel + ' 名单已归档';
            body = '这一届已经结束，名单与赛果只作留存展示。要参赛请切到正在报名的届次。';
        } else if (status === 'upcoming') {
            title = seasonLabel + ' 报名还未开始';
            body = (win.opensAt ? '报名将于 ' + fmtDate(win.opensAt) + ' 开放。' : '报名窗口还没开放。') +
                '开放后回到这个页面即可提交，现在不用填表。';
        } else if (status === 'closed') {
            title = seasonLabel + ' 报名已截止';
            body = '需要补报或更正信息，请在社团 QQ 群（' + escapeHtml(siteConfig().QQ_GROUP) + '）联系组委会代为办理。';
        } else {
            title = seasonLabel + ' 报名信息暂时读不到';
            body = '为避免把报名交到错误的一届，表单先不显示。请刷新页面；仍然看不到就找组委会确认。';
        }
        return '<div class="tt-note-box tt-lock-note">' +
            '<i class="fa-solid fa-lock" aria-hidden="true"></i>' +
            '<div><strong>' + escapeHtml(title) + '</strong><br>' + body + '</div>' +
            '</div>';
    }

    /**
     * 报名页自己的届次切换。
     * 原来只有一句「要换届次请用页面底部的届次切换」——底部的条只在页脚上方，
     * 手机上要滚很久才看得到，而报名人真正关心的就是「我在报哪一届」。
     * 这里把届次做成报名卡内的分段控件：当前届次一眼可见，换一届就地点击。
     */
    function seasonSwitcherHtml(ctx) {
        const meta = ctx.seasonMeta || {};
        const cur = (meta.id || ttCurrentSeason());
        const list = ctx.seasons || [];
        const isTest = !!(TT.state && TT.state.tournament && TT.state.tournament.test);
        const head = '<div class="tt-season-switch">' +
            '<div class="tt-season-switch-head">' +
            '<span class="tt-season-switch-label"><i class="fa-solid fa-' + (isTest ? 'flask' : 'layer-group') +
            '" aria-hidden="true"></i>报名届次</span>' +
            '<span class="tt-season-switch-current">' + escapeHtml(meta.label || ttSeasonLabel(cur)) + '</span>' +
            '</div>';
        if (list.length <= 1) return head + '</div>';
        return head +
            '<div class="tt-season-switch-tabs" role="tablist" aria-label="切换报名届次">' +
            list.map(s => {
                const on = s.id === cur;
                const state = s.state || 'active';
                const badge = ((typeof ttSeasonStateLabel === 'function') ? ttSeasonStateLabel(state) : '') || s.badge || '';
                return '<button type="button" class="tt-season-switch-tab' + (on ? ' active' : '') +
                    ' is-' + escapeHtml(state) + '" role="tab" data-enroll-season="' + escapeHtml(s.id) +
                    '" aria-selected="' + (on ? 'true' : 'false') + '">' +
                    escapeHtml(s.label || s.id) +
                    (badge ? '<em>' + escapeHtml(badge) + '</em>' : '') +
                    '</button>';
            }).join('') +
            '</div>' +
            '<p class="tt-season-switch-hint" id="ttSeasonSwitchHint">' +
            '换一届 = 换一份名单；正在进行的届次才收新报名。</p>' +
            '</div>';
    }

    function bindSeasonSwitcher(host) {
        host.querySelectorAll('[data-enroll-season]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-enroll-season');
                if (!ttIsSeasonId(id) || id === ttCurrentSeason()) return;
                btn.classList.add('is-switching');
                btn.setAttribute('aria-busy', 'true');
                ttSetSeason(id);
            });
        });
    }

    function renderSignedIn(host, ctx) {
        const win = TT_AUTH.enrollWindow(ctx.seasonMeta, ctx.seasonState);
        const open = win.status === 'open';
        const meta = ctx.seasonMeta || {};
        const seasonLabel = meta.label || ((typeof ttSeasonLabel === 'function') ? ttSeasonLabel(ttCurrentSeason()) : ttCurrentSeason());
        const mine = ctx.myEntries || [];
        const singles = mine.find(e => e.event === 'singles');
        const team = mine.find(e => e.event === 'team');
        const myTeam = ctx.teams.find(t => t.id === (team && team.team_id));
        const lockNote = enrollNoticeHtml(win, seasonLabel);

        let body = '';
        if (open) {
            body =
                '<div class="tt-tabs" role="tablist">' +
                '<button type="button" class="tt-tab active" data-enroll-tab="singles" role="tab" aria-selected="true">单打</button>' +
                '<button type="button" class="tt-tab" data-enroll-tab="team" role="tab" aria-selected="false">团体</button>' +
                '</div>' +

                '<div data-enroll-pane="singles">' +
                (singles ? renderSinglesDone(singles, open) :
                    '<div class="tt-form-row"><label for="ttRealName">真实姓名</label>' +
                    '<input id="ttRealName" type="text" placeholder="与学籍一致，用于报名表与对阵" autocomplete="off"></div>' +
                    '<div class="tt-form-row"><label for="ttGrade">年级</label>' +
                    '<select id="ttGrade">' + gradeOptions() + '</select></div>' +
                    '<div class="tt-form-row"><label for="ttClass">班级</label>' +
                    '<input id="ttClass" type="text" placeholder="例如 高二6班" autocomplete="off"></div>' +
                    '<div class="tt-form-actions"><button type="button" class="btn btn-primary btn-sm" id="ttEnrollSingles">提交单打报名</button></div>' +
                    '<div class="tt-form-msg" id="ttSinglesMsg"></div>') +
                '</div>' +

                '<div data-enroll-pane="team" hidden>' +
                (team ? renderTeamDone(team, myTeam, ctx, open) : renderTeamJoinForm(open, ctx)) +
                '</div>';
        } else if (singles || team) {
            // 窗口关闭 / 已归档：只展示本届已有的报名，不放出任何可提交的表单
            body = (singles ? renderSinglesDone(singles, open) : '') +
                (team ? renderTeamDone(team, myTeam, ctx, open) : '');
        }

        host.innerHTML = seasonSwitcherHtml(ctx) + lockNote + body;

        host.querySelectorAll('[data-enroll-tab]').forEach(btn => {
            btn.addEventListener('click', () => {
                const t = btn.getAttribute('data-enroll-tab');
                host.querySelectorAll('[data-enroll-tab]').forEach(b => {
                    const on = b === btn;
                    b.classList.toggle('active', on);
                    b.setAttribute('aria-selected', on ? 'true' : 'false');
                });
                host.querySelectorAll('[data-enroll-pane]').forEach(p => {
                    p.hidden = p.getAttribute('data-enroll-pane') !== t;
                });
            });
        });

        bindSeasonSwitcher(host);

        const sm = host.querySelector('#ttSinglesMsg');
        const sBtn = host.querySelector('#ttEnrollSingles');
        if (sBtn) {
            sBtn.addEventListener('click', async () => {
                if (sBtn.disabled) return;
                const nameEl = host.querySelector('#ttRealName');
                const classEl = host.querySelector('#ttClass');
                const realName = nameEl.value.trim();
                const grade = host.querySelector('#ttGrade').value;
                const className = classEl.value.trim();
                flag(nameEl, !realName);
                flag(classEl, !className);
                if (!realName || !className) { setMsg(sm, msg('incomplete'), 'error'); return; }
                setMsg(sm, '提交中…');
                busy(sBtn, true, '提交中…');
                let res;
                try {
                    res = await TT_AUTH.seasonRpc('enroll_singles', {
                        p_real_name: realName, p_grade: grade, p_class_name: className
                    });
                } catch (e) {
                    res = { ok: false, code: 'network' };
                }
                busy(sBtn, false);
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
        const dis = open ? '' : ' disabled';
        return '<div class="tt-note-box" style="margin-bottom:18px;">' +
            '团体赛由队长建队，再把邀请码发给队友；每队 3–4 人。' +
            '建队时同时登记队长本人，之后队友凭邀请码加入。' +
            '</div>' +
            '<div class="tt-form-row"><label for="ttTeamName">队名（队长填）</label>' +
            '<input id="ttTeamName" type="text" placeholder="例如 高二六班二队"' + dis + '></div>' +
            '<div class="tt-form-row"><label for="ttCreateName">你的真实姓名（队长）</label>' +
            '<input id="ttCreateName" type="text" placeholder="与学籍一致，会显示在队伍名单里" autocomplete="off"' + dis + '></div>' +
            '<div class="tt-form-row"><label for="ttCreateGrade">年级</label>' +
            '<select id="ttCreateGrade"' + dis + '>' + gradeOptions() + '</select></div>' +
            '<div class="tt-form-row"><label for="ttCreateClass">班级</label>' +
            '<input id="ttCreateClass" type="text" placeholder="例如 高二6班" autocomplete="off"' + dis + '></div>' +
            '<div class="tt-form-actions"><button type="button" class="btn btn-primary btn-sm" id="ttCreateTeam"' +
            dis + '>创建队伍</button></div>' +
            '<div class="tt-form-msg" id="ttTeamMsg"></div>' +
            '<hr style="border:none;border-top:1px dashed var(--border-color);margin:22px 0;">' +
            '<div class="tt-form-row"><label for="ttJoinCode">已有邀请码？直接加入</label>' +
            '<input id="ttJoinCode" type="text" placeholder="6 位邀请码" maxlength="6" autocomplete="off"' + dis + '></div>' +
            '<div class="tt-form-row"><label for="ttJoinName">真实姓名</label>' +
            '<input id="ttJoinName" type="text" placeholder="与学籍一致"' + dis + '></div>' +
            '<div class="tt-form-row"><label for="ttJoinGrade">年级</label>' +
            '<select id="ttJoinGrade"' + dis + '>' + gradeOptions() + '</select></div>' +
            '<div class="tt-form-row"><label for="ttJoinClass">班级</label>' +
            '<input id="ttJoinClass" type="text" placeholder="例如 高二6班"' + dis + '></div>' +
            '<div class="tt-form-actions"><button type="button" class="btn btn-secondary btn-sm" id="ttJoinTeam"' +
            dis + '>加入队伍</button></div>' +
            '<div class="tt-form-msg" id="ttJoinMsg"></div>';
    }

    function renderTeamDone(entry, team, ctx, open) {
        const members = ctx.entries.filter(e => e.team_id === entry.team_id);
        const isCaptain = team && String(team.captain_id) === String(ctx.sessionId);
        const count = members.length;
        const full = count >= 4;
        const teamName = team ? team.name : '我的队伍';
        let hint = '';
        if (count < 3) hint = '还差 ' + (3 - count) + ' 人才能成队（每队 3–4 人），把邀请码发给同学吧。';
        else if (count === 3) hint = '已够 3 人成队，还可以再加 1 人。';
        else hint = '队伍已满 4 人。';
        return '<div class="tt-note-box tt-team-box">' +
            '<strong>' + escapeHtml(teamName) + '</strong>' +
            (isCaptain ? '<span class="tt-team-tag">队长</span>' : '') +
            '<span class="tt-team-count">' + count + ' / 4 人</span><br>' +
            (team && open && isCaptain
                ? '<div class="tt-invite-line">邀请码 <code>' + escapeHtml(team.invite_code) + '</code>' +
                  '<button type="button" class="btn btn-secondary btn-sm" data-copy-code="' + escapeHtml(team.invite_code) + '">复制</button>' +
                  '<span class="tt-form-hint">发给队友，他们填这个码就能加入。</span></div>'
                : '') +
            '<ul class="tt-team-members">' +
            members.map(m => {
                const cap = team && String(m.user_id) === String(team.captain_id);
                return '<li>' +
                    '<span class="tt-team-member-name">' + escapeHtml(m.real_name) +
                    (cap ? '<em>队长</em>' : '') + '</span>' +
                    '<span class="tt-team-member-meta">' + escapeHtml(m.grade) + ' ' + escapeHtml(m.class_name) + '</span>' +
                    (isCaptain && open && String(m.user_id) !== String(ctx.sessionId)
                        ? '<button type="button" class="btn btn-secondary btn-sm" data-remove-member="' + escapeHtml(m.id) + '">移除</button>' : '') +
                    '</li>';
            }).join('') +
            '</ul>' +
            '<p class="tt-form-hint" style="margin:8px 0 0;">' + escapeHtml(hint) + '</p>' +
            (!team
                ? '<div class="tt-form-msg is-error" style="margin-top:8px;">队伍信息没有读到，可能已经解散。刷新一下；仍然看不到就找组委会核对。</div>'
                : '') +
            (open ? '<button type="button" class="btn btn-secondary btn-sm" id="ttLeaveTeam" style="margin-top:12px;">退出队伍</button>' : '') +
            '</div><div class="tt-form-msg" id="ttTeamMsg"></div>';
    }

    function bindTeamActions(host, ctx) {
        const tm = host.querySelector('#ttTeamMsg');

        const createBtn = host.querySelector('#ttCreateTeam');
        if (createBtn) {
            createBtn.addEventListener('click', async () => {
                if (createBtn.disabled) return;
                const nameEl = host.querySelector('#ttTeamName');
                const realEl = host.querySelector('#ttCreateName');
                const classEl = host.querySelector('#ttCreateClass');
                const gradeEl = host.querySelector('#ttCreateGrade');
                const name = nameEl.value.trim();
                const realName = realEl.value.trim();
                const className = classEl.value.trim();
                flag(nameEl, !name); flag(realEl, !realName); flag(classEl, !className);
                if (!name) { setMsg(tm, '请先填队名。', 'error'); nameEl.focus(); return; }
                if (!realName || !className) {
                    setMsg(tm, msg('incomplete'), 'error');
                    (realName ? classEl : realEl).focus();
                    return;
                }
                setMsg(tm, '创建中…');
                busy(createBtn, true, '创建中…');
                let res;
                try {
                    res = await TT_AUTH.seasonRpc('create_team', {
                        p_name: name, p_real_name: realName,
                        p_grade: gradeEl.value, p_class_name: className
                    });
                } catch (e) { res = { ok: false, code: 'network' }; }
                busy(createBtn, false);
                if (res.ok) { setMsg(tm, '队伍已创建，邀请码 ' + res.invite_code + '，正在刷新…', 'ok'); setTimeout(() => location.reload(), 900); }
                else setMsg(tm, msg(res.code), 'error');
            });
        }

        const joinBtn = host.querySelector('#ttJoinTeam');
        if (joinBtn) {
            joinBtn.addEventListener('click', async () => {
                if (joinBtn.disabled) return;
                const codeEl = host.querySelector('#ttJoinCode');
                const nameEl = host.querySelector('#ttJoinName');
                const classEl = host.querySelector('#ttJoinClass');
                const code = codeEl.value.trim();
                const realName = nameEl.value.trim();
                const grade = host.querySelector('#ttJoinGrade').value;
                const className = classEl.value.trim();
                const jm = host.querySelector('#ttJoinMsg');
                flag(codeEl, !code); flag(nameEl, !realName); flag(classEl, !className);
                if (!code) { setMsg(jm, '请填写邀请码。', 'error'); codeEl.focus(); return; }
                if (!realName || !className) { setMsg(jm, msg('incomplete'), 'error'); return; }
                setMsg(jm, '加入中…');
                busy(joinBtn, true, '加入中…');
                let check, res;
                try {
                    check = await TT_AUTH.seasonRpc('join_team', { p_code: code });
                    if (!check.ok) {
                        busy(joinBtn, false);
                        flag(codeEl, true);
                        setMsg(jm, msg(check.code), 'error');
                        return;
                    }
                    res = await TT_AUTH.seasonRpc('complete_team_entry', {
                        p_team_id: check.team_id, p_real_name: realName,
                        p_grade: grade, p_class_name: className
                    });
                } catch (e) {
                    res = { ok: false, code: 'network' };
                }
                busy(joinBtn, false);
                if (res.ok) { setMsg(jm, '已加入，正在刷新…', 'ok'); setTimeout(() => location.reload(), 600); }
                else setMsg(jm, msg(res.code), 'error');
            });
        }

        const cancelBtn = host.querySelector('#ttCancelSingles');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', async () => {
                if (cancelBtn.disabled) return;
                busy(cancelBtn, true, '撤回中…');
                let res;
                try { res = await TT_AUTH.seasonRpc('withdraw_singles', {}); }
                catch (e) { res = { ok: false, code: 'network' }; }
                if (!res.ok) {
                    busy(cancelBtn, false);
                    setMsg(tm || host.querySelector('#ttSinglesMsg'), msg(res.code), 'error');
                    return;
                }
                location.reload();
            });
        }

        const leaveBtn = host.querySelector('#ttLeaveTeam');
        if (leaveBtn) {
            leaveBtn.addEventListener('click', async () => {
                if (leaveBtn.disabled) return;
                busy(leaveBtn, true, '退出中…');
                let res;
                try { res = await TT_AUTH.seasonRpc('leave_team', {}); }
                catch (e) { res = { ok: false, code: 'network' }; }
                if (!res.ok) { busy(leaveBtn, false); setMsg(tm, msg(res.code), 'error'); return; }
                setMsg(tm, '已退出，正在刷新…', 'ok');
                setTimeout(() => location.reload(), 500);
            });
        }

        host.querySelectorAll('[data-remove-member]').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (btn.disabled) return;
                busy(btn, true, '移除中…');
                let res;
                try { res = await TT_AUTH.rpc('remove_member', { p_member_entry: btn.getAttribute('data-remove-member') }); }
                catch (e) { res = { ok: false, code: 'network' }; }
                if (!res.ok) { busy(btn, false); setMsg(tm, msg(res.code), 'error'); return; }
                setMsg(tm, '已移除，正在刷新…', 'ok');
                setTimeout(() => location.reload(), 500);
            });
        });

        host.querySelectorAll('[data-copy-code]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const code = btn.getAttribute('data-copy-code') || '';
                let done = false;
                try {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        await navigator.clipboard.writeText(code);
                        done = true;
                    }
                } catch (e) { /* 落到下面的兜底复制 */ }
                if (!done) {
                    const ta = document.createElement('textarea');
                    ta.value = code;
                    ta.setAttribute('readonly', '');
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    try { done = document.execCommand('copy'); } catch (e) { /* 忽略 */ }
                    document.body.removeChild(ta);
                }
                setMsg(tm, done ? '邀请码已复制：' + code : '复制没有成功，邀请码是 ' + code, done ? 'ok' : '');
            });
        });
    }

    /* ---------------- 页面挂载 ---------------- */

    async function mount() {
        const host = document.querySelector('[data-enroll-host]');
        const authOnly = document.querySelector('[data-auth-host]');
        if (!host && !authOnly) return;

        // 赛季清单要先到位：报名写库要带赛季，页面上也要写清「报的是哪一届」
        try { await ttSeasons(); } catch (e) { /* 取不到就用内置清单 */ }
        // 报名窗口要看 tournament.json 的日期。tournament.js 的加载是异步的；
        // 这里显式确保本届配置已经就位，避免它还没到就按「没有配置」放出报名表。
        try {
            const t = await loadDataFile('tournament.json', { noStore: true });
            if (t && window.TT && TT.state) TT.state.tournament = t;
        } catch (e) { /* 取不到就按「报名信息读不到」处理，宁可先挡住表单 */ }

        if (!TT_AUTH.ready()) {
            if (host) renderOffline(host);
            if (authOnly) renderOffline(authOnly, 'account');
            return;
        }

        let session = null;
        try {
            session = await TT_AUTH.restore();
        } catch (e) {
            session = TT_AUTH.getSession();
        }

        if (authOnly) {
            if (session) {
                authOnly.innerHTML = '<div class="tt-note-box tt-signed-in-box">' +
                    '<i class="fa-solid fa-circle-user" aria-hidden="true"></i>' +
                    '<div>已登录：<strong data-account-label>' + escapeHtml(session.name || session.username) + '</strong><br>' +
                    '用户名 <code>' + escapeHtml(session.username || '') + '</code>，显示名会出现在报名表与队伍名单里。' +
                    '可以直接去报名页报名单打或组建队伍。</div>' +
                    '</div>' +
                    '<div class="tt-form-card tt-account-card">' +
                    '<div class="tt-form-row"><label for="ttAccountName">显示名</label>' +
                    '<div class="tt-account-inline">' +
                    '<input id="ttAccountName" type="text" maxlength="24" autocomplete="nickname" value="' + escapeHtml(session.name || session.username || '') + '">' +
                    '<button type="button" class="btn btn-secondary btn-sm" id="ttSaveName">保存</button>' +
                    '</div>' +
                    '<p class="tt-form-hint">1–24 个字符。改的是页面上怎么称呼你，不影响登录。</p></div>' +
                    '<div class="tt-form-msg" id="ttAccountMsg" role="status" aria-live="polite"></div>' +
                    '<hr style="border:none;border-top:1px dashed var(--border-color);margin:18px 0;">' +
                    '<div class="tt-form-row"><label for="ttAccountPass">新密码</label>' +
                    '<div class="tt-account-inline">' +
                    '<input id="ttAccountPass" type="password" autocomplete="new-password" placeholder="至少 8 位">' +
                    '<button type="button" class="btn btn-secondary btn-sm" id="ttSavePass">改密码</button>' +
                    '</div>' +
                    '<p class="tt-form-hint">改完立即生效，下次登录用新密码。忘记旧密码请找组委会重置。</p></div>' +
                    '<div class="tt-form-msg" id="ttPassMsg" role="status" aria-live="polite"></div>' +
                    '</div>' +
                    '<div class="tt-form-actions"><a class="btn btn-primary btn-sm" href="enroll.html">去报名</a>' +
                    '<button type="button" class="btn btn-secondary btn-sm" data-logout>退出登录</button></div>';

                const out = authOnly.querySelector('[data-logout]');
                if (out) out.addEventListener('click', async () => {
                    busy(out, true, '退出中…');
                    await TT_AUTH.logout();
                    location.reload();
                });

                const nameInput = authOnly.querySelector('#ttAccountName');
                const nameBtn = authOnly.querySelector('#ttSaveName');
                const nameMsg = authOnly.querySelector('#ttAccountMsg');
                if (nameBtn) nameBtn.addEventListener('click', async () => {
                    if (nameBtn.disabled) return;
                    const name = nameInput.value.trim();
                    flag(nameInput, !name || name.length > 24);
                    if (!name) { setMsg(nameMsg, '显示名不能为空。', 'error'); nameInput.focus(); return; }
                    if (name.length > 24) { setMsg(nameMsg, '显示名最多 24 个字符。', 'error'); nameInput.focus(); return; }
                    setMsg(nameMsg, '保存中…');
                    busy(nameBtn, true, '保存中…');
                    let res;
                    try { res = await TT_AUTH.updateDisplayName(name); }
                    catch (e) { res = { ok: false, code: 'network' }; }
                    busy(nameBtn, false);
                    if (res.ok) {
                        setMsg(nameMsg, '显示名已更新。', 'ok');
                        const label = authOnly.querySelector('[data-account-label]');
                        if (label) label.textContent = res.display_name || name;
                    } else {
                        setMsg(nameMsg, msg(res.code), 'error');
                    }
                });

                const passInput = authOnly.querySelector('#ttAccountPass');
                const passBtn = authOnly.querySelector('#ttSavePass');
                const passMsg = authOnly.querySelector('#ttPassMsg');
                if (passBtn) passBtn.addEventListener('click', async () => {
                    if (passBtn.disabled) return;
                    const pass = passInput.value;
                    flag(passInput, pass.length < 8);
                    if (pass.length < 8) { setMsg(passMsg, msg('weak_password'), 'error'); passInput.focus(); return; }
                    setMsg(passMsg, '提交中…');
                    busy(passBtn, true, '提交中…');
                    let res;
                    try { res = await TT_AUTH.changePassword(pass); }
                    catch (e) { res = { ok: false, code: 'network' }; }
                    busy(passBtn, false);
                    if (res.ok) {
                        passInput.value = '';
                        setMsg(passMsg, '密码已经改好，下次登录用新密码。', 'ok');
                    } else {
                        setMsg(passMsg, msg(res.code), 'error');
                    }
                });
            } else {
                renderAuth(authOnly);
            }
            return;
        }

        if (!session) {
            const meta = (typeof ttSeasonMeta === 'function') ? ttSeasonMeta() : {};
            const win = TT_AUTH.enrollWindow(meta, null);
            const note = enrollNoticeHtml(win, meta.label || ttSeasonLabel(ttCurrentSeason()));
            renderAuth(host);
            if (note) host.insertAdjacentHTML('afterbegin', note);
            return;
        }

        let entries = null, teams = null, seasonState = null;
        try {
            [entries, teams, seasonState] = await Promise.all([
                TT_AUTH.fetchEntries(),
                TT_AUTH.fetchTeams(),
                (typeof TT_AUTH.fetchSeasonState === 'function') ? TT_AUTH.fetchSeasonState() : Promise.resolve(null)
            ]);
        } catch (e) { /* 取不到就按空处理；报名窗口仍由赛程配置判断 */ }
        const ctx = {
            entries: entries || [],
            teams: teams || [],
            sessionId: session.id,
            myEntries: (entries || []).filter(e => e.user_id === session.id),
            seasonMeta: (typeof ttSeasonMeta === 'function') ? ttSeasonMeta() : null,
            seasonState: seasonState,
            seasons: (typeof ttSeasons === 'function') ? await ttSeasons() : []
        };
        renderSignedIn(host, ctx);
    }

    function init() {
        // 挂载失败不能把页面留成「正在载入…」：兜底成登录表单并说明原因
        mount().catch(() => {
            const host = document.querySelector('[data-enroll-host]');
            const authOnly = document.querySelector('[data-auth-host]');
            if (host) renderAuth(host);
            else if (authOnly) renderAuth(authOnly);
        });
    }

    return { init, msg };
})();

document.addEventListener('DOMContentLoaded', () => {
    if (document.querySelector('[data-enroll-host]') || document.querySelector('[data-auth-host]')) TT_ENROLL.init();
});
