// Vela Lab UI: set market + goals, let LuxAlgo Vela find strategies, see the ones it confirmed.
import './style.css';

type Crit = { name: string; op: string; target: string; is: string; isMet: boolean; oos: string; oosMet: boolean };
type Strategy = { id: string; name: string; description: string | null; symbol: string; timeframe: string; criteria: Crit[]; url: string; foundAt: string };
type Try = { name: string; description: string | null; symbol: string; timeframe: string; idea: string; attempts: number; meets: [number, number] | null; criteria: Crit[]; url: string; at: string; live?: boolean };
type Status = {
    loopRunning: boolean;
    loop: { status: string; message: string; startedAt: string; config: { symbol: string; timeframe: string }; rounds?: { idea: string; endedAt?: string; vela: { url: string; best: string | null; description: string | null; attempts: number; meets: [number, number] | null; criteria: Crit[] } | null }[] } | null;
    vela: { enabled: boolean; connected: boolean; signedIn: boolean };
    strategies: Strategy[];
    tries: Try[];
};

const TF: Record<string, string> = { '15': '15m', '60': '1h', '240': '4h', '1D': '1D' };
const FIELDS: [key: string, label: string, kind: 'text' | 'number' | 'tf'][] = [
    ['symbol', 'Market', 'text'],
    ['timeframe', 'Timeframe', 'tf'],
    ['minNetPct', 'Net profit ≥ %', 'number'],
    ['minPf', 'Profit factor ≥', 'number'],
    ['maxDdPct', 'Max drawdown ≤ %', 'number'],
    ['minTrades', 'Trades ≥', 'number'],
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

function card(s: Strategy, fresh: boolean): HTMLElement {
    return h(
        'div',
        { class: 'card strat' },
        h('h3', {}, s.name, fresh ? h('span', { class: 'new' }, 'NEW') : null),
        h('div', { class: 'meta' }, `${s.symbol} · ${TF[s.timeframe] ?? s.timeframe} · ${ago(s.foundAt)}`),
        s.description ? h('p', {}, s.description) : null,
        s.criteria?.length
            ? h('div', { class: 'crit' }, ...s.criteria.map((c) => h('span', { title: `in-sample ${c.is} · out-of-sample ${c.oos}` }, `${c.name} `, h('b', { class: c.isMet && c.oosMet ? 'y' : 'n' }, c.oos || c.is))))
            : null,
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
    list.replaceChildren(...(s.strategies.length ? s.strategies.map((x) => card(x, Date.parse(x.foundAt) >= runStart)) : [h('div', { class: 'card empty' }, 'No strategies yet. Vela will add them here as soon as one meets every goal.')]));
}

refresh();
setInterval(refresh, 4000);
