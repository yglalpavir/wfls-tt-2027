/* ========================================
   news.js - 资讯列表页（标签筛选 + 全部展开）与详情页渲染
   ======================================== */

const TT_NEWS_TAG_LABEL = { notice: '通知', change: '变更', report: '战报', result: '赛果', schedule: '赛程' };

function ttNewsTagName(tag) { return TT_NEWS_TAG_LABEL[tag] || '资讯'; }

function ttRenderNewsList(host, state) {
    const rows = (TT.state.news || []).filter(n => n && n.visible !== false);
    const filtered = state.tag ? rows.filter(n => n.tag === state.tag) : rows;
    if (!filtered.length) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-newspaper"></i><p>还没有资讯。</p></div>';
        return;
    }
    host.innerHTML = '<ul class="tt-news-list">' + filtered.map(n =>
        '<li class="tt-news-row">' +
        '<a class="tt-news-link" href="news-detail.html?id=' + encodeURIComponent(n.id) + '">' +
        '<span class="tt-news-date">' + escapeHtml(formatDate(n.date)) + '</span>' +
        '<span class="tt-type-pill">' + escapeHtml(ttNewsTagName(n.tag)) + '</span>' +
        '<span class="tt-news-title">' + escapeHtml(n.title || '') + '</span>' +
        (n.excerpt ? '<span class="tt-news-excerpt">' + escapeHtml(n.excerpt) + '</span>' : '') +
        '</a></li>').join('') + '</ul>';
}

function ttRenderTagFilter(host, state, onChange) {
    const rows = (TT.state.news || []).filter(n => n && n.visible !== false);
    const counts = {};
    rows.forEach(n => { counts[n.tag] = (counts[n.tag] || 0) + 1; });
    const tags = Object.keys(TT_NEWS_TAG_LABEL).filter(t => counts[t]);
    host.innerHTML = '<button type="button" class="tag-filter-btn' + (!state.tag ? ' active' : '') + '" data-tag="">全部<span class="count">' + rows.length + '</span></button>' +
        tags.map(t => '<button type="button" class="tag-filter-btn' + (state.tag === t ? ' active' : '') + '" data-tag="' + t + '">' +
            escapeHtml(ttNewsTagName(t)) + '<span class="count">' + counts[t] + '</span></button>').join('');
    host.querySelectorAll('[data-tag]').forEach(btn => {
        btn.addEventListener('click', () => {
            state.tag = btn.getAttribute('data-tag');
            host.querySelectorAll('[data-tag]').forEach(b => b.classList.toggle('active', b === btn));
            onChange();
        });
    });
}

/* ---------------- 详情页 ---------------- */

function ttNewsBodyHtml(item) {
    const raw = item.content || '';
    if (typeof marked !== 'undefined' && marked.parse) {
        try { return marked.parse(raw); } catch (e) { /* 退回纯文本 */ }
    }
    return '<p>' + escapeHtml(raw).replace(/\n/g, '<br>') + '</p>';
}

async function ttBootNewsDetail() {
    const host = document.getElementById('newsDetailBody');
    if (!host) return;
    const params = new URLSearchParams(location.search);
    const id = params.get('id');
    await ttLoadCore();
    const rows = TT.state.news || [];
    const item = rows.find(n => String(n.id) === String(id));
    if (!item) {
        host.innerHTML = '<div class="tt-empty"><i class="fa-regular fa-newspaper"></i>' +
            '<p>没有找到这条资讯。</p><p><a href="news.html">返回资讯列表</a></p></div>';
        return;
    }
    const detail = await loadDataFile('news/' + item.id + '/' + item.id + '.json');
    const content = (detail && detail.content) || item.excerpt || '';
    document.title = item.title + ' | 武汉外国语学校2027年校乒乓球锦标赛';
    const titleEl = document.getElementById('newsDetailTitle');
    const metaEl = document.getElementById('newsDetailMeta');
    if (titleEl) titleEl.textContent = item.title || '';
    if (metaEl) {
        metaEl.innerHTML = '<span class="tt-type-pill">' + escapeHtml(ttNewsTagName(item.tag)) + '</span>' +
            '<span class="tt-news-date">' + escapeHtml(formatDateWithWeek(item.date)) + '</span>';
    }
    host.innerHTML = ttNewsBodyHtml(Object.assign({}, item, { content }));
    if (typeof renderLatexInString === 'function') { /* 保留扩展位，不强制依赖 */ }
}

document.addEventListener('DOMContentLoaded', async () => {
    const listHost = document.querySelector('[data-tt="news-full"]');
    const detailHost = document.getElementById('newsDetailBody');
    if (detailHost) { ttBootNewsDetail(); return; }
    if (!listHost) return;
    const filterHost = document.getElementById('newsTagFilter');
    await ttLoadCore();
    const state = { tag: '' };
    const rerender = () => ttRenderNewsList(listHost, state);
    if (filterHost) ttRenderTagFilter(filterHost, state, rerender);
    rerender();
});
