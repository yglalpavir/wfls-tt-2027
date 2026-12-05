// 一次性修复：tournament.css 末尾被 GBK 写入，重新拼回纯 UTF-8
// 用法：node tools/_fix_css.js
const fs = require('fs');
const path = 'S:/wfls-tt-club/wfls-tt-2027/tournament.css';
const buf = fs.readFileSync(path);

// 找到最后一个合法 UTF-8 前缀长度
const dec = new TextDecoder('utf-8', { fatal: true });
let cut = buf.length;
while (cut > 0) {
    try {
        dec.decode(buf.subarray(0, cut));
        break;
    } catch (e) {
        cut -= 1;
    }
}
console.log('valid utf8 prefix bytes:', cut, 'of', buf.length);

// 其余部分按 GBK 解码（Node 没有内置 GBK，用 iconv 不可用 → 手工映射常见字符太脆，
// 这里改为直接截断丢弃，末尾只有一小段赛制说明样式，重新追加即可）
const head = dec.decode(buf.subarray(0, cut));
const tail = `

/* ---------- 赛制说明排版 ---------- */

.tt-rules h2 { font-size: 1.1rem; margin: 26px 0 8px; color: var(--text-primary); }
.tt-rules h2:first-child { margin-top: 0; }
.tt-rules p { margin: 0 0 10px; font-size: 0.92rem; line-height: 1.9; color: var(--text-secondary); }
.tt-rules ul { margin: 0 0 10px; padding-left: 20px; list-style: disc; }
.tt-rules li { font-size: 0.92rem; line-height: 1.9; color: var(--text-secondary); }
.tt-rules a { color: var(--primary-blue); text-decoration: underline; text-underline-offset: 3px; }
.tt-rules table { width: 100%; border-collapse: collapse; margin: 0 0 14px; font-size: 0.88rem; }
.tt-rules th, .tt-rules td { padding: 8px 10px; border-bottom: 1px solid var(--border-color); text-align: left; vertical-align: top; }
.tt-rules th { color: var(--text-muted); font-weight: 600; font-size: 0.78rem; }
.tt-rules code { font-family: 'Consolas', 'Courier New', monospace; font-size: 0.86em; padding: 1px 6px; border-radius: 4px; background: var(--bg-lighter); }
.tt-rules blockquote { margin: 0 0 12px; padding: 10px 16px; border-left: 3px solid var(--primary-blue); background: var(--bg-lighter); border-radius: 0 var(--radius-sm) var(--radius-sm) 0; }
.tt-rules blockquote p:last-child { margin-bottom: 0; }
`;
fs.writeFileSync(path, head + tail, 'utf8');
console.log('rewritten bytes:', fs.statSync(path).size);
