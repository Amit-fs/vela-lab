// Vela Lab UI: set market + goals, let LuxAlgo Vela find strategies, see the ones it confirmed.
import './style.css';

type Crit = { name: string; op: string; target: string; is: string; isMet: boolean; oos: string; oosMet: boolean };
type Check = { name: string; target: string; is: string; oos: string; pass: boolean | null };
type Side = { pf: number | null; net: number | null; trades: number | null };
type Sides = { is: { long?: Side; short?: Side } | null; oos: { long?: Side; short?: Side } | null };
type Trade = { dir: string; entry: number; exit: number; pnl: number; win: string; exitType?: string };
type Report = { windows: { is: [number, number] | null; oos: [number, number] | null }; params: string | null; code: string | null; costs: { withPct: number | null; withoutPct: number | null }; exits: Record<string, number>; trades: Trade[]; wf: number[]; stress: { pf: number | null; dd: number | null } | null; cross: Record<string, number | null>; paramMinPf: number | null };
type Strategy = { id: string; name: string; description: string | null; symbol: string; timeframe: string; criteria: Crit[]; url: string; foundAt: string; attempts?: number; filters?: Check[]; sides?: Sides | null; keptSides?: { long: boolean; short: boolean } | null; score?: number; family?: string; direction?: string; report?: Report | null; annualised?: { is: number | null; oos: number | null }; deflated?: { sharpe: number | null; dsr: number | null; deflatedPf: number | null }; overlap?: { name: string; pct: number }[]; topTrades?: Trade[] };
type Try = { name: string; description: string | null; symbol: string; timeframe: string; idea: string; attempts: number; meets: [number, number] | null; criteria: Crit[]; filters?: Check[]; url: string; at: string; live?: boolean };
type Status = {
    loopRunning: boolean;
    loop: { status: string; message: string; startedAt: string; config: { symbol: string; timeframe: string }; rounds?: { idea: string; endedAt?: string; vela: { url: string; best: string | null; description: string | null; attempts: number; meets: [number, number] | null; criteria: Crit[] } | null }[] } | null;
    vela: { enabled: boolean; connected: boolean; signedIn: boolean };
    strategies: Strategy[];
    tries: Try[];
};

