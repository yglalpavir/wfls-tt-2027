/* ========================================
   site-config.js - 站点运行配置（唯一需要手工填的运行时文件）

   填好 SUPABASE_URL / SUPABASE_ANON_KEY 后，登录、报名、建队才会启用；
   两者留空时站点进入「只读模式」：报名页只展示规则，并提示通过 QQ 群找组委会代报。
   anon key 是公开的（受 RLS 约束），service_role key 绝不写在这里。
   ======================================== */
window.SITE_CONFIG = {
    // Supabase 项目地址（Project Settings → API → Project URL）；留空 = 未接入
    SUPABASE_URL: 'https://calbmqtknxnvpluazvfl.supabase.co',
    // 可公开的 publishable key（publishable / anon 都是设计上公开的，受 RLS 约束）
    // 绝不能把 service_role / secret key 填在这里
    SUPABASE_ANON_KEY: 'sb_publishable_I7YvmB2gfnb_lEA8ROLAGg_4VYumNeb',

    // 社团积分主站（用于「从社团名册选择我」与选手页跳转）
    CLUB_SITE: 'https://yglalpavir.github.io/wfls-tt-club',

    // 组委会控制台入口文件名（只影响「管理台」链接指向，不控制访问权限；
    // 权限永远由数据库里的 is_admin 决定）
    ADMIN_PATH: 'admin.html',

    // 社团 QQ 群号（报名兜底通道展示用）
    QQ_GROUP: '760 667 083',

    // 首页/赛程数据的轮询间隔（毫秒）；0 = 不轮询
    POLL_MS: 60000,

    // 赛果自动刷新时是否提示「有更新」（false 时静默替换）
    POLL_NOTICE: true
};
