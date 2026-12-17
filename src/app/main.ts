// Vela Lab UI: set market + goals, let LuxAlgo Vela find strategies, see the ones it confirmed.
import './style.css';

type Crit = { name: string; op: string; target: string; is: string; isMet: boolean; oos: string; oosMet: boolean };
type Check = { name: string; target: string; is: string; oos: string; pass: boolean | null };
type Side = { pf: number | null; net: number | null; trades: number | null };
type Sides = { is: { long?: Side; short?: Side } | null; oos: { long?: Side; short?: Side } | null };
type Strategy = { id: string; name: string; description: string | null; symbol: string; timeframe: string; criteria: Crit[]; url: string; foundAt: string; attempts?: number; filters?: Check[]; sides?: Sides | null; keptSides?: { long: boolean; short: boolean } | null; score?: number };
type Try = { name: string; description: string | null; symbol: string; timeframe: string; idea: string; attempts: number; meets: [number, number] | null; criteria: Crit[]; filters?: Check[]; url: string; at: string; live?: boolean };
type Status = {
    loopRunning: boolean;
    loop: { status: string; message: string; startedAt: string; config: { symbol: string; timeframe: string }; rounds?: { idea: string; endedAt?: string; vela: { url: string; best: string | null; description: string | null; attempts: number; meets: [number, number] | null; criteria: Crit[] } | null }[] } | null;
    vela: { enabled: boolean; connected: boolean; signedIn: boolean };
    strategies: Strategy[];
    tries: Try[];
};

const TF: Record<string, string> = { '15': '15m', '60': '1h', '240': '4h', '1D': '1D' };
const FIELDS: [key: string, label: string, kind: 'text' | 'number' | 'tf' | 'dir'][] = [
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
for (const [k, label, kind] of FIELDS) {
    const el =
        kind === 'tf'
            ? h('select', {}, ...Object.entries(TF).map(([v, t]) => h('option', { value: v }, t)))
            : kind === 'dir'
              ? h('select', {}, ...[['both', 'Long and short'], ['long', 'Long only'], ['short', 'Short only']].map(([v, t]) => h('option', { value: v }, t)))
              : h('input', { type: kind, step: 'any', ...(kind === 'text' ? { placeholder: 'ETHUSDT.P' } : {}) });
    inputs[k] = el;
    form.append(h('label', {}, label, el));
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
    h('div', { class: 'card' }, form, h('div', { class: 'actions' }, startBtn, stopBtn, velaBtn), h('div', { class: 'status' }, dot, msg, watch)),
    h('h2', {}, 'Strategies found by LuxAlgo Vela ', count),
    list,
    triesHead,
    tries,
);

async function start() {
    const body: Record<string, unknown> = {};
    for (const [k, , kind] of FIELDS) {
        const v = inputs[k].value.trim();
        if (v === '') continue;
        body[k] = kind === 'number' ? Number(v) : k === 'symbol' ? v.toUpperCase() : v;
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
        for (const [k] of FIELDS) if (c[k] != null) inputs[k].value = String(c[k]);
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
