/* ========================================
   tournament.js - 赛事数据加载与渲染层

   数据源（全部由生成器产出，前端只读、不重算）：
     data/tournament.json   赛事配置与取数窗口
     data/schedule.json     全部场次（比赛日 / 时间 / 球台 / 对阵）
     data/results.json      比赛结果（比分 / 局分 / 弃权）
     data/standings.json    小组积分表（生成物）
     data/draws.json        晋级图（生成物，v3 schema）
     data/entrants.json     报名名单快照
     data/committee.json    组委会与裁判组
     data/news/index.json   资讯索引

   页面用法：给容器加 data-tt="模块名"，本文件在 DOM 就绪后自动填充。
   ======================================== */

const TT = {
    state: {
        tournament: null,
        schedule: null,
        results: null,
        standings: null,
        draws: null,
        entrants: null,
        live: null,
        committee: null,
        news: null,
        today: null,
        rendered: {}
    },
    _pollTimer: null,
    _lastSignature: {}
};

const TT_EVENT_LABEL = { singles: '单打', team: '团体' };

/* ---------------- 取数 ---------------- */

async function ttLoadCore(opts) {
    const noStore = !!(opts && opts.noStore);
    const T = TT.state;
    const [tournament, schedule, results, standings, entrants, committee, news, draws] = await Promise.all([
        loadDataFile('tournament.json', { noStore }),
        loadDataFile('schedule.json', { noStore }),
        loadDataFile('results.json', { noStore }),
        loadDataFile('standings.json', { noStore }),
        loadDataFile('entrants.json', { noStore }),
        loadDataFile('committee.json', { noStore }),
        loadDataFile('news/index.json', { noStore }),
        loadDataFile('draws.json', { noStore })
    ]);
    T.tournament = tournament || T.tournament;
    T.schedule = schedule || T.schedule;
    T.results = results || T.results;
    T.standings = standings || T.standings;
    T.entrants = entrants || T.entrants;
    T.committee = committee || T.committee;
    T.news = news || T.news;
    T.draws = draws || T.draws;
    T.today = todayStr();

    const ui = (T.tournament && T.tournament.ui) || {};
    TT._pollTimer = (ui.pollSeconds || 60) * 1000;
}

/* ---------------- 小工具 ---------------- */

function ttMatches() {
    const sc = TT.state.schedule;
    if (!sc) return [];
    return Array.isArray(sc) ? sc : (sc.matches || []);
}

function ttMatchById(id) {
    return ttMatches().find(m => m.id === id) || null;
}

function ttResults() {
    const r = TT.state.results;
    if (!r) return [];
    return Array.isArray(r) ? r : (r.results || []);
}

function ttResultFor(scheduleId) {
    return ttResults().find(r => r.scheduleId === scheduleId) || null;
}

function ttDays() {
    const sc = TT.state.schedule;
    if (!sc || Array.isArray(sc)) return [];
    return sc.days || [];
}

/** 比赛日序号（赛程里 days[].day → date 映射） */
function ttDayOf(date) {
    const d = ttDays().find(x => x.date === date);
    return d ? d.day : null;
}

function ttEventLabel(ev) {
    return TT_EVENT_LABEL[ev] || '比赛';
}

function ttWindow(key, fallback) {
    const ui = (TT.state.tournament && TT.state.tournament.ui) || {};
    return Object.assign({}, fallback, ui[key] || {});
}

function ttScoreHtml(result) {
    if (!result) return '';
    const cls = result.walkover ? 'tt-score is-walkover' : 'tt-score';
    // 归档数据（主站迁移）的比分是多盘累加，不是五局三胜的局分，用「盘」标注避免误读
    const suffix = result.units === 'boards' ? ' 盘' : '';
    const label = result.walkover ? result.score + '（弃权）' : result.score + suffix;
    return '<span class="' + cls + '">' + escapeHtml(label) + '</span>';
}

function ttGamesText(result) {
    if (!result) return '';
    if (result.walkover) return '对手弃权';
    if (!(result.games || []).length) return '';   // 归档数据没有逐局比分，整段留空
    return (result.games || []).join(' · ');
}

function ttMatchStatus(match) {
    const r = ttResultFor(match.id);
    if (r) return 'final';
    if (match.status === 'live') return 'live';
    return 'scheduled';
}

function ttStatusBadge(match) {
    const st = ttMatchStatus(match);
    if (st === 'final') return '<span class="tt-badge tt-badge-final">已结束</span>';
    if (st === 'live') return '<span class="tt-badge tt-badge-live">进行中</span>';
    return '<span class="tt-badge tt-badge-scheduled">待赛</span>';
}

function ttNamesLine(match, result) {
    const names = match.competitors || ['', ''];
    const uidOf = (name) => {
        const e = ((TT.state.entrants && TT.state.entrants.entries) || [])
            .find(x => x.realName === name);
        return e ? e.clubUid : null;
    };
    if (!result) {
        return '<span class="tt-vs">' + playerNameHtml(names[0] || '待定', uidOf(names[0]), 'tt-player-link') + '</span>' +
            '<span class="tt-vs-sep">vs</span>' +
            '<span class="tt-vs">' + playerNameHtml(names[1] || '待定', uidOf(names[1]), 'tt-player-link') + '</span>';
    }
    const winnerFirst = result.winner === names[0];
    const wName = result.winner;
    const lName = winnerFirst ? names[1] : names[0];
    return '<span class="tt-vs tt-win">' + playerNameHtml(wName, uidOf(wName), 'tt-player-link') + '</span>' +
        '<span class="tt-vs-sep">vs</span>' +
        '<span class="tt-vs tt-lose">' + playerNameHtml(lName, uidOf(lName), 'tt-player-link') + '</span>';
}

