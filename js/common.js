/* ========================================
   common.js - 站点基础层
   职责：安全存储 · 主题/导航/搜索/二维码等全局 UI · 数据加载 · 日期与文案格式化
   无构建、无 ES module：所有函数挂在全局作用域，页面脚本按需调用。
   依赖：js/site-config.js（可选，缺失时用默认配置）
   ======================================== */

/* ---------- 运行配置 ---------- */

const DEFAULT_CONFIG = {
    SUPABASE_URL: '',
    SUPABASE_ANON_KEY: '',
    CLUB_SITE: 'https://yglalpavir.github.io/wfls-tt-club',
    ADMIN_PATH: 'admin.html',
    QQ_GROUP: '760 667 083',
    POLL_MS: 60000,
    POLL_NOTICE: true
};

function siteConfig() {
    return Object.assign({}, DEFAULT_CONFIG, window.SITE_CONFIG || {});
}

function supabaseReady() {
    const c = siteConfig();
    return !!(c.SUPABASE_URL && c.SUPABASE_ANON_KEY);
}

/* ---------- 安全存储 ---------- */

const safeStorage = {
    get(key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } },
    set(key, val) { try { window.localStorage.setItem(key, val); } catch (e) { /* 存储不可用时静默 */ } },
    remove(key) { try { window.localStorage.removeItem(key); } catch (e) { /* 忽略 */ } },
    getJSON(key) {
        try { return JSON.parse(window.localStorage.getItem(key)); } catch (e) { return null; }
    },
    setJSON(key, val) {
        try { window.localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* 忽略 */ }
    }
};

/* ---------- 字符串与转义 ---------- */

function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 仅允许站内相对地址（防止数据文件里出现 javascript: 之类） */
function safeUrl(url) {
    const u = String(url == null ? '' : url).trim();
    if (!u) return '';
    if (/^(https?:)?\/\//i.test(u)) return escapeHtml(u);
    if (/^[a-z0-9._~\-/%#?=&]+$/i.test(u)) return escapeHtml(u);
    return '';
}

/* ---------- 与主站 wfls-tt-club 的联动 ---------- */

/** 主站球员个人主页：只有在本站数据里带了 clubUid 才给链接 */
function clubPlayerUrl(uid) {
    if (uid == null || uid === '') return '';
    const base = siteConfig().CLUB_SITE;
    return base + '/player.html?uid=' + encodeURIComponent(String(uid));
}

/** 主站积分榜 */
function clubRankingUrl() {
    return siteConfig().CLUB_SITE + '/ranking.html';
}

/**
 * 把球员名渲染成「有主站档案就带链接，没有就纯文本」。
 * 数据里没有 clubUid 的（例如只在淘汰赛出现的替补）不制造假链接。
 */
function playerNameHtml(name, uid, cls) {
    const safe = escapeHtml(name == null ? '' : name);
    const url = clubPlayerUrl(uid);
    const klass = cls ? ' class="' + escapeHtml(cls) + '"' : '';
    if (!url) return '<span' + klass + '>' + safe + '</span>';
    return '<a' + klass + ' href="' + url + '" target="_blank" rel="noopener" ' +
        'title="在社团官网查看 TA 的积分与战绩">' + safe + '</a>';
}

/* ---------- 日期与时间 ---------- */

const CN_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 'YYYY-MM-DD' → Date（按本地时区中午 12 点，避免时区把日期挪一天） */
function parseDate(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || '').trim());
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0);
    return isNaN(d.getTime()) ? null : d;
}

