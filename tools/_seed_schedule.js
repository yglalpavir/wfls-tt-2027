// 一次性生成 data/schedule.json 的种子赛程（不提交，仅本地生成用）
// 运行：node tools/_seed_schedule.js
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const entrants = JSON.parse(fs.readFileSync(path.join(root, 'data/entrants.json'), 'utf8')).entries;
const t = JSON.parse(fs.readFileSync(path.join(root, 'data/tournament.json'), 'utf8'));

const singles = entrants.filter(e => e.event === 'singles').sort((a, b) => a.seed - b.seed);
const teams = [...new Set(entrants.filter(e => e.event === 'team').map(e => e.teamName))];

// 蛇形分组：4 组
const GROUP_NAMES = ['A', 'B', 'C', 'D'];
const groups = GROUP_NAMES.map(g => ({ name: g, players: [] }));
singles.forEach((p, i) => {
    const round = Math.floor(i / GROUP_NAMES.length);
    const idx = round % 2 === 0 ? i % GROUP_NAMES.length : GROUP_NAMES.length - 1 - (i % GROUP_NAMES.length);
    groups[idx].players.push(p.realName);
});

// 4 人循环赛顺序（circle method）
function rrRounds(n) {
    const ids = Array.from({ length: n }, (_, i) => i);
    const rounds = [];
    for (let r = 0; r < n - 1; r++) {
        const pairs = [];
        for (let i = 0; i < n / 2; i++) pairs.push([ids[i], ids[n - 1 - i]]);
        rounds.push(pairs);
        ids.splice(1, 0, ids.pop());
    }
    return rounds;
}

const days = [
    { day: 1, date: '2027-03-08', label: '小组赛', note: '团体赛前三轮 + 单打小组赛第一轮' },
    { day: 2, date: '2027-03-09', label: '小组赛', note: '团体赛收官 + 单打小组赛第二轮' },
    { day: 3, date: '2027-03-10', label: '小组赛', note: '单打小组赛第三轮，小组排名与出线名单当晚公布' },
    { day: 4, date: '2027-03-11', label: '淘汰赛', note: '团体决赛 + 单打八强' },
    { day: 5, date: '2027-03-12', label: '决赛日', note: '单打四强、季军赛与决赛' }
];

const matches = [];
let tid = 0;

function push(m) {
    tid++;
    matches.push(Object.assign({ id: 'g' + tid, event: 'singles', status: 'scheduled' }, m));
}

// ---- 团体赛：4 队单循环 ----
const teamRounds = rrRounds(teams.length);
const teamMatches = [];
teamRounds.forEach((pairs, r) => {
    pairs.forEach(([a, b]) => {
        teamMatches.push({ round: r + 1, a: teams[a], b: teams[b] });
    });
});

// ---- 单打：各组单循环 ----
const singlesMatches = [];
groups.forEach(g => {
    const rounds = rrRounds(g.players.length);
    rounds.forEach((pairs, r) => {
        pairs.forEach(([a, b]) => {
            singlesMatches.push({ group: g.name, round: r + 1, a: g.players[a], b: g.players[b] });
        });
    });
});

function slot(day, tableIdx, timeIdx) {
    const TIMES = ['16:30', '16:50', '17:10', '17:30', '17:50', '18:10', '18:30', '18:50'];
    return {
        date: days[day - 1].date,
        table: (tableIdx + 1) + '号台',
        startTime: TIMES[Math.min(timeIdx, TIMES.length - 1)]
    };
}

// Day1：团体 RR 第 1-2 轮（4 场）+ 单打每组第 1 轮（8 场）
let tm = 0;
const dayPlan = { 1: [], 2: [], 3: [], 4: [], 5: [] };

teamMatches.forEach((m, i) => {
    if (m.round <= 2) dayPlan[1].push({ event: 'team', stage: 'group', group: '团体', roundLabel: '团体赛 第' + m.round + '轮', competitors: [m.a, m.b] });
    else dayPlan[2].push({ event: 'team', stage: 'group', group: '团体', roundLabel: '团体赛 第' + m.round + '轮', competitors: [m.a, m.b] });
});

singlesMatches.forEach(m => {
    const d = m.round;
    dayPlan[d].push({ event: 'singles', stage: 'group', group: m.group, roundLabel: m.group + '组 第' + m.round + '轮', competitors: [m.a, m.b] });
});

// 淘汰赛占位：origin 是这一侧的对阵来源（组委会在小组赛结束后按 origin 换成真实姓名）
const ko = [
    { day: 4, event: 'team', group: '团体', roundLabel: '团体赛 决赛', a: '团体循环第1名', b: '团体循环第2名', from: [] },
    { day: 4, event: 'team', group: '团体', roundLabel: '团体赛 季军赛', a: '团体循环第3名', b: '团体循环第4名', from: [] },
    { day: 4, event: 'singles', group: '', roundLabel: '八强赛 第1场', a: 'A组第1', b: 'B组第2', from: [] },
    { day: 4, event: 'singles', group: '', roundLabel: '八强赛 第2场', a: 'B组第1', b: 'A组第2', from: [] },
    { day: 4, event: 'singles', group: '', roundLabel: '八强赛 第3场', a: 'C组第1', b: 'D组第2', from: [] },
    { day: 4, event: 'singles', group: '', roundLabel: '八强赛 第4场', a: 'D组第1', b: 'C组第2', from: [] },
    { day: 5, event: 'singles', group: '', roundLabel: '半决赛 第1场', a: '八强赛第1场胜者', b: '八强赛第2场胜者', from: ['m033', 'm034'] },
    { day: 5, event: 'singles', group: '', roundLabel: '半决赛 第2场', a: '八强赛第3场胜者', b: '八强赛第4场胜者', from: ['m035', 'm036'] },
    { day: 5, event: 'singles', group: '', roundLabel: '季军赛', a: '半决赛第1场负者', b: '半决赛第2场负者', from: ['m037', 'm038'] },
    { day: 5, event: 'singles', group: '', roundLabel: '决赛', a: '半决赛第1场胜者', b: '半决赛第2场胜者', from: ['m037', 'm038'] }
];
ko.forEach(k => dayPlan[k.day].push({
    event: k.event, stage: 'ko', group: k.group, roundLabel: k.roundLabel,
    competitors: [k.a, k.b], origin: [k.a, k.b], pending: true, from: k.from
}));

let seq = 0;
days.forEach(d => {
    const list = dayPlan[d.day];
    // 每两个球台共用一个时间槽，按整日顺序递增；具体时刻由组委会按需微调
    list.forEach((m, i) => {
        seq++;
        const s = slot(d.day, i % 2, Math.floor(i / 2));
        const rec = {
            id: 'm' + String(seq).padStart(3, '0'),
            event: m.event,
            date: s.date,
            startTime: s.startTime,
            table: s.table,
            stage: m.stage,
            roundLabel: m.roundLabel,
            competitors: m.competitors,
            status: 'scheduled'
        };
        if (m.group) rec.group = m.group;
        if (m.pending) { rec.pending = true; rec.origin = m.origin; }
        if (m.from && m.from.length) rec.from = m.from.slice();
        matches.push(rec);
    });
});

const out = { version: 1, generatedFrom: 'data/entrants.json + data/tournament.json', days, matches };
fs.writeFileSync(path.join(root, 'data/schedule.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log('matches', matches.length, 'days', days.length);