function ttMatchMeta(match) {
    const parts = [];
    if (match.date) parts.push(formatDateWithWeek(match.date, match.startTime));
    if (match.table) parts.push(match.table);
    if (match.roundLabel) parts.push(match.roundLabel);
    return parts.join(' · ');
}

/* ---------------- 首页：最新战报 ---------------- */

function ttRecentResultDays(limitDays) {
    const results = ttResults();
    if (!results.length) return [];
    const dates = Array.from(new Set(results.map(r => r.date))).sort().reverse();
    return dates.slice(0, limitDays).map(date => ({
        date,
        day: ttDayOf(date),
        rows: results.filter(r => r.date === date)
            .slice()
            .sort((a, b) => String(a.scheduleId).localeCompare(String(b.scheduleId)))
    }));
}

function ttRenderResultsBlock(host, opts) {
    const cfg = ttWindow('results', { days: 3, initial: 6 });
    const limitDays = (opts && opts.days) || cfg.days || 3;
    const initial = (opts && opts.initial) || cfg.initial || 6;
    const groups = ttRecentResultDays(limitDays);

    if (!groups.length) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-clock"></i><p>比赛尚未开始，赛果会在每个比赛日结束后更新。</p></div>';
        return;
    }

    let shown = 0;
    const sections = groups.map(g => {
        if (!g.rows.length) return '';
        const title = '第 ' + (g.day ? g.day + ' 比赛日' : '比赛日') + ' · ' + formatDateWithWeek(g.date);
        const items = g.rows.map(r => {
            const m = ttMatchById(r.scheduleId) || { competitors: [r.winner, r.loser] };
            shown++;
            const hidden = shown > initial ? ' data-collapsed="1" hidden' : '';
            return '<li class="tt-result-row" data-collapsed-item' + hidden + '>' +
                '<div class="tt-result-main">' +
                '<span class="tt-type-pill">' + escapeHtml(ttEventLabel(m.event)) + '</span>' +
                ttNamesLine(m, r) +
                ttScoreHtml(r) +
                '</div>' +
                '<div class="tt-result-sub">' +
                '<span>' + escapeHtml(ttGamesText(r)) + '</span>' +
                '<span>' + escapeHtml([m.roundLabel, m.table].filter(Boolean).join(' · ')) + '</span>' +
                '</div>' +
                '</li>';
        }).join('');
        return '<div class="tt-day-group">' +
            '<h4 class="tt-day-title">' + escapeHtml(title) + '</h4>' +
            '<ul class="tt-result-list">' + items + '</ul>' +
            '</div>';
    }).join('');

    const hasMore = shown > initial;
    host.innerHTML = sections +
        (hasMore ? '<button type="button" class="tt-expand" data-expand-toggle>' +
            '<span data-expand-label>展开全部（' + shown + ' 场）</span>' +
            '<i class="fa-solid fa-chevron-down"></i></button>' : '');
}

/* ---------------- 首页：赛程前瞻 ---------------- */

/** 从「今天」起取 N 个自然日，逐日列出赛程；没有安排的日子保留「无比赛」。
 *  赛事开始前窗口自动前移到首个比赛日（否则整屏都是「无比赛」，没有信息量）；
 *  赛事结束后改为提示已结束。 */
function ttUpcomingDays(limitDays, todayOverride) {
    const today = todayOverride || TT.state.today || todayStr();
    const days = ttDays();
    const all = ttMatches();
    const out = [];
    const firstDay = days.length ? days[0].date : null;
    const lastDay = days.length ? days[days.length - 1].date : null;
    let cursor = today;

    if (lastDay && today > lastDay) return { list: [], ended: true };
    if (firstDay && today < firstDay) cursor = firstDay;

    for (let i = 0; i < limitDays; i++) {
        const date = cursor;
        const list = all.filter(m => m.date === date).slice()
            .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
        const dayInfo = days.find(d => d.date === date);
        out.push({ date, day: dayInfo ? dayInfo.day : null, label: dayInfo ? dayInfo.label : '', matches: list });
        cursor = addDaysStr(cursor, 1);
    }
    return { list: out, ended: false };
}