function formatDate(str) {
    const d = parseDate(str);
    if (!d) return String(str || '');
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

function formatWeekday(str) {
    const d = parseDate(str);
    return d ? CN_WEEKDAYS[d.getDay()] : '';
}

/** '2027-03-08' + '16:30' → '3月8日（周一）16:30' */
function formatDateWithWeek(str, time) {
    const d = parseDate(str);
    if (!d) return String(str || '');
    const base = (d.getMonth() + 1) + '月' + d.getDate() + '日（' + CN_WEEKDAYS[d.getDay()] + '）';
    return time ? base + ' ' + time : base;
}

function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function addDaysStr(str, days) {
    const d = parseDate(str);
    if (!d) return str;
    d.setDate(d.getDate() + days);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/** 日期差（b - a，单位天） */
function dayDiff(a, b) {
    const da = parseDate(a), db = parseDate(b);
    if (!da || !db) return NaN;
    return Math.round((db - da) / 86400000);
}

/* ---------- 赛季（届次） ----------
   每个赛季的数据在 data/<season>/ 下，结构与之前一致。
   默认展示当前赛季（2027），可通过 ?season=2026 回看往届，?season=test 进测试赛季。

   赛季清单在 data/seasons.json 里（全站共用，不按赛季切分）；清单取不到时退回
   内置的两个正式赛季，页面照常可用。 */

const TT_DEFAULT_SEASON = '2027';
/* 赛季 id 会拼进 URL 与数据库查询，必须白名单化：字母数字与连字符/下划线 */
const TT_SEASON_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,15}$/;
const TT_FALLBACK_SEASONS = [
    { id: '2027', label: '2027 届', badge: '进行中', state: 'active' },
    { id: '2026', label: '2026 届', badge: '归档', state: 'archive' }
];
let _seasonList = null;

function ttIsSeasonId(id) {
    return TT_SEASON_RE.test(String(id == null ? '' : id).trim());
}

function ttCurrentSeason() {
    try {
        const q = new URLSearchParams(window.location.search).get('season');
        if (q && ttIsSeasonId(q)) return q;
        const saved = safeStorage.get('wfls-tt-season');
        if (saved && ttIsSeasonId(saved)) return saved;
    } catch (e) { /* 忽略 */ }
    return TT_DEFAULT_SEASON;
}

/** 赛季清单：优先读 data/seasons.json，失败时用内置的正式赛季 */
async function ttSeasons() {
    if (_seasonList) return _seasonList;
    let rows = null;
    try {
        const res = await fetch('data/seasons.json', { cache: 'no-cache' });
        if (res.ok) {
            const json = await res.json();
            const list = Array.isArray(json) ? json : (json && json.seasons);
            if (Array.isArray(list)) {
                rows = list
                    .filter(s => s && ttIsSeasonId(s.id))
                    .map(s => ({
                        id: String(s.id),
                        label: s.label || (s.id + ' 届'),
                        badge: s.badge || '',
                        state: s.state || 'active'
                    }));
            }
        }
    } catch (e) { /* 取不到就用兜底 */ }
    _seasonList = (rows && rows.length) ? rows : TT_FALLBACK_SEASONS.slice();
    return _seasonList;
}

/** 赛季短名：清单里有就用清单的 label，否则按 id 生成（2027 → 「2027 届」） */
function ttSeasonLabel(season) {
    const id = season || ttCurrentSeason();
    const meta = _seasonList ? _seasonList.find(s => s.id === id) : null;
    if (meta && meta.label) return meta.label;
    return /^[0-9]{4,8}$/.test(id) ? (id + ' 届') : id;
}

/** 当前赛季的数据（清单里的 label / badge / state），取不到时给个兜底对象 */
function ttSeasonMeta(season) {
    const id = season || ttCurrentSeason();
    const list = _seasonList || TT_FALLBACK_SEASONS;
    return list.find(s => s.id === id) ||
        TT_FALLBACK_SEASONS.find(s => s.id === id) ||
        { id, label: ttSeasonLabel(id), badge: '', state: /^[0-9]+$/.test(id) ? 'active' : 'test' };
}

/** 当前赛季在清单里的条目（取不到时返回按 id 生成的默认项） */
function ttSeasonMeta(season) {
    const id = season || ttCurrentSeason();
    const list = _seasonList || TT_FALLBACK_SEASONS;
    const hit = list.find(s => s.id === id);
    if (hit) return hit;
    if (TT_FALLBACK_SEASONS.some(s => s.id === id)) return TT_FALLBACK_SEASONS.find(s => s.id === id);
    return { id, label: id === 'test' ? '测试赛季' : (id + ' 届'), badge: '', state: 'active' };
}

function ttSetSeason(season, reload) {
    safeStorage.set('wfls-tt-season', season);
    if (reload === false) return;
    const url = new URL(window.location.href);
    url.searchParams.set('season', season);
    window.location.href = url.toString();
}

/* ---------- 数据加载 ---------- */

/**
 * 读取 data/ 下的 JSON。
 * @param {string} name 文件名（不含 data/ 前缀），如 'schedule.json'
 * @returns {Promise<any|null>} 失败返回 null（调用方按「整块隐藏」处理，不向访客报技术错误）
 */
const _dataCache = {};
/** data/ 下的赛季化路径：赛事数据放进赛季目录，资讯仍为全站共用。 */
function ttSeasonDataPath(name) {
    // news/* 与全站共用，不按赛季切分
    if (name.indexOf('news/') === 0) return 'data/' + name;
    return 'data/' + ttCurrentSeason() + '/' + name;
}

async function loadDataFile(name, opts) {
    const url = ttSeasonDataPath(name);
    const noStore = !!(opts && opts.noStore);
    if (!noStore && Object.prototype.hasOwnProperty.call(_dataCache, url)) return _dataCache[url];
    try {
        const res = await fetch(url, { cache: noStore ? 'no-store' : 'default' });
        if (!res.ok) return null;
        const json = await res.json();
        if (!noStore) _dataCache[url] = json;
        return json;
    } catch (e) {
        return null;
    }
}

/** 并行加载一组数据文件，返回同名对象，缺失的键为 null */
async function loadDataBundle(names) {
    const list = await Promise.all(names.map(n => loadDataFile(n)));
    const out = {};
    names.forEach((n, i) => { out[n.replace(/\.json$/, '')] = list[i]; });
    return out;
}

/* ---------- 主题 ---------- */

function applyTheme(dark) {
    document.documentElement.classList.toggle('dark-mode', !!dark);
    try { window.localStorage.setItem('wfls-tt-theme', dark ? 'dark' : 'light'); } catch (e) { /* 忽略 */ }
}

function initTheme() {
    const btn = document.getElementById('themeToggle');
    if (!btn) return;
    btn.addEventListener('click', () => {
        applyTheme(!document.documentElement.classList.contains('dark-mode'));
    });
}

/* ---------- 移动端导航 ---------- */

function initNav() {
    const burger = document.getElementById('hamburger');
    const menu = document.getElementById('navMenu');
    if (!burger || !menu) return;
    let backdrop = document.querySelector('.nav-backdrop');
    if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.className = 'nav-backdrop';
        document.body.appendChild(backdrop);
    }
    /* iOS Safari 不认 body{overflow:hidden}（橡皮筋滚动照旧），
       抽屉打开时给 body 加锁位类，由 CSS 用 position:fixed 兜住；
       关闭时把滚动位置还原，避免页面跳回顶部。 */
    let lockedY = 0;

    function lockScroll(on) {
        const cls = 'nav-locked';
        if (on) {
            lockedY = window.scrollY || window.pageYOffset || 0;
            document.body.style.top = '-' + lockedY + 'px';
            document.body.classList.add(cls);
        } else {
            document.body.classList.remove(cls);
            document.body.style.top = '';
            if (lockedY) window.scrollTo(0, lockedY);
            lockedY = 0;
        }
    }

    const close = () => {
        const wasOpen = menu.classList.contains('nav-open');
        menu.classList.remove('nav-open');
        burger.classList.remove('active');
        backdrop.classList.remove('active');
        burger.setAttribute('aria-expanded', 'false');
        burger.setAttribute('aria-label', '菜单');
        if (wasOpen) lockScroll(false);
    };
    const toggle = () => {
        const on = !menu.classList.contains('nav-open');
        menu.classList.toggle('nav-open', on);
        burger.classList.toggle('active', on);
        backdrop.classList.toggle('active', on);
        burger.setAttribute('aria-expanded', on ? 'true' : 'false');
        burger.setAttribute('aria-label', on ? '关闭菜单' : '菜单');
        lockScroll(on);
        if (on) {
            const first = menu.querySelector('a');
            if (first) setTimeout(() => first.focus({ preventScroll: true }), 120);
        }
    };
    burger.addEventListener('click', toggle);
    backdrop.addEventListener('click', close);
    menu.querySelectorAll('a').forEach(a => a.addEventListener('click', close));
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        if (menu.classList.contains('nav-open')) { close(); burger.focus(); }
    });
    // 旋屏 / 拉宽到桌面端时把抽屉状态清掉，否则会残留滚动锁
    window.addEventListener('resize', () => {
        if (window.innerWidth > 768 && menu.classList.contains('nav-open')) close();
    }, { passive: true });
    window.addEventListener('scroll', () => {
        const nav = document.getElementById('navbar');
        if (nav) nav.classList.toggle('scrolled', window.scrollY > 10);
    }, { passive: true });
}