const TF: Record<string, string> = { '15': '15m', '60': '1h', '240': '4h', '1D': '1D' };
type Kind = 'text' | 'number' | 'tf' | 'dir' | 'list' | 'bool';
const FIELDS: [key: string, label: string, kind: Kind][] = [
    ['symbol', 'Market', 'text'],
    ['timeframe', 'Timeframe', 'tf'],
    ['minNetPct', 'Net profit ≥ %', 'number'],
    ['minPf', 'Profit factor ≥', 'number'],
    ['maxDdPct', 'Max drawdown ≤ %', 'number'],
    ['minTrades', 'Trades ≥ (in-sample)', 'number'],
    ['minTradesOos', 'Trades ≥ (out-of-sample)', 'number'],
    ['maxPbo', 'PBO ≤ %', 'number'],
    ['commissionPct', 'Commission % per side', 'number'],
    ['slippageTicks', 'Slippage ticks', 'number'],
    ['direction', 'Trade direction', 'dir'],
    ['minSidePf', 'Profit factor per side ≥', 'number'],
    ['minAvgTradePct', 'Average trade ≥ %', 'number'],
    ['maxLargestTradePct', 'Largest trade ≤ % of gross profit', 'number'],
    ['target', 'Strategies to find', 'number'],
];
/** Phase 2 filters (need Vela's robustness report). */
const ADV: [key: string, label: string, kind: Kind][] = [
    ['requireReport', 'Ask Vela for the robustness report', 'bool'],
    ['pfRatioMin', 'OOS ÷ IS PF ≥', 'number'],
    ['pfRatioMax', 'OOS ÷ IS PF ≤', 'number'],
    ['minEdgeKeepPct', 'OOS avg trade ≥ % of IS', 'number'],
    ['minPfNo2Days', 'PF without 2 best days ≥', 'number'],
    ['minPfNoBestDay', 'PF without ±2 days of best day ≥', 'number'],
    ['wfStart', 'Walk-forward from', 'text'],
    ['wfEnd', 'Walk-forward to', 'text'],
    ['wfWindows', 'Walk-forward windows', 'number'],
    ['wfMinPf', 'Walk-forward PF ≥', 'number'],
    ['wfMinPassPct', 'Walk-forward windows passing ≥ %', 'number'],
    ['stressStart', 'Uptrend stress from', 'text'],
    ['stressEnd', 'Uptrend stress to', 'text'],
    ['stressMinPf', 'Stress PF ≥', 'number'],
    ['stressMaxDd', 'Stress drawdown ≤ %', 'number'],
    ['crossMarkets', 'Cross-markets', 'list'],
    ['crossMinPf', 'Cross-market PF ≥ (on one)', 'number'],
    ['paramShiftPct', 'Parameter shift ± %', 'number'],
    ['paramMinPf', 'Parameter-shift PF ≥', 'number'],
    ['maxOverlapPct', 'Max entry overlap with lineup %', 'number'],
    ['excludeFamilies', 'Exclude design families', 'list'],
    ['onePerFamily', 'One per family per batch', 'bool'],
    ['orderFlow', 'Search order-flow ideas (CVD/funding)', 'bool'],
    ['parked', 'Parked ideas to re-test first (; separated)', 'list'],
];

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: (Node | string | null | false)[]): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) k.startsWith('on') ? ((el as any)[k] = v) : el.setAttribute(k, String(v));
    for (const c of kids) if (c) el.append(c);
    return el;
}
const post = (url: string, body?: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
const ago = (iso: string) => {
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString();
};

const app = document.getElementById('app')!;
const pill = h('span', { class: 'pill' }, '…');
const inputs: Record<string, HTMLInputElement | HTMLSelectElement> = {};
const form = h('div', { class: 'form' });
const adv = h('div', { class: 'form' });
for (const [k, label, kind] of [...FIELDS, ...ADV]) {
    const el =
        kind === 'tf'
            ? h('select', {}, ...Object.entries(TF).map(([v, t]) => h('option', { value: v }, t)))
            : kind === 'dir'
              ? h('select', {}, ...[['both', 'Long and short'], ['long', 'Long only'], ['short', 'Short only']].map(([v, t]) => h('option', { value: v }, t)))
              : kind === 'bool'
                ? h('select', {}, h('option', { value: 'true' }, 'On'), h('option', { value: 'false' }, 'Off'))
                : h('input', { type: kind, step: 'any', ...(kind === 'text' ? { placeholder: 'ETHUSDT.P' } : {}) });
    inputs[k] = el;
    (FIELDS.some((f) => f[0] === k) ? form : adv).append(h('label', {}, label, el));
}
const startBtn = h('button', { class: 'primary', onclick: start }, '▶ Find strategies');
const stopBtn = h('button', { onclick: async () => (await post('/api/loop/stop'), refresh()) }, '■ Stop');
const velaBtn = h('button', { onclick: async () => (await post('/api/vela/open'), setTimeout(refresh, 3000)) }, 'Open Vela');
const dot = h('span', { class: 'dot' });
const msg = h('span', {}, '');
const watch = h('a', { target: '_blank', rel: 'noopener' }, 'Watch in Vela ↗');
const list = h('div', { class: 'list' });
const count = h('span', {}, '');
const tries = h('div', { class: 'list' });
const triesHead = h('h2', {}, 'Best tries ', h('span', { class: 'muted' }, '— closest strategies from rounds that missed a goal'));

app.append(
    h('header', {}, h('h1', {}, '◆ Vela Lab'), pill),
    h('div', { class: 'card' }, form, h('details', {}, h('summary', {}, 'Robustness filters (Phase 2)'), adv), h('div', { class: 'actions' }, startBtn, stopBtn, velaBtn), h('div', { class: 'status' }, dot, msg, watch)),
    h('h2', {}, 'Strategies found by LuxAlgo Vela ', count),
    list,
    triesHead,
    tries,
);

async function start() {
    const body: Record<string, unknown> = {};
    for (const [k, , kind] of [...FIELDS, ...ADV]) {
        const v = inputs[k].value.trim();
        if (v === '' && kind !== 'list') continue;
        body[k] = kind === 'number' ? Number(v) : kind === 'bool' ? v === 'true' : kind === 'list' ? v.split(';').map((x) => x.trim()).filter(Boolean) : k === 'symbol' ? v.toUpperCase() : v;
    }
    startBtn.disabled = true;
    await post('/api/loop/start', body);
    setTimeout(refresh, 800);
}

const checks = (f?: Check[]) =>
    f?.length
        ? h('div', { class: 'crit checks' }, ...f.map((c) => h('span', { title: `${c.target} · in-sample ${c.is}${c.oos ? ` · out-of-sample ${c.oos}` : ''}` }, h('b', { class: c.pass === false ? 'n' : c.pass ? 'y' : 'm' }, c.pass === false ? '✗' : c.pass ? '✓' : '–'), ` ${c.name}`)))
        : null;
const fx = (v: number | null | undefined) => (v == null ? '—' : String(+v.toFixed(2)));
const sideRow = (s: Strategy) => {
    if (!s.sides) return null;
    const w = (k: 'is' | 'oos', side: 'long' | 'short') => { const x = s.sides![k]?.[side]; return `PF ${fx(x?.pf)} · ${fx(x?.net)}% · ${fx(x?.trades)} tr`; };
    const kept = (side: 'long' | 'short') => (s.keptSides ? (s.keptSides[side] ? '' : ' (off)') : '');
    return h('div', { class: 'meta' }, `Long${kept('long')}: IS ${w('is', 'long')} | OOS ${w('oos', 'long')}`, h('br'), `Short${kept('short')}: IS ${w('is', 'short')} | OOS ${w('oos', 'short')}`);
};

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
/** Equity curve (cumulative trade pnl %) with the in-sample / out-of-sample boundary. */
function equity(r: Report): SVGElement | null {
    const tr = [...r.trades].sort((a, b) => a.exit - b.exit);
    if (tr.length < 2) return null;
    const W = 560,
        H = 120;
    let cum = 0;
    const pts = tr.map((t) => [t.exit, (cum += t.pnl)] as const);
    const x0 = pts[0][0],
        x1 = pts.at(-1)![0];
    const ys = pts.map((p) => p[1]);
    const lo = Math.min(0, ...ys),
        hi = Math.max(0, ...ys);
    const X = (t: number) => ((t - x0) / (x1 - x0 || 1)) * W,
        Y = (v: number) => H - ((v - lo) / (hi - lo || 1)) * H;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('class', 'equity');
    const el = (tag: string, a: Record<string, string | number>) => {
        const e = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v));
        svg.append(e);
    };
    el('line', { x1: 0, x2: W, y1: Y(0), y2: Y(0), class: 'zero' });
    const cut = r.windows.oos?.[0];
    if (cut && cut > x0 && cut < x1) el('line', { x1: X(cut), x2: X(cut), y1: 0, y2: H, class: 'cut' });
    el('polyline', { points: pts.map(([t, v]) => `${X(t).toFixed(1)},${Y(v).toFixed(1)}`).join(' '), class: 'curve' });
    return svg;
}
function details(s: Strategy): HTMLElement | null {
    const r = s.report;
    if (!r && !s.topTrades?.length) return null;
    const kv = (k: string, v: string | null | undefined) => (v ? h('div', {}, h('b', {}, k + ': '), v) : null);
    const fx2 = (v: number | null | undefined, p = '') => (v == null ? '—' : `${+v.toFixed(2)}${p}`);
    return h(
        'details',
        { class: 'report' },
        h('summary', {}, 'Full report'),
        r ? equity(r) as any : null,
        r?.windows.is ? kv('Windows', `IS ${day(r.windows.is[0])} → ${day(r.windows.is[1])}${r.windows.oos ? ` · OOS ${day(r.windows.oos[0])} → ${day(r.windows.oos[1])}` : ''}`) : null,
        s.annualised ? kv('Annualised return', `IS ${fx2(s.annualised.is, '%')} · OOS ${fx2(s.annualised.oos, '%')}`) : null,
        s.deflated ? kv('Deflated', `Sharpe/trade ${fx2(s.deflated.sharpe)} · DSR ${fx2(s.deflated.dsr)} · PF ${fx2(s.deflated.deflatedPf)}`) : null,
        r ? kv('Costs', `with ${fx2(r.costs.withPct, '%')} · without ${fx2(r.costs.withoutPct, '%')}`) : null,
        r && Object.keys(r.exits).length ? kv('Exit mix', Object.entries(r.exits).map(([k, v]) => `${k} ${v}%`).join(' · ')) : null,
        r ? kv('Walk-forward PF', r.wf.join(' · ') || '—') : null,
        r?.stress ? kv('Uptrend stress', `PF ${fx2(r.stress.pf)} · DD ${fx2(r.stress.dd, '%')}`) : null,
        r ? kv('Cross-market PF', Object.entries(r.cross).map(([k, v]) => `${k} ${fx2(v)}`).join(' · ') || '—') : null,
        r ? kv('Parameter ±shift min PF', fx2(r.paramMinPf)) : null,
        s.overlap?.length ? kv('Overlap with lineup', s.overlap.map((o) => `${o.name} ${fx2(o.pct, '%')}`).join(' · ')) : null,
        s.family ? kv('Family', s.family) : null,
        s.topTrades?.length ? h('div', {}, h('b', {}, '5 biggest trades'), h('ol', {}, ...s.topTrades.map((t) => h('li', {}, `${t.dir} ${day(t.entry)} → ${day(t.exit)} · ${fx2(t.pnl, '%')} · ${t.win}${t.exitType ? ' · ' + t.exitType : ''}`)))) : null,
        r?.params ? kv('Parameters', r.params) : null,
        r?.code ? h('pre', {}, r.code) : null,
    );
}