function ttRenderUpcomingBlock(host, opts) {
    const cfg = ttWindow('upcoming', { days: 3, initial: 6 });
    const limitDays = (opts && opts.days) || cfg.days || 3;
    const initial = (opts && opts.initial) || cfg.initial || 6;
    const upcoming = ttUpcomingDays(limitDays);
    // 归档赛事：赛程前瞻没有意义，直接说明已结束
    if (TT.state.tournament && TT.state.tournament.archive) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-solid fa-flag-checkered"></i>' +
            '<p>本届赛事已结束，全部比分可在「比赛结果」与「个人赛 / 团体赛」页查看。</p></div>';
        return;
    }
    const groups = upcoming.list;

    if (upcoming.ended) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-solid fa-flag-checkered"></i>' +
            '<p>本届赛事已经结束，全部比分可在「最新战报」与「完整赛程」里查看。</p></div>';
        return;
    }

    let shown = 0;
    let total = 0;
    const sections = groups.map(g => {
        const t = parseDate(g.date);
        const weekText = t ? CN_WEEKDAYS[t.getDay()] : '';
        if (!g.matches.length) {
            return '<div class="tt-day-group is-empty">' +
                '<h4 class="tt-day-title">' + escapeHtml(formatDate(g.date) + '（' + weekText + '）') +
                '<span>无比赛</span></h4>' +
                '</div>';
        }
        const head = '第 ' + g.day + ' 比赛日 · ' + formatDateWithWeek(g.date) + (g.label ? ' · ' + g.label : '');
        total += g.matches.length;
        const items = g.matches.map(m => {
            shown++;
            const hidden = shown > initial ? ' data-collapsed="1" hidden' : '';
            const res = ttResultFor(m.id);
            const pending = m.pending && !res;
            return '<li class="tt-fixture-row" data-collapsed-item' + hidden + '>' +
                '<div class="tt-fixture-main">' +
                '<span class="tt-fixture-time">' + escapeHtml(m.startTime || '') + '</span>' +
                '<span class="tt-type-pill">' + escapeHtml(ttEventLabel(m.event)) + '</span>' +
                ttNamesLine(m, res) +
                (res ? ttScoreHtml(res) : ttStatusBadge(m)) +
                '</div>' +
                '<div class="tt-fixture-sub">' +
                '<span>' + escapeHtml([m.roundLabel, m.table].filter(Boolean).join(' · ')) + '</span>' +
                (pending ? '<span class="tt-pending-note">对阵待定</span>' : '') +
                '</div>' +
                '</li>';
        }).join('');
        return '<div class="tt-day-group">' +
            '<h4 class="tt-day-title">' + escapeHtml(head) + '</h4>' +
            '<ul class="tt-result-list">' + items + '</ul>' +
            '</div>';
    }).join('');

    const hasMore = shown > initial;
    host.innerHTML = sections +
        (hasMore ? '<button type="button" class="tt-expand" data-expand-toggle>' +
            '<span data-expand-label>展开全部（' + total + ' 场）</span>' +
            '<i class="fa-solid fa-chevron-down"></i></button>' : '');
}

/* ---------------- 首页：最新资讯 ---------------- */

function ttNewsTagLabel(tag) {
    return ({ notice: '通知', change: '变更', report: '战报', result: '赛果', schedule: '赛程' })[tag] || '资讯';
}

function ttRenderNewsBlock(host, opts) {
    const cfg = ttWindow('news', { days: 30, initial: 6 });
    const initial = (opts && opts.initial) || cfg.initial || 6;
    const rows = (TT.state.news || []).filter(n => n && n.visible !== false);
    if (!rows.length) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-newspaper"></i><p>暂无资讯。</p></div>';
        return;
    }
    const items = rows.map((n, i) => {
        const hidden = i >= initial ? ' data-collapsed="1" hidden' : '';
        return '<li class="tt-news-row" data-collapsed-item' + hidden + '>' +
            '<a class="tt-news-link" href="news-detail.html?id=' + encodeURIComponent(n.id || '') + '">' +
            '<span class="tt-news-date">' + escapeHtml(formatDate(n.date)) + '</span>' +
            '<span class="tt-type-pill">' + escapeHtml(ttNewsTagLabel(n.tag)) + '</span>' +
            '<span class="tt-news-title">' + escapeHtml(n.title || '') + '</span>' +
            (n.excerpt ? '<span class="tt-news-excerpt">' + escapeHtml(n.excerpt) + '</span>' : '') +
            '</a>' +
            '</li>';
    }).join('');
    const hasMore = rows.length > initial;
    host.innerHTML = '<ul class="tt-news-list">' + items + '</ul>' +
        (hasMore ? '<button type="button" class="tt-expand" data-expand-toggle>' +
            '<span data-expand-label>展开全部（' + rows.length + ' 条）</span>' +
            '<i class="fa-solid fa-chevron-down"></i></button>' : '');
}

/* ---------------- 小组积分表 ---------------- */

function ttStandingRows(groupRows) {
    return (groupRows || []).map(r => {
        const diff = (r.gamesWon || 0) - (r.gamesLost || 0);
        const pdiff = r.pointsWon - r.pointsLost;
        return '<tr class="' + (r.qualified ? 'is-qualified' : '') + '">' +
            '<td class="tt-rank">' + escapeHtml(String(r.rank || '')) + '</td>' +
            '<td class="tt-name">' + escapeHtml(r.name || '') + '</td>' +
            '<td>' + (r.played || 0) + '</td>' +
            '<td>' + (r.won || 0) + '</td>' +
            '<td>' + (r.lost || 0) + '</td>' +
            '<td>' + (diff > 0 ? '+' + diff : diff) + '</td>' +
            '<td>' + (pdiff > 0 ? '+' + pdiff : pdiff) + '</td>' +
            '</tr>';
    }).join('');
}