/* ---------- 滚动进入动效 ---------- */

let _revealObserver = null;
let _revealTimer = null;

function revealTargets(root) {
    if (!_revealObserver) return;
    const scope = root && root.querySelectorAll ? root : document;
    const selector = [
        '.section-header',
        '.home-hl-item',
        '.news-card',
        '.competitions-card',
        '.tt-team-card',
        '.tt-committee-card',
        '.tt-standings-card'
    ].join(',');
    scope.querySelectorAll(selector).forEach((el, i) => {
        if (el.dataset.reveal === '1') return;
        el.dataset.reveal = '1';
        el.style.setProperty('--reveal-delay', Math.min(i * 35, 140) + 'ms');
        el.classList.add('reveal');
        _revealObserver.observe(el);
    });
}

function initReveal() {
    if (_revealObserver || !('IntersectionObserver' in window)) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    _revealObserver = new IntersectionObserver(entries => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            entry.target.classList.add('is-visible');
            _revealObserver.unobserve(entry.target);
        });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.06 });
    revealTargets(document);
    const mo = new MutationObserver(() => {
        clearTimeout(_revealTimer);
        _revealTimer = setTimeout(() => revealTargets(document), 90);
    });
    mo.observe(document.body, { childList: true, subtree: true });
}

/* ---------- 导航高亮 ---------- */

