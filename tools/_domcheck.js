const fs = require('fs');
const s = fs.readFileSync(process.argv[2], 'utf8');
const checks = {
    results: (s.match(/tt-result-row/g) || []).length,
    fixture: (s.match(/tt-fixture-row/g) || []).length,
    newsrow: (s.match(/tt-news-row/g) || []).length,
    standings: (s.match(/tt-standings-card/g) || []).length,
    dvcard: (s.match(/dv-card/g) || []).length,
    expand: (s.match(/tt-expand/g) || []).length,
    empty: (s.match(/tt-empty/g) || []).length
};
console.log(JSON.stringify(checks, null, 1));
for (const key of ['upcoming', 'news', 'stage']) {
    const i = s.indexOf('\u0064ata-tt="' + key + '"');
    if (i >= 0) console.log('--- ' + key + '\n' + s.slice(i, i + 700).replace(/\s+/g, ' ') + '\n');
}