function ttRenderStandings(host, opts) {
    const st = TT.state.standings;
    if (!st) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-table-list"></i><p>小组赛开始后这里会显示各组积分表。</p></div>';
        return;
    }

    if (opts && opts.event === 'team') {
        const rows = ((st.team || {}).rows) || [];
        host.innerHTML = '<div class="tt-standings-grid">' +
            ttStandingTable('团体循环', rows, true, '队伍', !!(st.team || {}).complete) + '</div>';
        return;
    }

    const groups = st.groups || [];
    if (!groups.length) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-table-list"></i><p>还没有分组结果。</p></div>';
        return;
    }
    host.innerHTML = '<div class="tt-standings-grid">' +
        groups.map(g => ttStandingTable(g.name + '组', g.rows, true, '选手', !!g.complete)).join('') +
        '</div>';
}

function ttStandingTable(title, rows, showQualified, nameHeader, complete) {
    const colName = nameHeader || '选手';
    const list = rows || [];
    return '<div class="tt-standings-card">' +
        '<h4 class="tt-standings-title">' + escapeHtml(title) + '</h4>' +
        '<div class="tt-table-wrap"><table class="tt-table tt-standings-table">' +
        '<thead><tr>' +
        '<th scope="col">#</th><th scope="col">' + escapeHtml(colName) + '</th><th scope="col">场次</th>' +
        '<th scope="col">胜</th><th scope="col">负</th><th scope="col" title="净胜局">局差</th><th scope="col" title="净胜分">分差</th>' +
        '</tr></thead><tbody>' + ttStandingRows(list) + '</tbody></table></div>' +
        (showQualified && list.some(r => r.qualified)
            ? '<p class="tt-standings-note">前 2 名进入下一阶段</p>'
            : (complete ? '' : '<p class="tt-standings-note">循环赛进行中，出线名单待全部打完</p>')) +
        '</div>';
}

/* ---------------- 晋级图（复用 draws-viewer）---------------- */

function ttDrawFor(event) {
    const draws = TT.state.draws;
    if (!draws) return null;
    const list = Array.isArray(draws) ? draws : [draws];
    return list.find(d => d.id === 'd-' + event) || null;
}

function ttRenderDraw(host, event) {
    const draw = ttDrawFor(event);
    if (!draw) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-diagram-project"></i><p>对阵表尚未生成。</p></div>';
        return;
    }
    if (typeof initDrawsViewer !== 'function') {
        host.innerHTML = '<div class="tt-empty"><p>对阵表暂时无法显示。</p></div>';
        return;
    }
    host.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'tt-draw-box';
    host.appendChild(box);
    box.id = 'ttDrawViewer-' + event;
    initDrawsViewer(box.id, draw);
}

/* ---------------- 首页：晋级区域（小组赛显示积分表 / 淘汰赛显示树状图）---------------- */

function ttStageInfo() {
    const results = ttResults();
    const matches = ttMatches();
    const groupMatches = matches.filter(m => m.stage === 'group');
    const koMatches = matches.filter(m => m.stage === 'ko');
    const groupDone = groupMatches.length > 0 && groupMatches.every(m => !!ttResultFor(m.id));
    const koStarted = koMatches.some(m => !!ttResultFor(m.id));
    return {
        groupDone,
        koStarted,
        stage: koStarted || groupDone ? 'ko' : 'group'
    };
}

function ttRenderStageBlock(host, opts) {
    const event = (opts && opts.event) || 'singles';
    const info = ttStageInfo();
    const stage = (opts && opts.forceStage) || info.stage;

    const tabs = '<div class="tt-stage-tabs" role="tablist">' +
        '<button type="button" class="tt-stage-tab' + (stage === 'group' ? ' active' : '') + '" data-stage-tab="group">小组赛积分表</button>' +
        '<button type="button" class="tt-stage-tab' + (stage === 'ko' ? ' active' : '') + '" data-stage-tab="ko">淘汰赛对阵</button>' +
        '</div>';

    const body = '<div class="tt-stage-body" data-stage-body>' +
        '<div class="tt-stage-pane' + (stage === 'group' ? ' active' : '') + '" data-stage-pane="group"></div>' +
        '<div class="tt-stage-pane' + (stage === 'ko' ? ' active' : '') + '" data-stage-pane="ko"></div>' +
        '</div>';

    host.innerHTML = tabs + body;

    const paneGroup = host.querySelector('[data-stage-pane="group"]');
    const paneKo = host.querySelector('[data-stage-pane="ko"]');
    ttRenderStandings(paneGroup, { event });
    ttRenderDraw(paneKo, event);

    host.querySelectorAll('[data-stage-tab]').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = btn.getAttribute('data-stage-tab');
            host.querySelectorAll('[data-stage-tab]').forEach(b => b.classList.toggle('active', b === btn));
            host.querySelectorAll('[data-stage-pane]').forEach(p => {
                p.classList.toggle('active', p.getAttribute('data-stage-pane') === target);
            });
        });
    });
}

/* ---------------- 赛程 / 结果 / 报名表列表页 ---------------- */