const NAV_ALIAS = {
    'schedule.html': 'index.html',
    'results.html': 'team.html',
    'entrants.html': 'enroll.html',
    'register.html': 'enroll.html',
    'news-detail.html': 'news.html',
    'rules.html': 'index.html',
    'committee.html': 'committee.html'
};

function highlightNavByPath() {
    const raw = (window.location.pathname.split('/').pop() || 'index.html');
    const cp = NAV_ALIAS[raw] || raw;
    document.querySelectorAll('.nav-link').forEach(link => {
        const href = link.getAttribute('href');
        link.classList.toggle('active', !!href && href === cp);
    });
    // 手机端底部标签栏
    document.querySelectorAll('.mtab-item').forEach(item => {
        const match = (item.getAttribute('data-match') || '').split(',');
        item.classList.toggle('active', match.indexOf(cp) >= 0);
    });
}

/* ---------- 搜索 ---------- */

async function initSearch() {
    const overlay = document.getElementById('searchOverlay');
    if (!overlay) return;
    // 桌面端是顶栏按钮，手机端是底部标签栏里的一项：两个入口都绑上
    const triggers = Array.prototype.slice.call(document.querySelectorAll('[data-search-open], #searchToggle'));
    if (!triggers.length) return;
    const input = overlay.querySelector('.search-input');
    const results = overlay.querySelector('.search-results');
    const closeBtn = overlay.querySelector('.search-close-btn');
    const clearBtn = overlay.querySelector('.search-clear');
    const body = document.body;
    let timer = null;

    const placeholder = '<div class="search-placeholder"><i class="fa-solid fa-magnifying-glass"></i>' +
        '<p>输入关键词开始搜索</p><p class="search-hint">可搜索资讯、选手、队伍、场次</p></div>';

    const open = () => {
        overlay.classList.add('active');
        body.style.overflow = 'hidden';
        setTimeout(() => input && input.focus(), 120);
    };
    const close = () => {
        overlay.classList.remove('active');
        body.style.overflow = '';
        if (input) input.value = '';
        if (results) results.innerHTML = placeholder;
    };
    triggers.forEach(t => t.addEventListener('click', open));
    if (closeBtn) closeBtn.addEventListener('click', close);
    if (clearBtn) clearBtn.addEventListener('click', () => {
        if (input) input.value = '';
        if (results) results.innerHTML = placeholder;
        if (input) input.focus();
    });
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && overlay.classList.contains('active')) close(); });

    if (!input || !results) return;
    input.addEventListener('input', () => {
        const q = input.value.trim();
        clearTimeout(timer);
        if (!q) {
            results.innerHTML = placeholder;
            return;
        }
        timer = setTimeout(() => performSearch(q, results), 180);
    });
}

