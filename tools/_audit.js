// 页面巡检（仅开发用）：逐个页面抓 console 错误 / 404 / 关键容器是否渲染
// 用法：node tools/_audit.js [baseUrl]
const { spawn } = require('child_process');
const http = require('http');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.argv[2] || 'http://127.0.0.1:8768';
const PAGES = [
    ['index.html', '[data-tt="results"] .tt-result-row'],
    ['team.html', '[data-tt="teams"] .tt-team-card'],
    ['singles.html', '[data-tt="entrants"] tbody tr'],
    ['schedule.html', '[data-tt="schedule"] tbody tr'],
    ['results.html', '[data-tt="results-full"] .tt-result-row'],
    ['entrants.html', '[data-tt="entrants"] tbody tr'],
    ['rules.html', '.tt-rules h2'],
    ['committee.html', '.tt-committee-card'],
    ['news.html', '.tt-news-row'],
    ['news-detail.html?id=n1', '#newsDetailBody h2'],
    ['enroll.html', '[data-enroll-host] .tt-note-box, [data-enroll-host] .tt-tabs'],
    ['register.html', '[data-auth-host] .tt-note-box, [data-auth-host] .tt-tabs'],
    ['admin.html', '#adminGate .tt-note-box'],
    ['404.html', '.tt-panel']
];

const port = 9400 + Math.floor(Math.random() * 300);
const userDir = process.env.TEMP + '\\audit-' + Date.now();
const chrome = spawn(CHROME, [
    '--headless=old', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + port,
    '--user-data-dir=' + userDir, '--window-size=1440,900', 'about:blank'
], { stdio: 'ignore' });

function getJSON(path) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path }, res => {
            let d = '';
            res.on('data', c => d += c);
            res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
        }).on('error', reject);
    });
}
async function waitFor(fn, timeout = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
        try { const v = await fn(); if (v) return v; } catch (e) { }
        await new Promise(r => setTimeout(r, 150));
    }
    throw new Error('timeout');
}

(async () => {
    let failures = 0;
    const target = await waitFor(async () => (await getJSON('/json/list')).find(t => t.type === 'page'));
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    let log = [];
    ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
        if (m.method === 'Runtime.exceptionThrown') {
            log.push('EXC ' + ((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text));
        } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
            log.push('CONSOLE ' + m.params.args.map(a => a.value !== undefined ? a.value : (a.description || a.type)).join(' '));
        } else if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) {
            log.push('HTTP ' + m.params.response.status + ' ' + m.params.response.url);
        }
    };
    await new Promise(r => ws.onopen = r);
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const mid = ++id;
        pending.set(mid, m => m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result));
        ws.send(JSON.stringify({ id: mid, method, params }));
    });
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Page.enable');

    for (const [page, selector] of PAGES) {
        log = [];
        await send('Page.navigate', { url: BASE + '/' + page });
        await new Promise(r => setTimeout(r, 1800));
        let found = false;
        try {
            const res = await send('Runtime.evaluate', {
                expression: `!!document.querySelector(${JSON.stringify(selector)})`,
                returnByValue: true
            });
            found = !!res.result.value;
        } catch (e) { found = false; }
        const bad = log.filter(l => !/favicon|404 \(Not Found\)/.test(l));
        const ok = found && bad.length === 0;
        if (!ok) failures++;
        console.log((ok ? 'PASS ' : 'FAIL ') + page + (found ? '' : '  [missing ' + selector + ']'));
        bad.slice(0, 5).forEach(l => console.log('     ' + l));
    }

    console.log('\n' + (failures ? failures + ' page(s) failed' : 'all pages passed'));
    ws.close();
    try { chrome.kill(); } catch (e) { }
    setTimeout(() => process.exit(failures ? 1 : 0), 300);
})();