function ttRenderSchedule(host, opts) {
    const event = (opts && opts.event) || '';
    const matches = ttMatches().filter(m => !event || m.event === event);
    if (!matches.length) {
        host.innerHTML = '<div class="tt-empty"><p>暂无赛程。</p></div>';
        return;
    }
    const days = ttDays();
    const html = days.map(d => {
        const list = matches.filter(m => m.date === d.date)
            .slice().sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
        if (!list.length) return '';
        return '<section class="tt-schedule-day">' +
            '<h3 class="tt-schedule-day-title">第 ' + d.day + ' 比赛日<span>' +
            escapeHtml(formatDateWithWeek(d.date)) + ' · ' + escapeHtml(d.label || '') + '</span></h3>' +
            '<div class="tt-table-wrap"><table class="tt-table tt-schedule-table">' +
            '<thead><tr><th scope="col">时间</th><th scope="col">球台</th><th scope="col">项目</th>' +
            '<th scope="col">轮次</th><th scope="col">对阵</th><th scope="col">状态</th></tr></thead>' +
            '<tbody>' + list.map(m => {
                const res = ttResultFor(m.id);
                return '<tr id="' + escapeHtml(m.id) + '">' +
                    '<td class="tt-nowrap" data-label="时间">' + escapeHtml(m.startTime || '') + '</td>' +
                    '<td class="tt-nowrap" data-label="球台">' + escapeHtml(m.table || '') + '</td>' +
                    '<td data-label="项目"><span class="tt-type-pill">' + escapeHtml(ttEventLabel(m.event)) + '</span></td>' +
                    '<td data-label="轮次">' + escapeHtml(m.roundLabel || '') + '</td>' +
                    '<td class="tt-fixture-cell" data-label="对阵">' + ttNamesLine(m, res) +
                    (res ? '<span class="tt-inline-score">' + escapeHtml(res.score) + '</span>' : '') + '</td>' +
                    '<td data-label="状态">' + ttStatusBadge(m) + '</td>' +
                    '</tr>';
            }).join('') +
            '</tbody></table></div></section>';
    }).join('');
    host.innerHTML = html || '<div class="tt-empty"><p>暂无赛程。</p></div>';
}

function ttRenderResults(host, opts) {
    const event = (opts && opts.event) || '';
    const results = ttResults().filter(r => !event || r.event === event);
    if (!results.length) {
        host.innerHTML = '<div class="tt-empty"><p>还没有比赛结果。</p></div>';
        return;
    }
    const dates = Array.from(new Set(results.map(r => r.date))).sort().reverse();
    host.innerHTML = dates.map(date => {
        const list = results.filter(r => r.date === date);
        return '<section class="tt-schedule-day">' +
            '<h3 class="tt-schedule-day-title">' +
            escapeHtml(formatDateWithWeek(date)) + '<span>' + list.length + ' 场</span></h3>' +
            '<ul class="tt-result-list">' + list.map(r => {
                const m = ttMatchById(r.scheduleId) || { competitors: [r.winner, r.loser] };
                return '<li class="tt-result-row">' +
                    '<div class="tt-result-main">' +
                    '<span class="tt-type-pill">' + escapeHtml(ttEventLabel(m.event || r.event)) + '</span>' +
                    ttNamesLine(m, r) + ttScoreHtml(r) +
                    '</div>' +
                    '<div class="tt-result-sub"><span>' + escapeHtml(ttGamesText(r)) + '</span>' +
                    '<span>' + escapeHtml([m.roundLabel, m.table].filter(Boolean).join(' · ')) + '</span></div>' +
                    '</li>';
            }).join('') + '</ul></section>';
    }).join('');
}

/* ---------------- 实时名单（在线报名后立刻可见） ---------------- */

function ttLiveBlocksPresent() {
    return !!(document.querySelector('[data-tt="entrants"]') || document.querySelector('[data-tt="teams"]'));
}

/**
 * 拉一份数据库里的当前名单。
 * 线上的报名（尤其是刚建好的队伍）不会等组委会重新导出快照，这里直接读库；
 * 取不到就保持 null，页面安静地退回快照，不显示技术错误。
 */
async function ttLoadLive() {
    if (!ttLiveBlocksPresent()) { return; }
    if (!window.TT_AUTH || typeof TT_AUTH.ready !== 'function' || !TT_AUTH.ready()) {
        TT.state.live = null;
        return;
    }
    const season = (typeof ttCurrentSeason === 'function') ? ttCurrentSeason() : '';
    try {
        const [entries, teams] = await Promise.all([
            TT_AUTH.fetchEntries({ season }),
            TT_AUTH.fetchTeams({ season })
        ]);
        if (!entries || !entries.length) { TT.state.live = null; return; }
        TT.state.live = { season, entries, teams: teams || [] };
    } catch (e) {
        TT.state.live = null;
    }
}

