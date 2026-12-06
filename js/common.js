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
   默认展示当前赛季（2027），可通过 ?season=2026 回看往届。 */

const TT_DEFAULT_SEASON = '2027';
const TT_KNOWN_SEASONS = ['2027', '2026'];

function ttCurrentSeason() {
    try {
        const q = new URLSearchParams(window.location.search).get('season');
        if (q && TT_KNOWN_SEASONS.indexOf(q) >= 0) return q;
        const saved = safeStorage.get('wfls-tt-season');
        if (saved && TT_KNOWN_SEASONS.indexOf(saved) >= 0) return saved;
    } catch (e) { /* 忽略 */ }
    return TT_DEFAULT_SEASON;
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
    const close = () => {
        menu.classList.remove('nav-open');
        burger.classList.remove('active');
        backdrop.classList.remove('active');
        burger.setAttribute('aria-expanded', 'false');
        document.body.style.overflow = '';
    };
    const toggle = () => {
        const on = !menu.classList.contains('nav-open');
        menu.classList.toggle('nav-open', on);
        burger.classList.toggle('active', on);
        backdrop.classList.toggle('active', on);
        burger.setAttribute('aria-expanded', on ? 'true' : 'false');
        document.body.style.overflow = on ? 'hidden' : '';
    };
    burger.addEventListener('click', toggle);
    backdrop.addEventListener('click', close);
    menu.querySelectorAll('a').forEach(a => a.addEventListener('click', close));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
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
    const toggle = document.getElementById('searchToggle');
    const overlay = document.getElementById('searchOverlay');
    if (!toggle || !overlay) return;
    const input = overlay.querySelector('.search-input');
    const results = overlay.querySelector('.search-results');
    const closeBtn = overlay.querySelector('.search-close-btn');
    const body = document.body;
    let timer = null;

    const open = () => {
        overlay.classList.add('active');
        body.style.overflow = 'hidden';
        setTimeout(() => input && input.focus(), 120);
    };
    const close = () => {
        overlay.classList.remove('active');
        body.style.overflow = '';
        if (input) input.value = '';
        if (results) results.innerHTML = '<div class="search-placeholder"><i class="fa-solid fa-magnifying-glass"></i><p>输入关键词开始搜索</p><p class="search-hint">可搜索资讯、选手、队伍、场次</p></div>';
    };
    toggle.addEventListener('click', open);
    if (closeBtn) closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

    if (!input || !results) return;
    input.addEventListener('input', () => {
        const q = input.value.trim();
        clearTimeout(timer);
        if (!q) {
            results.innerHTML = '<div class="search-placeholder"><i class="fa-solid fa-magnifying-glass"></i><p>输入关键词开始搜索</p><p class="search-hint">可搜索资讯、选手、队伍、场次</p></div>';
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
    [document.getElementById('navAccount'), document.getElementById('navAccountMobile')].forEach(el => {
        if (!el) return;
        el.textContent = label;
        el.href = href;
        el.classList.toggle('is-signed-in', signed);
        if (signed) el.setAttribute('title', '已登录，点击进入报名');
        else el.removeAttribute('title');
    });
}

/* ---------- 赛季切换 UI ---------- */

function initSeasonBar() {
    const bar = document.getElementById('seasonBar');
    if (!bar) return;
    const cur = ttCurrentSeason();
    bar.querySelectorAll('[data-season]').forEach(btn => {
        const s = btn.getAttribute('data-season');
        btn.classList.toggle('active', s === cur);
        btn.addEventListener('click', () => {
            if (s === cur) return;
            ttSetSeason(s);
        });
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
}

document.addEventListener('DOMContentLoaded', () => {
    if (typeof initPage === 'function') initPage();
    else initCommon();
});