let _searchIndex = null;

async function buildSearchIndex() {
    if (_searchIndex) return _searchIndex;
    const [news, entrants, schedule] = await Promise.all([
        loadDataFile('news/index.json'),
        loadDataFile('entrants.json'),
        loadDataFile('schedule.json')
    ]);
    const items = [];
    (news || []).forEach(n => {
        if (n && n.visible === false) return;
        items.push({
            type: '资讯', title: n.title || '', excerpt: n.excerpt || '',
            href: 'news-detail.html?id=' + encodeURIComponent(n.id || '')
        });
    });
    ((entrants && entrants.entries) || []).forEach(e => {
        if (!e || e.visible === false) return;
        items.push({
            type: '选手', title: e.realName || '',
            excerpt: [e.grade, e.className, e.teamName].filter(Boolean).join(' · '),
            href: 'entrants.html?q=' + encodeURIComponent(e.realName || '')
        });
    });
    (Array.isArray(schedule) ? schedule : (schedule && schedule.matches) || []).forEach(m => {
        if (!m) return;
        const names = (m.competitors || []).join(' vs ');
        items.push({
            type: '场次', title: names || m.roundLabel || '',
            excerpt: [m.date, m.startTime, m.table, m.roundLabel].filter(Boolean).join(' · '),
            href: 'schedule.html#' + encodeURIComponent(m.id || '')
        });
    });
    _searchIndex = items;
    return items;
}

async function performSearch(query, container) {
    const q = String(query || '').toLowerCase();
    const items = await buildSearchIndex();
    const hits = items.filter(it =>
        (it.title && it.title.toLowerCase().includes(q)) ||
        (it.excerpt && it.excerpt.toLowerCase().includes(q)) ||
        (it.type && it.type.toLowerCase().includes(q))
    ).slice(0, 30);

    if (!container) return;
    if (!hits.length) {
        container.innerHTML = '<div class="search-placeholder"><i class="fa-solid fa-circle-info"></i><p>没有找到相关内容</p><p class="search-hint">换个关键词试试，比如选手姓名或班级</p></div>';
        return;
    }
    container.innerHTML = '<div class="search-result-list">' + hits.map(it =>
        '<a class="search-result-item" href="' + safeUrl(it.href) + '">' +
        '<span class="search-result-type">' + escapeHtml(it.type) + '</span>' +
        '<span class="search-result-title">' + escapeHtml(it.title) + '</span>' +
        (it.excerpt ? '<span class="search-result-excerpt">' + escapeHtml(it.excerpt) + '</span>' : '') +
        '</a>'
    ).join('') + '</div>';
}