/** 统一成报名表 / 队伍卡能吃的行；实时数据优先，快照兜底 */
function ttEntryRows() {
    const data = TT.state.entrants;
    const staticRows = ((data && data.entries) || []).filter(e => e.visible !== false);
    const live = TT.state.live;
    const season = (typeof ttCurrentSeason === 'function') ? ttCurrentSeason() : '';
    if (!live || (live.season && live.season !== season)) return { rows: staticRows, live: false };
    const byTeam = {};
    (live.teams || []).forEach(t => { byTeam[t.id] = t; });
    const rows = (live.entries || []).map(e => {
        const t = e.team_id ? byTeam[e.team_id] : null;
        return {
            id: e.id,
            realName: e.real_name,
            grade: e.grade,
            className: e.class_name,
            event: e.event,
            teamId: e.team_id || null,
            teamName: t ? t.name : '',
            clubUid: e.club_uid || null,
            source: e.source,
            userId: e.user_id || null,
            captainId: t ? t.captain_id : null
        };
    });
    return { rows, live: true };
}

function ttRenderEntrants(host, opts) {
    const data = TT.state.entrants;
    const pick = ttEntryRows();
    const rows = pick.rows;
    const event = (opts && opts.event) || '';
    const list = rows.filter(e => !event || e.event === event)
        .slice().sort((a, b) => (a.seed || 999) - (b.seed || 999) || String(a.realName).localeCompare(String(b.realName)));

    if (!list.length) {
        host.innerHTML = '<div class="tt-empty"><p>报名名单还没有公布。</p></div>';
        return;
    }
    const linked = list.filter(e => e.clubUid).length;
    const stamp = pick.live
        ? '名单实时更新'
        : ((data && data.exportedAt) ? '名单快照：' + formatDate(data.exportedAt) : '');
    // 只有真的有班级/队伍数据时才渲染那两列（归档数据里它们为空）
    const hasClass = list.some(e => e.className && e.className !== '—');
    const hasTeam = list.some(e => e.teamName);

    host.innerHTML =
        '<div class="tt-table-wrap"><table class="tt-table tt-entrants-table">' +
        '<thead><tr><th scope="col">#</th><th scope="col">姓名</th><th scope="col">年级</th>' +
        (hasClass ? '<th scope="col">班级</th>' : '') +
        '<th scope="col">项目</th>' +
        (hasTeam ? '<th scope="col">队伍</th>' : '') +
        '</tr></thead><tbody>' +
        list.map((e, i) => '<tr>' +
            '<td class="tt-rank" data-label="#">' + (e.seed || i + 1) + '</td>' +
            '<td class="tt-name" data-label="姓名">' + playerNameHtml(e.realName, e.clubUid, 'tt-player-link') + '</td>' +
            '<td data-label="年级">' + escapeHtml(e.grade || '—') + '</td>' +
            (hasClass ? '<td data-label="班级">' + escapeHtml(e.className || '—') + '</td>' : '') +
            '<td data-label="项目"><span class="tt-type-pill">' + escapeHtml(ttEventLabel(e.event)) + '</span></td>' +
            (hasTeam ? '<td data-label="队伍">' + escapeHtml(e.teamName || '—') + '</td>' : '') +
            '</tr>').join('') +
        '</tbody></table></div>' +
        '<p class="tt-table-note">' +
        (stamp ? escapeHtml(stamp) : '') +
        (linked ? (stamp ? ' · ' : '') +
            '点姓名可查看 TA 在<a href="' + safeUrl(clubRankingUrl()) + '" target="_blank" rel="noopener">社团积分榜</a>上的档案与战绩' : '') +
        '</p>';
}

function ttRenderTeams(host) {
    const pick = ttEntryRows();
    const rows = pick.rows.filter(e => e.event === 'team');
    if (!rows.length) {
        host.innerHTML = '<div class="tt-empty"><p>团队报名还没有开始。</p></div>';
        return;
    }
    const byTeam = {};
    rows.forEach(e => {
        const key = e.teamId || e.teamName;
        if (!byTeam[key]) byTeam[key] = { name: e.teamName || '未命名队伍', members: [] };
        byTeam[key].members.push(e);
    });
    const cards = Object.keys(byTeam).map(k => byTeam[k])
        .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'))
        .map(t => {
            // 队长排在第一位，并在名字后标出来，队员一眼能认人
            t.members.sort((a, b) => {
                const ca = a.captainId && String(a.userId) === String(a.captainId) ? 0 : 1;
                const cb = b.captainId && String(b.userId) === String(b.captainId) ? 0 : 1;
                return ca - cb;
            });
            return '<div class="tt-team-card">' +
                '<h4>' + escapeHtml(t.name) + '</h4>' +
                '<ul>' + t.members.map(m => {
                    const isCap = m.captainId && String(m.userId) === String(m.captainId);
                    return '<li><span class="tt-team-name">' + playerNameHtml(m.realName, m.clubUid, 'tt-player-link') +
                        (isCap ? '<em class="tt-team-cap">队长</em>' : '') + '</span>' +
                        '<span class="tt-team-meta">' + escapeHtml([m.grade, m.className].filter(Boolean).join(' ')) + '</span></li>';
                }).join('') +
                '</ul></div>';
        }).join('');
    host.innerHTML = '<div class="tt-team-grid">' + cards + '</div>' +
        (pick.live ? '<p class="tt-table-note">名单实时更新</p>' : '');
}

