// 本地截图工具（仅开发用，未入库）
// 用法：node tools/_shot.js <url> <out.png> [width] [height] [--full] [--scroll=selector]
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const args = process.argv.slice(2);
const url = args[0];
const out = args[1];
const width = parseInt(args[2] || '1440', 10);
const height = parseInt(args[3] || '900', 10);
const full = args.includes('--full');
const scrollArg = args.find(a => a.startsWith('--scroll='));
const waitMs = parseInt((args.find(a => a.startsWith('--wait=')) || '--wait=1500').slice(7), 10);

const port = 9333 + Math.floor(Math.random() * 400);
const userDir = process.env.TEMP + '\\shot-' + Date.now();

const chrome = spawn(CHROME, [
    '--headless=old', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + userDir,
    '--window-size=' + width + ',' + height,
    'about:blank'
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
        try { const v = await fn(); if (v) return v; } catch (e) { /* retry */ }
        await new Promise(r => setTimeout(r, 120));
    }
    throw new Error('timeout');
}

(async () => {
    try {
        const target = await waitFor(async () => {
            const list = await getJSON('/json/list');
            return list.find(t => t.type === 'page');
        });
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        let id = 0;
        const pending = new Map();
        ws.onmessage = ev => {
            const msg = JSON.parse(ev.data);
            if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
        };
        await new Promise(r => ws.onopen = r);
        const send = (method, params = {}) => new Promise((resolve, reject) => {
            const mid = ++id;
            pending.set(mid, m => m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result));
            ws.send(JSON.stringify({ id: mid, method, params }));
        });

        await send('Page.enable');
        await send('Emulation.setDeviceMetricsOverride', {
            width, height, deviceScaleFactor: 1, mobile: width < 600
        });
        await send('Page.navigate', { url });
        await new Promise(r => setTimeout(r, waitMs));
        const evalArg = args.find(a => a.startsWith('--eval='));
        if (evalArg) {
            const res = await send('Runtime.evaluate', {
                expression: evalArg.slice(7),
                returnByValue: true,
                awaitPromise: true
            });
            console.log('eval => ' + JSON.stringify(res.result && res.result.value));
            await new Promise(r => setTimeout(r, 900));
        }
        if (scrollArg) {
            const sel = scrollArg.slice(9);
            await send('Runtime.evaluate', {
                expression: `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) el.scrollIntoView({block:'start'}); return !!el; })()`,
                returnByValue: true
            });
            await new Promise(r => setTimeout(r, 600));
        }
        const shot = await send('Page.captureScreenshot', {
            format: 'png',
            captureBeyondViewport: full,
            fromSurface: true
        });
        fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
        console.log('ok ' + out + ' ' + fs.statSync(out).size + ' bytes');
        ws.close();
    } catch (e) {
        console.error('ERR ' + e.message);
        process.exitCode = 1;
    } finally {
        try { chrome.kill(); } catch (e) { /* ignore */ }
        setTimeout(() => process.exit(process.exitCode || 0), 300);
    }
})();