/* ---------- 二维码模态 ---------- */

function initQrModal() {
    const overlay = document.getElementById('modalOverlay');
    if (!overlay) return;
    const closeBtn = document.getElementById('modalClose');
    let lastFocus = null;
    const setOpen = (on) => {
        overlay.classList.toggle('active', on);
        overlay.setAttribute('aria-hidden', on ? 'false' : 'true');
        document.body.style.overflow = on ? 'hidden' : '';
        if (on) {
            lastFocus = document.activeElement;
            setTimeout(() => { if (closeBtn) closeBtn.focus(); }, 80);
        } else if (lastFocus && typeof lastFocus.focus === 'function') {
            lastFocus.focus();
            lastFocus = null;
        }
    };
    document.querySelectorAll('[data-qr-open]').forEach(btn => {
        btn.addEventListener('click', () => setOpen(true));
    });
    if (closeBtn) closeBtn.addEventListener('click', () => setOpen(false));
    overlay.addEventListener('click', e => { if (e.target === overlay) setOpen(false); });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && overlay.classList.contains('active')) setOpen(false);
    });
}

/* ---------- 账号状态（导航右侧）---------- */

function setNavAccount(session) {
    const signed = !!(session && (session.name || session.username));
    const label = signed ? (session.name || session.username) : '登录 / 注册';
    const href = signed ? 'enroll.html' : 'register.html';
    // 已登录时补一个图标，手机上「登录 / 注册」与「我的报名」一眼能分清
    const html = signed
        ? '<i class="fa-solid fa-circle-user" aria-hidden="true"></i><span class="nav-account-text">' + escapeHtml(label) + '</span>'
        : '<i class="fa-regular fa-user" aria-hidden="true"></i><span class="nav-account-text">' + escapeHtml(label) + '</span>';
    [document.getElementById('navAccount'), document.getElementById('navAccountMobile')].forEach(el => {
        if (!el) return;
        el.innerHTML = html;
        el.href = href;
        el.classList.toggle('is-signed-in', signed);
        if (signed) el.setAttribute('title', '已登录，点击进入报名');
        else el.removeAttribute('title');
    });

    /* 管理台入口：只有管理员看得到。菜单项默认 hidden，判定为管理员才放出来。
       普通访客连这个链接都不会出现（页面本身也仍然要过服务端权限校验）。 */
    const adminHref = ttAdminUrl();
    document.querySelectorAll('[data-admin-only]').forEach(el => {
        if (!signed || session.isAdmin !== true) { el.hidden = true; return; }
        el.hidden = false;
        if (el.tagName === 'A' && adminHref) el.href = adminHref;
    });
}

/** 管理台地址：与 site-config 的 ADMIN_PATH 对齐，未配置时用 admin.html */
function ttAdminUrl() {
    const p = siteConfig().ADMIN_PATH;
    return (typeof p === 'string' && /^[a-z0-9_-]+\.html$/i.test(p)) ? p : 'admin.html';
}

/**
 * 导航登录态：先用本地缓存的档案把界面点亮（不闪烁），
 * 再向 Supabase 核对一次。任何页面都会调用，避免「在报名页登录过、
 * 回首页又显示未登录」这种前后不一致。
 *
 * 管理员入口也在这里放出来：profiles.is_admin 只在数据库里，auth 的 metadata 不带它，
 * 所以必须做一次 am_i_admin 探测（只读，失败就当作不是管理员，入口保持隐藏）。
 */
async function initAccountNav() {
    const hasAuth = window.TT_AUTH && typeof TT_AUTH.restore === 'function';
    setNavAccount(hasAuth ? TT_AUTH.getSession() : null);
    if (!hasAuth || !TT_AUTH.ready()) return;
    try {
        await TT_AUTH.restore();
    } catch (e) { /* 网络不通时保留缓存状态 */ }
    if (!TT_AUTH.getSession()) { setNavAccount(null); return; }
    try {
        await TT_AUTH.amIAdmin();
    } catch (e) { /* 探测失败就保持隐藏 */ }
}

