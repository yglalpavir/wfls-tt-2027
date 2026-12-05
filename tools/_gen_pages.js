/* 一次性页面生成器（仅本地使用，未入库）：
   用统一骨架产出 team.html / schedule.html / results.html / entrants.html / rules.html / committee.html
   用法：node tools/_gen_pages.js */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const HEAD = (opts) => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <script>(function(){try{var t=localStorage.getItem("wfls-tt-theme");var d=t==="dark"||(!t&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(d)document.documentElement.classList.add("dark-mode");}catch(e){}})()</script>
    <meta name="description" content="${opts.desc}">
    <meta name="keywords" content="${opts.kw || '武汉外国语学校,乒乓球,校锦标赛,2027'}">
    <meta name="robots" content="${opts.robots || 'index, follow'}">
    <meta property="og:title" content="${opts.title}">
    <meta property="og:description" content="${opts.desc}">
    <meta property="og:type" content="website">
    <meta property="og:url" content="https://yglalpavir.github.io/wfls-tt-2027/${opts.file}">
    <link rel="canonical" href="https://yglalpavir.github.io/wfls-tt-2027/${opts.file}">
    <title>${opts.title} | 武汉外国语学校2027年校乒乓球锦标赛</title>
    <link rel="icon" type="image/svg+xml" href="Assets/files/favicon_4DA3FF.svg">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="preconnect" href="https://cdnjs.cloudflare.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;500;600;700;800&family=Noto+Sans+SC:wght@300;400;500;700;900&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css" integrity="sha384-t1nt8BQoYMLFN5p42tRAtuAAFQaCQODekUVeKKZrEnEyp4H2R0RHFz0KWpmj7i8g" crossorigin="anonymous">
    <link rel="stylesheet" href="style.css">
    <link rel="stylesheet" href="tournament.css">
</head>
<body>
<noscript><div style="padding:10px;text-align:center;background:#b91c1c;color:#fff;font-size:0.9rem;">本站需要启用 JavaScript 才能加载赛程与赛果数据。</div></noscript>

    <script src="js/shared-partials.js" data-partial="nav"></script>

    <div class="search-overlay" id="searchOverlay">
        <div class="search-modal glass-card">
            <div class="search-header">
                <div class="search-input-wrapper">
                    <i class="fa-solid fa-magnifying-glass search-input-icon"></i>
                    <input type="text" class="search-input" placeholder="搜索资讯、选手、队伍、场次…" autocomplete="off">
                    <button class="search-clear" type="button" aria-label="清空"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <button class="search-close-btn" type="button" aria-label="关闭搜索"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <div class="search-results">
                <div class="search-placeholder"><i class="fa-solid fa-magnifying-glass"></i><p>输入关键词开始搜索</p><p class="search-hint">可搜索资讯、选手、队伍、场次</p></div>
            </div>
        </div>
    </div>

    <section class="page-hero"><div class="page-hero-overlay"></div>
        <div class="page-hero-content">
            <span class="section-tag">${opts.tag}</span>
            <h1>${opts.h1}</h1>
            <p>${opts.heroDesc}</p>
        </div>
    </section>
`;

const FOOT = `
    <script src="js/shared-partials.js" data-partial="footer"></script>
    <script src="js/shared-partials.js" data-partial="qr-modal"></script>
    <script src="js/site-config.js"></script>
    <script src="js/common.js"></script>
    <script src="js/draws-core.js"></script>
    <script src="js/draws-viewer.js"></script>
    <script src="js/tournament.js"></script>
</body>
</html>
`;

function block(id, h2, desc, body) {
    return `            <div class="tt-block" id="${id}">
                <div class="tt-block-head">
                    <h2>${h2}</h2>
                    <p>${desc}</p>
                </div>
                <div class="tt-panel glass-card">${body}</div>
            </div>
`;
}

function write(file, html) {
    fs.writeFileSync(path.join(ROOT, file), html, 'utf8');
    console.log('wrote ' + file);
}

// ---------------- team.html ----------------
write('team.html', HEAD({
    file: 'team.html',
    tag: 'Team Event',
    h1: '团体赛',
    heroDesc: '班级代表队单循环 · 每场 3 场单打 + 1 场双打',
    title: '团体赛',
    desc: '2027 年校乒乓球锦标赛团体赛：队伍名单、完整赛程、循环积分、决赛对阵与比赛结果。',
    kw: '武汉外国语学校,乒乓球,团体赛,校锦标赛,2027'
}) + `
    <section class="section">
        <div class="container">
            <nav class="tt-anchor-nav" aria-label="团体赛章节">
                <a href="#enroll-list">报名表</a>
                <a href="#schedule">完整赛程</a>
                <a href="#standings">积分图</a>
                <a href="#bracket">晋级图</a>
                <a href="#results">比赛结果</a>
                <a href="#news">相关资讯</a>
            </nav>

${block('enroll-list', '报名表', '按队伍列出全部参赛成员，每队 3–4 人', '<div data-tt="teams"></div>')}
${block('schedule', '完整赛程', '团体赛全部比赛日、时间与球台', '<div data-tt="schedule" data-event="team"></div>')}
${block('standings', '积分图', '4 队单循环的积分表；前 2 名进决赛，后 2 名打季军赛', '<div data-tt="standings" data-event="team"></div>')}
${block('bracket', '晋级图', '循环赛结束后产生决赛与季军赛对阵', '<div data-tt="draw" data-event="team"></div>')}
${block('results', '比赛结果', '全部已结束的团体赛，含逐局比分', '<div data-tt="results-full" data-event="team"></div>')}
${block('news', '相关资讯', '与团体赛有关的报名、赛制与变更通知', '<div data-expand-scope><div data-tt="news"></div></div>')}
        </div>
    </section>
` + FOOT);

// ---------------- schedule.html ----------------
write('schedule.html', HEAD({
    file: 'schedule.html',
    tag: 'Schedule',
    h1: '完整赛程',
    heroDesc: '5 个比赛日 · 单打与团体赛全部场次',
    title: '完整赛程',
    desc: '2027 年校乒乓球锦标赛完整赛程：全部比赛日、时间、球台与对阵。'
}) + `
    <section class="section">
        <div class="container">
            <div class="tt-note-box" style="margin-bottom:24px;">
                赛程如有调整，会在 <a href="news.html">最新资讯</a> 里单独发布变更通知；本页显示的是最新版本。
            </div>
            <div class="tt-panel glass-card"><div data-tt="schedule"></div></div>
        </div>
    </section>
` + FOOT);

// ---------------- results.html ----------------
write('results.html', HEAD({
    file: 'results.html',
    tag: 'Results',
    h1: '比赛结果',
    heroDesc: '全部已结束的比赛 · 含逐局比分',
    title: '比赛结果',
    desc: '2027 年校乒乓球锦标赛全部比赛结果与逐局比分。'
}) + `
    <section class="section">
        <div class="container">
            <div class="tt-panel glass-card"><div data-tt="results-full"></div></div>
        </div>
    </section>
` + FOOT);

// ---------------- entrants.html ----------------
write('entrants.html', HEAD({
    file: 'entrants.html',
    tag: 'Entries',
    h1: '报名表',
    heroDesc: '单打与团体赛全部报名名单',
    title: '报名表',
    desc: '2027 年校乒乓球锦标赛报名名单：姓名、年级、班级与参赛项目。'
}) + `
    <section class="section">
        <div class="container">
            <div class="tt-block">
                <div class="tt-block-head"><h2>单打</h2><p>按种子排序</p></div>
                <div class="tt-panel glass-card"><div data-tt="entrants" data-event="singles"></div></div>
            </div>
            <div class="tt-block">
                <div class="tt-block-head"><h2>团体</h2><p>按队伍列出全部成员</p></div>
                <div class="tt-panel glass-card"><div data-tt="teams"></div></div>
            </div>
        </div>
    </section>
` + FOOT);

// ---------------- committee.html ----------------
write('committee.html', HEAD({
    file: 'committee.html',
    tag: 'Committee',
    h1: '赛事组委会',
    heroDesc: '负责人 · 竞赛组 · 裁判组',
    title: '赛事组委会',
    desc: '2027 年校乒乓球锦标赛组委会与裁判组名单。'
}) + `
    <section class="section">
        <div class="container">
            <div class="tt-block">
                <div class="tt-block-head">
                    <h2>负责人与工作组</h2>
                    <p>赛程编排、成绩录入、宣传与现场保障分别由对应同学负责</p>
                </div>
                <div class="tt-panel glass-card"><div data-tt="committee"></div></div>
            </div>
        </div>
    </section>
` + FOOT);

// ---------------- rules.html ----------------
write('rules.html', HEAD({
    file: 'rules.html',
    tag: 'Rules',
    h1: '赛制说明',
    heroDesc: '分组办法 · 名次判定 · 比赛办法',
    title: '赛制说明',
    desc: '2027 年校乒乓球锦标赛赛制：分组方式、名次判定规则与比赛办法。'
}) + `
    <section class="section">
        <div class="container">
            <div class="tt-panel glass-card" style="max-width:860px;margin:0 auto;">
                <div class="tt-rules">
                    <h2>单打</h2>
                    <p>参赛选手按社团积分排定种子，蛇形分入 A/B/C/D 四个小组，每组 4 人单循环。每组前 2 名晋级八强，交叉配对：A1–B2、B1–A2、C1–D2、D1–C2。八强、半决赛、决赛在同一张晋级图上推进。</p>

                    <h2>团体赛</h2>
                    <p>以班级代表队为单位，每队 3–4 人。团体赛为 4 队单循环，每场团体赛由 3 场单打 + 1 场双打组成。循环赛前 2 名进入决赛，第 3、4 名进行季军赛。</p>

                    <h2>名次判定</h2>
                    <p>先比胜场，再比净胜局，再比净胜分；三项仍完全相同则以抽签决定名次。</p>

                    <h2>比赛办法</h2>
                    <ul>
                        <li>每场单项比赛五局三胜，每局 11 分，10 平后需净胜 2 分。</li>
                        <li>局间休息 45 秒，每场可叫一次暂停。</li>
                        <li>迟到 5 分钟判该场 0:3 负；无故缺席按弃权处理，弃权场次只记总局分。</li>
                        <li>球拍可自带，需在检录时交裁判检查胶皮；比赛用球由组委会统一提供。</li>
                    </ul>

                    <h2>报名</h2>
                    <p>单打直接报名，填写真名、年级与班级；团体赛由队长建队后把邀请码发给队友，每队 3–4 人。截止后名单锁定，需要补报或更正请通过社团 QQ 群联系组委会。</p>
                </div>
            </div>
        </div>
    </section>
` + FOOT);
