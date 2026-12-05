// 本地诊断工具（仅开发用）：抓取页面 console 与 network 失败
// 用法：node tools/_diag.js <url> [waitMs]
const { spawn } = require('child_process');
const http = require('http');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const url = process.argv[2];
const waitMs = parseInt(process.argv[3] || '4000', 10);
const port = 9800 + Math.floor(Math.random() * 100);
const userDir = process.env.TEMP + '\\diag-' + Date.now();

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

async function waitFor(fn, timeout = 12000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
        try { const v = await fn(); if (v) return v; } catch (e) { }
        await new Promise(r => setTimeout(r, 120));
    }
    throw new Error('timeout');
}

(async () => {
    try {
        const target = await waitFor(async () => (await getJSON('/json/list')).find(t => t.type === 'page'));
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        let id = 0;
        const pending = new Map();
        ws.onmessage = ev => {
            const m = JSON.parse(ev.data);
            if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
            else if (m.method === 'Runtime.consoleAPICalled') {
                console.log('[console.' + m.params.type + '] ' + m.params.args.map(a => a.value !== undefined ? a.value : (a.description || a.type)).join(' '));
            } else if (m.method === 'Runtime.exceptionThrown') {
                const d = m.params.exceptionDetails;
                console.log('[exception] ' + (d.exception && d.exception.description || d.text));
            } else if (m.method === 'Network.loadingFailed') {
                console.log('[net-fail] ' + m.params.errorText + ' ' + (m.params.blockedReason || ''));
            } else if (m.method === 'Network.responseReceived') {
                const r = m.params.response;
                if (r.status >= 400) console.log('[http ' + r.status + '] ' + r.url);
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
        await send('Page.navigate', { url });
        await new Promise(r => setTimeout(r, waitMs));
        const res = await send('Runtime.evaluate', {
            expression: `(() => {
                const el = document.querySelector('[data-tt="news-full"]');
                return {
                    filter: document.getElementById('newsTagFilter')?.innerHTML?.slice(0,120) || '(none)',
                    list: el ? el.innerHTML.slice(0, 200) : '(none)',
                    faLoaded: !!document.querySelector('.nav-logo i') && getComputedStyle(document.querySelector('.nav-logo i'), '::before').fontFamily,
                    news: (window.TT && TT.state.news || []).length
                };
            })()`,
            returnByValue: true
        });
        console.log(JSON.stringify(res.result.value, null, 1));
        ws.close();
    } catch (e) {
        console.error('ERR ' + e.message);
    } finally {
        try { chrome.kill(); } catch (e) { }
        setTimeout(() => process.exit(0), 300);
    }
})();
