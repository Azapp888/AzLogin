// 对比度计算:从 theme.css 读取 token 实际值(light/dark),按 WCAG 公式算比值。
// 只判定"文字/图形在前景-背景组合上是否达 AA",不把装饰性色块当文字。
const fs = require('fs');
const css = fs.readFileSync('public/css/theme.css', 'utf8');

function block(selector) {
    const i = css.indexOf(selector);
    if (i < 0) return {};
    const open = css.indexOf('{', i), close = css.indexOf('}', open);
    const body = css.slice(open + 1, close);
    const out = {};
    for (const m of body.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})/g)) out[m[1]] = m[2];
    return out;
}
const light = { ...block(':root') };
const darkAt = css.indexOf('prefers-color-scheme: dark');
const dark = darkAt >= 0 ? { ...light, ...block(css.slice(darkAt)) } : light;

const hex = h => {
    h = h.replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
};
const lum = ({ r, g, b }) => {
    const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a, b) => {
    const L1 = lum(hex(a)), L2 = lum(hex(b));
    return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
};

// normal: 正文文字 ≥4.5;large: 大字/图标/边框等非文字 ≥3
const pairs = [
    ['--text', '--bg', 'normal'], ['--text', '--surface', 'normal'], ['--text-secondary', '--bg', 'normal'],
    ['--text-tertiary', '--bg', 'normal'], ['--text', '--surface-raised', 'normal'],
    ['--on-primary', '--primary', 'large'], ['--n-100', '--n-700', 'large'],
    ['--danger', '--bg', 'normal'], ['--success', '--bg', 'normal'],
    ['--primary', '--bg', 'large']
];
let fails = 0;
for (const [theme, tokens] of [['light', light], ['dark', dark]]) {
    console.log(`\n[${theme}]`);
    for (const [fg, bg, kind] of pairs) {
        if (!tokens[fg] || !tokens[bg]) { console.log(`  ? ${fg} on ${bg}: token missing`); continue; }
        const r = ratio(tokens[fg], tokens[bg]);
        const need = kind === 'large' ? 3 : 4.5;
        const pass = r >= need;
        if (!pass) fails++;
        console.log(`  ${pass ? 'PASS' : 'FAIL'} ${fg}(${tokens[fg]}) on ${bg}(${tokens[bg]}) = ${r.toFixed(2)} (need ${need})`);
    }
}
console.log(`\ncontrast token failures: ${fails}`);
process.exitCode = fails ? 1 : 0;