function ttRenderCommittee(host) {
    const data = TT.state.committee;
    const people = (data && data.committee) || [];
    const umps = (data && data.umpires) || [];
    if (!people.length && !umps.length) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-address-book"></i>' +
            '<p>组委会与裁判组名单将在开赛前公布。</p></div>';
        return;
    }
    const cards = people.map(m => '<div class="tt-committee-card">' +
        '<div class="tt-committee-avatar">' + escapeHtml(String(m.name || '').slice(0, 1)) + '</div>' +
        '<div><h4>' + playerNameHtml(m.name, m.clubUid, 'tt-player-link') + '</h4>' +
        '<p class="tt-committee-role">' + escapeHtml(m.role || '') + '</p>' +
        '<p class="tt-committee-job">' + escapeHtml(m.job || '') + '</p>' +
        (m.grade ? '<p class="tt-committee-grade">' + escapeHtml(m.grade) + '</p>' : '') +
        '</div></div>');

    const umpsHtml = umps.map(u => '<li class="tt-umpire-item">' +
        '<span class="tt-umpire-name">' + playerNameHtml(u.name, u.clubUid, 'tt-player-link') + '</span>' +
        '<span class="tt-umpire-meta">' + escapeHtml(u.grade || '') + '</span></li>').join('');

    host.innerHTML = (cards.length ? '<div class="tt-committee-grid">' + cards.join('') + '</div>' : '') +
        (umpsHtml ? '<h3 class="tt-sub-title">裁判组</h3><ul class="tt-umpire-grid">' + umpsHtml + '</ul>' : '') +
        (data.note ? '<p class="tt-table-note">' + escapeHtml(data.note) + '</p>' : '');
}

/* ---------------- 首页：赛事头部信息 ---------------- */

function ttRenderHero(host) {
    const t = TT.state.tournament;
    if (!t) return;
    const today = TT.state.today || todayStr();
    let phase = '报名中';
    let detail = '';
    if (t.enroll && today < t.enroll.open) {
        phase = '报名未开始';
        detail = '报名 ' + formatDate(t.enroll.open) + ' 开启';
    } else if (t.enroll && today <= t.enroll.close) {
        phase = '报名中';
        detail = '截止 ' + formatDate(t.enroll.close);
    } else if (today < t.startDate) {
        phase = '报名已结束';
        detail = '开赛 ' + formatDate(t.startDate);
    } else if (today <= t.endDate) {
        phase = '比赛进行中';
        detail = '第 ' + (ttDayOf(today) || '?') + ' 比赛日';
    } else {
        phase = '赛事已结束';
        detail = '感谢参与';
    }
    host.innerHTML =
        '<span class="tt-hero-phase">' + escapeHtml(phase) + '</span>' +
        '<span class="tt-hero-detail">' + escapeHtml(detail) + '</span>' +
        '<span class="tt-hero-meta">' + escapeHtml(formatDate(t.startDate) + ' – ' + formatDate(t.endDate)) +
        ' · ' + escapeHtml(t.venue || '') + '</span>';
}

/* ---------------- 展开/收起（事件委托）---------------- */

function ttBindExpand(root) {
    root.addEventListener('click', e => {
        const btn = e.target.closest('[data-expand-toggle]');
        if (!btn) return;
        const scope = btn.closest('[data-expand-scope]') || btn.parentElement;
        const items = scope.querySelectorAll('[data-collapsed-item]');
        const collapsed = Array.from(items).some(el => el.hasAttribute('hidden'));
        items.forEach(el => { if (collapsed) el.removeAttribute('hidden'); else el.setAttribute('hidden', ''); });
        btn.classList.toggle('is-open', collapsed);
        const label = btn.querySelector('[data-expand-label]');
        if (label) {
            if (!btn.dataset.moreLabel) btn.dataset.moreLabel = label.textContent;
            label.textContent = collapsed ? '收起' : btn.dataset.moreLabel;
        }
    });
}

/* ---------------- 首页：文案（按归档/进行中切换） ---------------- */

function ttCopy() {
    const t = TT.state.tournament || {};
    const archive = !!t.archive;
    return archive ? {
        resultsDesc: '本届全部比赛结果，按比赛日分组；比分沿用社团官网口径，团体赛为多盘累加',
        stageTitle: '晋级树',
        stageDesc: '小组赛看各组积分表，淘汰赛看对阵与晋级路线；可缩放、全屏与按选手搜索',
        upcomingTitle: '赛程回顾',
        upcomingDesc: '本届已结束，赛程仅作回顾',
        newsTitle: '赛事资讯',
        newsDesc: '赛制、结果与归档说明',
        heroSlogan: (t.nameShort || '本届赛事') + ' · 已结束 · 可回看全部对阵与比分'
    } : {
        resultsDesc: '最近三个比赛日的全部比赛结果，按日分组，点开可看逐局比分',
        stageTitle: '实时晋级树',
        stageDesc: '小组赛阶段看各组积分表，淘汰赛阶段看当前轮次的对阵与下一轮去向',
        upcomingTitle: '赛程前瞻',
        upcomingDesc: '接下来三个自然日的所有比赛；没有安排的日子会明确标注「无比赛」',
        newsTitle: '最新资讯',
        newsDesc: '比赛时间与场地变更、战报和公告都会出现在这里',
        heroSlogan: '小组赛 · 淘汰赛 · 团体赛，全程赛程与赛果实时更新'
    };
}