/* ---------- 赛季切换 UI ---------- */

async function initSeasonBar() {
    const bar = document.getElementById('seasonBar');
    if (!bar) return;
    const tabs = bar.querySelector('.season-bar-tabs') || bar;
    const list = await ttSeasons();

    function paint() {
        const cur = ttCurrentSeason();
        tabs.innerHTML = list.map(s =>
            '<button type="button" class="season-tab' + (s.id === cur ? ' active' : '') +
            '" data-season="' + escapeHtml(s.id) + '" role="tab"' +
            ' aria-selected="' + (s.id === cur ? 'true' : 'false') + '">' +
            escapeHtml(s.label) +
            (s.badge ? '<em>' + escapeHtml(s.badge) + '</em>' : '') +
            '</button>').join('');
        tabs.querySelectorAll('[data-season]').forEach(btn => {
            btn.addEventListener('click', () => {
                const s = btn.getAttribute('data-season');
                if (s === ttCurrentSeason()) return;
                // 切届要整页重取数据：先给个「正在切换」的状态，避免点了没反应
                btn.classList.add('is-switching');
                btn.setAttribute('aria-busy', 'true');
                ttSetSeason(s);
            });
        });
    }

    // 先用清单（ttSeasons 已经等过了）画一次；如果是一次网络失败退回了内置清单，
    // 之后再补一次真实清单，免得测试赛季那一项一直不出现
    paint();
    if (_seasonList.length <= TT_FALLBACK_SEASONS.length) {
        ttSeasons().then(real => {
            if (real.length > list.length) {
                list.length = 0;
                real.forEach(s => list.push(s));
                paint();
            }
        }).catch(() => { /* 忽略 */ });
    }

    /* 让 <select> 与胶囊按钮两种形态都能用（页脚上方用胶囊，管理台用 select） */
    document.querySelectorAll('[data-season-select]').forEach(sel => {
        sel.innerHTML = list.map(s =>
            '<option value="' + escapeHtml(s.id) + '">' + escapeHtml(s.label) +
            (s.badge ? '（' + escapeHtml(s.badge) + '）' : '') + '</option>').join('');
        sel.value = ttCurrentSeason();
        sel.addEventListener('change', () => ttSetSeason(sel.value));
    });
}

/* ---------- 统一启动 ---------- */

function initCommon() {
    initTheme();
    initNav();
    initSearch();
    initQrModal();
    initReveal();
    initSeasonBar();
    highlightNavByPath();
    setNavAccount(window.TT_AUTH && window.TT_AUTH.getSession ? window.TT_AUTH.getSession() : null);
    ttBindManual();
}

/**
 * 没装 JS 版本的「内联脚本」不该出现在 DOMContentLoaded 之后：
 * 例如 <button data-qr-open> 已经由 initQrModal 接管。
 * 这里只做一次「自动挂载」标记，供样式区分「已接管 / 未接管」。
 */
function ttBindManual() {
    document.documentElement.classList.add('tt-ready');
}

/**
 * 页面启动时统一做的事：把账号脚本补上再点亮导航。
 * auth.js 只在报名页 / 账号页手写引入，其它页靠这里动态加载，
 * 这样「已登录」状态全站一致，也省掉 12 个页面各改一遍 <script>。
 */
function ttBootShell() {
    if (typeof initPage === 'function') { initPage(); initSeasonBar(); return; }
    initCommon();
    const needAuth = !(window.TT_AUTH && window.TT_AUTH.restore);
    if (needAuth) {
        const s = document.createElement('script');
        s.src = 'js/auth.js';
        s.async = false;
        s.onload = () => { if (typeof initAccountNav === 'function') initAccountNav(); };
        document.head.appendChild(s);
    } else if (typeof initAccountNav === 'function') {
        initAccountNav();
    }
}

document.addEventListener('DOMContentLoaded', ttBootShell);