function card(s: Strategy, fresh: boolean, rank: number): HTMLElement {
    return h(
        'div',
        { class: 'card strat' },
        h('h3', {}, s.score != null ? `#${rank} ` : '', s.name, fresh ? h('span', { class: 'new' }, 'NEW') : null),
        h('div', { class: 'meta' }, `${s.symbol} · ${TF[s.timeframe] ?? s.timeframe}${s.attempts ? ` · attempt ${s.attempts}` : ''}${s.score != null ? ` · score ${fx(s.score)}` : ''} · ${ago(s.foundAt)}`),
        s.description ? h('p', {}, s.description) : null,
        s.criteria?.length
            ? h('div', { class: 'crit' }, ...s.criteria.map((c) => h('span', { title: `in-sample ${c.is} · out-of-sample ${c.oos}` }, `${c.name} `, h('b', { class: c.isMet && c.oosMet ? 'y' : 'n' }, c.oos || c.is))))
            : null,
        sideRow(s),
        checks(s.filters),
        details(s),
        h('a', { href: s.url, target: '_blank', rel: 'noopener' }, 'Open in Vela ↗'),
    );
}

function tryCard(t: Try): HTMLElement {
    return h(
        'div',
        { class: 'card strat try' },
        h('h3', {}, t.name, t.live ? h('span', { class: 'live' }, 'TESTING NOW') : null),
        h('div', { class: 'meta' }, `${t.symbol} · ${TF[t.timeframe] ?? t.timeframe} · ${t.meets ? `${t.meets[0]}/${t.meets[1]} goals met` : 'goals —'} · ${t.attempts} attempts · ${t.idea} · ${ago(t.at)}`),
        t.description ? h('p', {}, t.description) : null,
        t.criteria?.length
            ? h('div', { class: 'crit' }, ...t.criteria.map((c) => h('span', { title: `in-sample ${c.is} · out-of-sample ${c.oos}` }, `${c.name} `, h('b', { class: c.isMet && c.oosMet ? 'y' : 'n' }, c.oos || c.is))))
            : null,
        checks(t.filters),
        h('a', { href: t.url, target: '_blank', rel: 'noopener' }, 'Open in Vela ↗'),
    );
}