function ttApplyCopy() {
    const c = ttCopy();
    const t = TT.state.tournament || {};
    const set = (sel, text) => {
        const el = document.querySelector(sel);
        if (el && text) el.textContent = text;
    };
    // 届次信息跟随所选赛季，避免回看 2026 时标题还写 2027；
    // 测试赛季用 editionLabel / heroTitle 覆盖，不会拼出「TEST 年校锦标赛」这种半截话。
    const seasonLabel = (typeof ttSeasonLabel === 'function') ? ttSeasonLabel(ttCurrentSeason()) : ttCurrentSeason();
    const edition = t.editionLabel || t.edition || seasonLabel;
    set('[data-copy="hero-kicker"]', 'WFLS Table Tennis · ' + edition);
    const heroTitle = t.heroTitle ||
        (t.edition ? String(t.edition) + ' 年校乒乓球锦标赛' : '');
    const h1 = document.querySelector('.hero-title');
    if (h1 && heroTitle) {
        h1.innerHTML = '武汉外国语学校<br><span class="hero-title-accent">' + escapeHtml(heroTitle) + '</span>';
    }
    // 页脚 / 导航上的品牌年份也跟着换，否则回看 2026 时页脚还写 2027
    if (t.edition) {
        document.querySelectorAll('[data-brand-year]').forEach(el => { el.textContent = String(t.edition); });
    }
    set('[data-copy="results-desc"]', c.resultsDesc);
    set('[data-copy="stage-title"]', c.stageTitle);
    set('[data-copy="stage-desc"]', c.stageDesc);
    set('[data-copy="upcoming-title"]', c.upcomingTitle);
    set('[data-copy="upcoming-desc"]', c.upcomingDesc);
    set('[data-copy="news-title"]', c.newsTitle);
    set('[data-copy="news-desc"]', c.newsDesc);
    set('[data-copy="hero-slogan"]', c.heroSlogan);
    if (t.name) document.title = t.name + ' | WFLS Table Tennis';
}

/* ---------------- 自动挂载 ---------------- */

function ttMountBlocks() {
    document.querySelectorAll('[data-tt]').forEach(host => {
        const kind = host.getAttribute('data-tt');
        const event = host.getAttribute('data-event') || '';
        const scope = host.closest('[data-expand-scope]') || host;
        if (kind === 'results') ttRenderResultsBlock(host);
        else if (kind === 'upcoming') ttRenderUpcomingBlock(host);
        else if (kind === 'news') ttRenderNewsBlock(host);
        else if (kind === 'stage') ttRenderStageBlock(host, { event });
        else if (kind === 'standings') ttRenderStandings(host, { event });
        else if (kind === 'draw') ttRenderDraw(host, event || 'singles');
        else if (kind === 'schedule') ttRenderSchedule(host, { event });
        else if (kind === 'results-full') ttRenderResults(host, { event });
        else if (kind === 'entrants') ttRenderEntrants(host, { event });
        else if (kind === 'teams') ttRenderTeams(host);
        else if (kind === 'committee') ttRenderCommittee(host);
        else if (kind === 'hero') ttRenderHero(scope);
    });
}

/* ---------------- 轮询刷新 ---------------- */

async function ttRefresh() {
    await ttLoadCore({ noStore: true });
    await ttLoadLive();
    const live = TT.state.live;
    const sig = JSON.stringify({
        r: ttResults().length,
        s: ttMatches().map(m => m.status || '').join(''),
        n: (TT.state.news || []).length,
        lv: live ? (live.entries.length + ':' + (live.teams || []).map(t => t.name).join(',')) : ''
    });
    if (TT._lastSignature.core === sig) return;
    const first = TT._lastSignature.core === undefined;
    TT._lastSignature.core = sig;
    if (!first && siteConfig().POLL_NOTICE) ttShowUpdateToast();
    ttApplyCopy();
    ttMountBlocks();
}

function ttShowUpdateToast() {
    let el = document.getElementById('ttUpdateToast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'ttUpdateToast';
        el.className = 'tt-toast';
        el.innerHTML = '<i class="fa-solid fa-rotate"></i><span>有新的赛果更新</span>' +
            '<button type="button" class="tt-toast-btn">刷新</button>';
        document.body.appendChild(el);
        el.querySelector('.tt-toast-btn').addEventListener('click', () => {
            el.remove();
            ttMountBlocks();
        });
    }
    requestAnimationFrame(() => el.classList.add('is-visible'));
    setTimeout(() => { el.classList.remove('is-visible'); }, 8000);
}

async function ttBoot() {
    await ttLoadCore();
    await ttLoadLive();
    ttApplyCopy();
    ttMountBlocks();
    const live = TT.state.live;
    TT._lastSignature.core = JSON.stringify({
        r: ttResults().length,
        s: ttMatches().map(m => m.status || '').join(''),
        n: (TT.state.news || []).length,
        lv: live ? (live.entries.length + ':' + (live.teams || []).map(t => t.name).join(',')) : ''
    });
    ttBindExpand(document);
    if (TT._pollTimer && TT._pollTimer > 0) setInterval(ttRefresh, TT._pollTimer);
}

document.addEventListener('DOMContentLoaded', ttBoot);
