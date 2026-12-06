/* ========================================
   shared-partials.js - 全站共享导航 / 页脚 / 二维码模态
   用法（页面内原地放置，脚本同步执行注入）：
     <script src="js/shared-partials.js" data-partial="nav"></script>
     <script src="js/shared-partials.js" data-partial="footer"></script>
     <script src="js/shared-partials.js" data-partial="qr-modal"></script>
   当前导航高亮由 js/common.js 的 highlightNavByPath() 在运行期处理，模板不写死 active。
   ======================================== */
(function () {
    var NAV_HTML = [
        '<nav class="navbar" id="navbar">',
        '    <div class="nav-container">',
        '        <a href="index.html" class="nav-logo">',
        '            <span class="logo-icon"><i class="fa-solid fa-table-tennis-paddle-ball"></i></span>',
        '            <span class="logo-text">WFLS TT <span data-brand-year>2027</span></span>',
        '        </a>',
        '        <ul class="nav-menu" id="navMenu">',
        '            <li class="nav-item"><a href="index.html" class="nav-link">首页</a></li>',
        '            <li class="nav-item"><a href="team.html" class="nav-link">团体赛</a></li>',
        '            <li class="nav-item"><a href="singles.html" class="nav-link">个人赛</a></li>',
        '            <li class="nav-item"><a href="committee.html" class="nav-link">赛事组委会</a></li>',
        '            <li class="nav-item"><a href="news.html" class="nav-link">资讯</a></li>',
        '            <li class="nav-item"><a href="enroll.html" class="nav-link">报名</a></li>',
        '            <li class="nav-item nav-item-admin" data-admin-only hidden><a href="admin.html" class="nav-link nav-link-admin"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i>组委会控制台</a></li>',
        '            <li class="nav-item nav-item-season"><div class="nav-season-drawer" id="navSeasonDrawer"></div></li>',
        '            <li class="nav-item nav-item-mobile-account"><a href="register.html" class="nav-link" id="navAccountMobile">登录 / 注册</a></li>',
        '        </ul>',
        '        <div class="nav-actions">',
        '            <div class="nav-season" id="navSeason" hidden></div>',
        '            <button class="search-toggle" id="searchToggle" data-search-open type="button" aria-label="搜索">',
        '                <i class="fa-solid fa-magnifying-glass"></i>',
        '            </button>',
        '            <button class="theme-toggle" id="themeToggle" type="button" aria-label="切换主题">',
        '                <span class="theme-ico-stack" aria-hidden="true">',
        '                    <span class="theme-ico theme-ico-moon"><i class="fa-solid fa-moon"></i></span>',
        '                    <span class="theme-ico theme-ico-sun"><i class="fa-solid fa-sun"></i></span>',
        '                </span>',
        '            </button>',
        '            <a class="nav-account" id="navAccount" href="register.html">登录 / 注册</a>',
        '        </div>',
        '        <button class="hamburger" id="hamburger" type="button" aria-label="菜单" aria-expanded="false" aria-controls="navMenu">',
        '            <span class="bar"></span>',
        '            <span class="bar"></span>',
        '            <span class="bar"></span>',
        '        </button>',
        '    </div>',
        '</nav>'
    ].join('\n');

    var FOOTER_HTML = [
        '<footer class="footer">',
        '    <div class="container">',
        '        <div class="footer-main">',
        '            <div class="footer-brand">',
        '                <a href="index.html" class="footer-brand-lockup">',
        '                    <span class="footer-brand-name">WFLS Table Tennis Championship <span data-brand-year>2027</span></span>',
        '                </a>',
        '                <p class="footer-brand-line"><span>武汉外国语学校</span> · <span>湖北省武汉市</span></p>',
        '                <p class="footer-brand-motto">挥拍逐梦，旋转青春</p>',
        '            </div>',
        '            <nav class="footer-col">',
        '                <h3>赛事</h3>',
        '                <ul class="footer-col-list">',
        '                    <li><a href="index.html">首页</a></li>',
        '                    <li><a href="schedule.html">赛程</a></li>',
        '                    <li><a href="team.html">团体赛</a></li>',
        '                    <li><a href="singles.html">个人赛</a></li>',
        '                    <li><a href="results.html">比赛结果</a></li>',
        '                </ul>',
        '            </nav>',
        '            <nav class="footer-col">',
        '                <h3>参与</h3>',
        '                <ul class="footer-col-list">',
        '                    <li><a href="enroll.html">报名入口</a></li>',
        '                    <li><a href="register.html">登录 / 注册</a></li>',
        '                    <li><a href="entrants.html">报名表</a></li>',
        '                    <li><a href="committee.html">赛事组委会</a></li>',
        '                </ul>',
        '            </nav>',
        '            <nav class="footer-col">',
        '                <h3>信息</h3>',
        '                <ul class="footer-col-list">',
        '                    <li><a href="news.html">最新资讯</a></li>',
        '                    <li><a href="rules.html">赛制说明</a></li>',
        '                    <li><a href="https://yglalpavir.github.io/wfls-tt-club/" target="_blank" rel="noopener">社团官网</a></li>',
        '                    <li><a href="https://yglalpavir.github.io/wfls-tt-club/ranking.html" target="_blank" rel="noopener">社团积分排名</a></li>',
        '                </ul>',
        '            </nav>',
        '        </div>',
        '        <div class="footer-bottom">',
        '            <div class="footer-follow">',
        '                <span class="footer-follow-label">关注我们</span>',
        '                <div class="footer-social">',
        '                    <button type="button" class="footer-social-btn" data-qr-open aria-label="社团 QQ 群二维码">',
        '                        <i class="fa-solid fa-qrcode"></i>',
        '                    </button>',
        '                    <a href="https://github.com/yglalpavir" target="_blank" rel="noopener" class="footer-social-btn" aria-label="GitHub">',
        '                        <i class="fa-brands fa-github"></i>',
        '                    </a>',
        '                </div>',
        '            </div>',
        '            <div class="footer-legal">',
        '                <a href="rules.html">赛制说明</a>',
        '                <a href="committee.html">组委会</a>',
        '                <a href="admin.html" data-admin-only hidden>组委会控制台</a>',
        '            </div>',
        '            <p class="footer-copy">&copy;<span data-brand-year>2027</span> WFLS Table Tennis Club. All rights reserved</p>',
        '        </div>',
        '    </div>',
        '</footer>'
    ].join('\n');

    var QR_MODAL_HTML = [
        '<div class="modal-overlay" id="modalOverlay" role="dialog" aria-modal="true" aria-labelledby="qrModalTitle" aria-hidden="true">',
        '    <div class="modal-content glass-card">',
        '        <button class="modal-close" id="modalClose" type="button" aria-label="关闭">&times;</button>',
        '        <h3 id="qrModalTitle">社团 QQ 群</h3>',
        '        <p>扫码加入社团 QQ 群，比赛通知与战报都会在这里发布。</p>',
        '        <div class="qr-image-wrapper">',
        '            <img src="https://yglalpavir.github.io/wfls-tt-club/Assets/images/qr-code.jpg" alt="社团 QQ 群二维码" class="qr-real-image" loading="lazy">',
        '        </div>',
        '        <p class="modal-note">二维码由社团定期更新；长期未更新时请联系组委会。</p>',
        '    </div>',
        '</div>'
    ].join('\n');

    var MTAB_HTML = [
        '<nav class="mtab-bar" id="mtabBar" aria-label="主导航">',
        '    <a class="mtab-item" href="index.html" data-match="index.html"><i class="fa-solid fa-house"></i><span>首页</span></a>',
        '    <a class="mtab-item" href="singles.html" data-match="singles.html"><i class="fa-solid fa-user"></i><span>个人赛</span></a>',
        '    <a class="mtab-item" href="team.html" data-match="team.html"><i class="fa-solid fa-users"></i><span>团体赛</span></a>',
        '    <a class="mtab-item" href="schedule.html" data-match="schedule.html,results.html"><i class="fa-solid fa-calendar-days"></i><span>赛程</span></a>',
        '    <a class="mtab-item" href="enroll.html" data-match="enroll.html,entrants.html"><i class="fa-solid fa-pen-to-square"></i><span>报名</span></a>',
        '    <button type="button" class="mtab-item mtab-item-search" data-search-open aria-label="搜索站内内容"><i class="fa-solid fa-magnifying-glass"></i><span>搜索</span></button>',
        '</nav>'
    ].join('\n');

    // 赛季切换（桌面：页脚上方 + 顶栏下拉；手机：页脚上方 + 抽屉里）
    // 具体有哪些届次由 js/common.js 按 data/seasons.json 渲染，模板只留骨架。
    // 当前届次由胶囊自身的高亮 + 勾选表示，不再另写一行同名文字。
    var SEASON_HTML = [
        '<div class="season-bar" id="seasonBar">',
        '    <span class="season-bar-label"><i class="fa-solid fa-layer-group" aria-hidden="true"></i>届次</span>',
        '    <div class="season-bar-tabs" role="tablist" aria-label="切换届次"></div>',
        '    <span class="season-bar-hint" id="seasonBarHint"></span>',
        '</div>'
    ].join('\n');

    var PARTIALS = { nav: NAV_HTML, footer: FOOTER_HTML, 'qr-modal': QR_MODAL_HTML, mtab: MTAB_HTML, season: SEASON_HTML };

    var script = document.currentScript;
    if (!script) return;
    var html = PARTIALS[script.getAttribute('data-partial')];
    if (html) script.insertAdjacentHTML('beforebegin', html);
})();