let filled = false;
async function refresh() {
    const s: Status = await fetch('/api/status').then((r) => r.json());
    if (!filled) {
        const c = await fetch('/api/loop/config').then((r) => r.json());
        for (const [k, , kind] of [...FIELDS, ...ADV]) if (c[k] != null) inputs[k].value = kind === 'list' ? (c[k] as string[]).join('; ') : String(c[k]);
        filled = true;
    }
    const v = s.vela;
    pill.textContent = v.connected && v.signedIn ? '● Vela connected' : v.connected ? '◌ Sign in to Vela' : '○ Vela closed';
    pill.className = 'pill ' + (v.connected && v.signedIn ? 'on' : v.connected ? 'wait' : '');
    velaBtn.hidden = v.connected && v.signedIn;

    const l = s.loop;
    startBtn.disabled = s.loopRunning;
    stopBtn.disabled = !s.loopRunning;
    dot.className = 'dot ' + (s.loopRunning ? 'run' : l?.status === 'found' ? 'ok' : l?.status === 'error' ? 'err' : '');
    msg.textContent = s.loopRunning ? l?.message ?? 'Starting…' : l ? (l.status === 'found' ? '✓ ' : '') + l.message : 'Set your market and goals, then press Find strategies.';
    const url = l?.rounds?.at(-1)?.vela?.url;
    watch.hidden = !(s.loopRunning && url);
    if (url) watch.href = url;

    const runStart = l ? Date.parse(l.startedAt) : Infinity;
    count.textContent = s.strategies.length ? `(${s.strategies.length})` : '';
    const cur = s.loopRunning ? l?.rounds?.at(-1) : undefined;
    const live: Try[] = cur?.vela?.best && !cur.endedAt ? [{ name: cur.vela.best, description: cur.vela.description, symbol: l!.config.symbol, timeframe: l!.config.timeframe, idea: cur.idea, attempts: cur.vela.attempts, meets: cur.vela.meets, criteria: cur.vela.criteria, url: cur.vela.url, at: new Date().toISOString(), live: true }] : [];
    const all = [...live, ...(s.tries ?? [])];
    triesHead.hidden = !all.length;
    tries.replaceChildren(...all.slice(0, 20).map(tryCard));
    list.replaceChildren(...(s.strategies.length ? s.strategies.map((x, i) => card(x, Date.parse(x.foundAt) >= runStart, i + 1)) : [h('div', { class: 'card empty' }, 'No strategies yet. One shows here once Vela meets every goal and it passes every filter, in-sample and out-of-sample.')]));
}

refresh();
setInterval(refresh, 4000);
