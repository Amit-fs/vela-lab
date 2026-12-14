import { Vela } from '@luxalgo/vela';
import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { BacktestEngine, resolveStrategy, settingsToProps, propsToSettings, PROP_SCHEMA, type RunInfo } from '../vela/engine';
import { BUILTIN_STRATEGIES } from '../bt/strategies';
import { USER_TEMPLATE } from '../bt/compile';
import { DEFAULT_SETTINGS, mergeSettings, type BacktestSettings, type Bar, type Params, type ParamSpec, type SideStats, type Trade } from '../bt/types';
import { defaultParams, type StrategyDef } from '../bt/strategy';
import { tradesCsv, metricsCsv, equityCsv } from '../bt/csv';
import { parseCsvBars } from '../bt/data';
import { OBJECTIVES, countCombos, paramGrid, type OptimizeSpec } from '../bt/optimize';
import { drawChart, drawHeatmap, fmtNum, fmtDate, fmtDateTime } from './charts';
import type { WorkerReq } from './worker';

// ── state ────────────────────────────────────────────────────────────────────
const LS = 'vela-bt-v1';
interface AppState {
    symbol: string;
    tf: string;
    depth: number;
    source: string; // builtin:<id> | custom
    code: string;
    params: Record<string, Params>; // per strategy source key
    settings: BacktestSettings;
    tab: string;
    theme: 'dark' | 'light';
}
const load = (): AppState => {
    const base: AppState = { symbol: 'BTCUSDT', tf: '240', depth: 5000, source: 'builtin:ma-cross', code: USER_TEMPLATE, params: {}, settings: DEFAULT_SETTINGS, tab: 'loop', theme: 'dark' };
    try {
        const s = JSON.parse(localStorage.getItem(LS) ?? 'null');
        return s ? { ...base, ...s, settings: mergeSettings(DEFAULT_SETTINGS, s.settings) } : base;
    } catch {
        return base;
    }
};
const state = load();
const save = () => {
    try {
        localStorage.setItem(LS, JSON.stringify(state));
    } catch {
        /* ignore */
    }
};
let last: RunInfo | null = null;
let csvBars: Bar[] | null = null;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...kids: Array<Node | string | null | undefined | false>): HTMLElementTagNameMap[K] => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
        else if (k === 'class') el.className = String(v);
        else if (k === 'style') el.setAttribute('style', String(v));
        else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
        else el.setAttribute(k, String(v));
    }
    for (const c of kids) if (c != null && c !== false) el.append(c);
    return el;
};
const money = (v: number) => (Number.isFinite(v) ? (v < 0 ? '-' : '') + '$' + fmtNum(Math.abs(v)) : '—');
const pct = (v: number) => (Number.isFinite(v) ? v.toFixed(2) + '%' : '—');
const tone = (v: number) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
const status = (s: string) => ($('status').textContent = s);

document.documentElement.dataset.theme = state.theme;

// ── chart ────────────────────────────────────────────────────────────────────
const engine = new BacktestEngine();
const chart = new Vela('#chart', { symbol: state.symbol, timeframe: state.tf, bars: state.depth, theme: state.theme } as never);
chart.registerEngine('bt', engine);
chart.data.registerProvider('binance', new BinanceProvider());
let handle: ReturnType<typeof chart.addIndicator> | null = null;

const sourceText = () => (state.source === 'custom' ? state.code : state.source);
const currentDef = (): StrategyDef | null => {
    try {
        return resolveStrategy(sourceText());
    } catch {
        return null;
    }
};
const currentParams = (): Params => {
    const def = currentDef();
    return { ...(def ? defaultParams(def) : {}), ...(state.params[state.source] ?? {}) };
};

function runStrategy(): void {
    const def = currentDef();
    if (!def) {
        status('Strategy failed to compile — see Code tab');
        return;
    }
    handle?.remove();
    status('Running…');
    handle = chart.addIndicator(sourceText(), { language: 'bt', inputs: currentParams(), props: settingsToProps(state.settings) } as never);
    handle.on('error', ({ error }: { error: Error }) => {
        status('Error: ' + error.message);
        if (state.source === 'custom') renderCodeError(error.message);
    });
    renderForms();
}

engine.onResult((info) => {
    last = info;
    const m = info.result.metrics;
    status(`${info.result.trades.length} trades · ${info.bars.length} bars · ${fmtDate(m.startTime)} → ${fmtDate(m.endTime)}`);
    renderTab();
});

chart.on('symbol:facts' as never, (() => {
    const mt = chart.symbolFacts()?.mintick;
    if (mt && mt !== state.settings.mintick) {
        state.settings = { ...state.settings, mintick: mt };
        handle?.setProps({ mintick: mt });
        renderForms();
    }
}) as never);

chart.ready().then(() => runStrategy());

// ── top bar ──────────────────────────────────────────────────────────────────
const symList = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'LTCUSDT', 'DOTUSDT', 'TRXUSDT', 'NEARUSDT', 'SUIUSDT', 'PEPEUSDT'];
$('symbols').append(...symList.map((s) => h('option', { value: s })));
const symIn = $<HTMLInputElement>('symbol');
const tfSel = $<HTMLSelectElement>('tf');
const depthSel = $<HTMLSelectElement>('depth');
const stratSel = $<HTMLSelectElement>('strategy');
symIn.value = state.symbol;
tfSel.value = state.tf;
depthSel.value = String(state.depth);
stratSel.append(...BUILTIN_STRATEGIES.map((s) => h('option', { value: 'builtin:' + s.id }, s.name)), h('option', { value: 'custom' }, '✎ Custom (JS)'));
stratSel.value = state.source;

const setMarket = () => {
    state.symbol = symIn.value.trim().toUpperCase();
    state.tf = tfSel.value;
    state.depth = +depthSel.value;
    csvBars = null;
    save();
    status('Loading ' + state.symbol + '…');
    chart.setMarket({ symbol: state.symbol, timeframe: state.tf, bars: state.depth });
};
symIn.addEventListener('change', setMarket);
tfSel.addEventListener('change', () => {
    if (csvBars) chart.setMarket({ data: csvBars as never, timeframe: tfSel.value });
    else setMarket();
});
depthSel.addEventListener('change', setMarket);
stratSel.addEventListener('change', () => {
    state.source = stratSel.value;
    save();
    runStrategy();
    if (state.source === 'custom') switchTab('code');
});
$('run').addEventListener('click', runStrategy);
$('theme').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = state.theme;
    chart.setTheme(state.theme);
    save();
    renderTab();
});
$<HTMLInputElement>('csv').addEventListener('change', async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
        csvBars = parseCsvBars(await f.text());
        status(`Loaded ${csvBars.length} bars from ${f.name}`);
        chart.setMarket({ data: csvBars as never, timeframe: tfSel.value });
    } catch (err) {
        status('CSV error: ' + (err as Error).message);
    }
});

// Splitter
{
    const sp = $('splitter');
    sp.addEventListener('pointerdown', (e) => {
        sp.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => {
            const hpx = Math.max(120, Math.min(window.innerHeight - 160, window.innerHeight - ev.clientY));
            document.documentElement.style.setProperty('--tester-h', hpx + 'px');
            chart.resize();
        };
        sp.addEventListener('pointermove', move);
        sp.addEventListener('pointerup', () => sp.removeEventListener('pointermove', move), { once: true });
    });
    window.addEventListener('resize', () => {
        chart.resize();
        renderTab();
    });
}

// ── side forms ───────────────────────────────────────────────────────────────
function field(spec: { key: string; title: string; type: string; value: unknown; options?: readonly string[]; min?: number; max?: number; step?: number }, onChange: (v: number | boolean | string) => void): HTMLElement[] {
    let input: HTMLInputElement | HTMLSelectElement;
    if (spec.options) {
        input = h('select', {}, ...spec.options.map((o) => h('option', { value: o, selected: o === spec.value }, o)));
        input.addEventListener('change', () => onChange((input as HTMLSelectElement).value));
    } else if (spec.type === 'bool') {
        input = h('input', { type: 'checkbox', checked: !!spec.value });
        input.addEventListener('change', () => onChange((input as HTMLInputElement).checked));
    } else {
        input = h('input', { type: 'number', value: String(spec.value), min: spec.min, max: spec.max, step: spec.step ?? (spec.type === 'int' ? 1 : 'any') });
        input.addEventListener('change', () => onChange(spec.type === 'int' ? Math.round(+(input as HTMLInputElement).value) : +(input as HTMLInputElement).value));
    }
    return [h('span', {}, spec.title), input];
}

function renderForms(): void {
    const def = currentDef();
    const box = $('inputs');
    box.replaceChildren();
    if (def) {
        const p = currentParams();
        for (const s of def.params)
            box.append(
                ...field({ key: s.key, title: s.title ?? s.key, type: s.type, value: p[s.key], options: s.options, min: s.min, max: s.max, step: s.step }, (v) => {
                    state.params[state.source] = { ...(state.params[state.source] ?? {}), [s.key]: v };
                    save();
                    handle?.setInputs({ [s.key]: v });
                }),
            );
    }
    const pb = $('props');
    pb.replaceChildren();
    const props = settingsToProps(state.settings);
    let grp = '';
    for (const s of PROP_SCHEMA) {
        if (s.group !== grp) {
            grp = s.group ?? '';
            pb.append(h('div', { class: 'grp' }, grp));
        }
        pb.append(
            ...field({ key: s.key, title: s.title, type: s.type, value: props[s.key], options: s.options, min: s.min, max: s.max, step: s.step }, (v) => {
                state.settings = propsToSettings({ ...settingsToProps(state.settings), [s.key]: v }, state.settings);
                save();
                handle?.setProps({ [s.key]: v });
            }),
        );
    }
}
$('reset').addEventListener('click', () => {
    delete state.params[state.source];
    state.settings = DEFAULT_SETTINGS;
    save();
    runStrategy();
});

// ── tester tabs ──────────────────────────────────────────────────────────────
const TABS: Array<[string, string]> = [
    ['loop', '⟳ Backtest Loop'],
    ['overview', 'Overview'],
    ['performance', 'Performance Summary'],
    ['trades', 'List of Trades'],
    ['optimizer', 'Optimizer'],
    ['walkforward', 'Walk-Forward'],
    ['montecarlo', 'Monte Carlo'],
    ['code', 'Code'],
    ['leaderboard', 'Legacy Leaderboard'],
];
const tabsEl = $('tabs');
const body = $('tabbody');
function switchTab(id: string) {
    state.tab = id;
    save();
    renderTab();
}
function renderTabs() {
    tabsEl.replaceChildren(...TABS.map(([id, label]) => h('button', { class: state.tab === id ? 'on' : '', onclick: () => switchTab(id) }, label)));
}
const persistentTabs = new Map<string, HTMLElement>();
function renderTab(): void {
    renderTabs();
    const t = state.tab;
    // Tabs with long-running jobs keep their DOM between switches.
    if (['optimizer', 'walkforward', 'montecarlo', 'code', 'leaderboard', 'loop'].includes(t)) {
        let el = persistentTabs.get(t);
        if (!el || (el.dataset.key !== state.source && t !== 'loop')) {
            el = ({ optimizer: buildOptimizer, walkforward: buildWalkForward, montecarlo: buildMonteCarlo, code: buildCode, leaderboard: buildLeaderboard, loop: buildLoop } as Record<string, () => HTMLElement>)[t]();
            el.dataset.key = state.source;
            persistentTabs.set(t, el);
        }
        body.replaceChildren(el);
        el.dispatchEvent(new Event('shown'));
        return;
    }
    if (!last) {
        body.replaceChildren(h('div', { class: 'muted' }, 'Run a strategy to see results.'));
        return;
    }
    if (t === 'overview') renderOverview();
    else if (t === 'performance') renderPerformance();
    else if (t === 'trades') renderTrades();
}

function exportButtons(): HTMLElement {
    const dl = (name: string, text: string) => {
        const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    const base = () => `${last!.def.name.replace(/\W+/g, '_')}_${last!.symbol}_${last!.timeframe}`;
    return h(
        'div',
        { class: 'row' },
        h('button', { onclick: () => dl(base() + '_trades.csv', tradesCsv(last!.result)) }, '⇩ Trades CSV'),
        h('button', { onclick: () => dl(base() + '_metrics.csv', metricsCsv(last!.result.metrics)) }, '⇩ Metrics CSV'),
        h('button', { onclick: () => dl(base() + '_equity.csv', equityCsv(last!.result)) }, '⇩ Equity CSV'),
    );
}

function fig(k: string, v: string, cls = '', sub?: string) {
    return h('div', { class: 'fig' }, h('div', { class: 'k' }, k), h('div', { class: 'v ' + cls }, v), sub ? h('div', { class: 's' }, sub) : null);
}

function renderOverview(): void {
    const r = last!.result;
    const m = r.metrics;
    const figs = h(
        'div',
        { class: 'figs' },
        fig('Net profit', money(m.all.netProfit), tone(m.all.netProfit), pct(m.all.netProfitPct)),
        fig('Total closed trades', String(m.all.totalTrades), '', m.openTrades ? `${m.openTrades} open` : undefined),
        fig('Percent profitable', pct(m.all.percentProfitable), '', `${m.all.winners}/${m.all.totalTrades}`),
        fig('Profit factor', fmtNum(m.all.profitFactor, 3), tone(m.all.profitFactor - 1)),
        fig('Max drawdown', money(-m.maxDrawdown), 'neg', pct(m.maxDrawdownPct)),
        fig('Avg trade', money(m.all.avgTrade), tone(m.all.avgTrade), pct(m.all.avgTradePct)),
        fig('Avg # bars in trades', fmtNum(m.all.avgBars, 0)),
        fig('Sharpe', fmtNum(m.sharpe, 3)),
        fig('Sortino', fmtNum(m.sortino, 3)),
        fig('CAGR', pct(m.cagr), tone(m.cagr)),
        fig('Buy & hold', pct(m.buyHoldPct), tone(m.buyHoldPct)),
        fig('Open P&L', money(m.openPnl), tone(m.openPnl)),
    );
    const eq = h('canvas', { class: 'chart' });
    const tr = h('canvas', { class: 'chart small' });
    const showBH = h('input', { type: 'checkbox', checked: true });
    const draw = () => {
        const s = r.startBar;
        const e = r.endBar + 1;
        const x = r.times.subarray(s, e);
        drawChart(eq, {
            x,
            xFormat: fmtDate,
            yFormat: (v) => fmtNum(v, 0),
            lines: [
                { values: r.equity.subarray(s, e), color: '#2962ff', width: 2, label: 'Equity', fill: 'rgba(41,98,255,.08)', baseline: m.initialCapital },
                ...(showBH.checked ? [{ values: r.buyHold.subarray(s, e), color: '#8a93a6', dash: [4, 3], label: 'Buy & hold' }] : []),
                { values: Array.from(r.drawdown.subarray(s, e), (v) => m.initialCapital + v), color: 'rgba(239,83,80,.8)', width: 1, fill: 'rgba(239,83,80,.15)', baseline: m.initialCapital, label: 'Drawdown' },
            ],
        });
        const closed = r.trades.filter((t) => !t.open);
        drawChart(tr, { lines: [], bars: { values: closed.map((t) => t.pnl), up: '#26a69a', down: '#ef5350', label: 'P&L per trade' }, yFormat: (v) => fmtNum(v, 0) });
    };
    showBH.addEventListener('change', draw);
    const warn = r.warnings.length ? h('div', { class: 'err' }, r.warnings.slice(0, 5).join('\n')) : null;
    body.replaceChildren(figs, warn ?? '', eq, h('div', { class: 'row' }, h('label', {}, showBH, 'Buy & hold'), exportButtons()), tr);
    requestAnimationFrame(draw);
}

function renderPerformance(): void {
    const m = last!.result.metrics;
    type Row = [string, (s: SideStats) => string];
    const rows: Row[] = [
        ['Net profit', (s) => `${money(s.netProfit)}  ${pct(s.netProfitPct)}`],
        ['Gross profit', (s) => money(s.grossProfit)],
        ['Gross loss', (s) => money(-s.grossLoss)],
        ['Profit factor', (s) => fmtNum(s.profitFactor, 3)],
        ['Commission paid', (s) => money(s.commissionPaid)],
        ['Total closed trades', (s) => String(s.totalTrades)],
        ['Number winning trades', (s) => String(s.winners)],
        ['Number losing trades', (s) => String(s.losers)],
        ['Percent profitable', (s) => pct(s.percentProfitable)],
        ['Avg trade', (s) => `${money(s.avgTrade)}  ${pct(s.avgTradePct)}`],
        ['Avg winning trade', (s) => `${money(s.avgWin)}  ${pct(s.avgWinPct)}`],
        ['Avg losing trade', (s) => `${money(-s.avgLoss)}  ${pct(-s.avgLossPct)}`],
        ['Ratio avg win / avg loss', (s) => fmtNum(s.ratioAvgWinLoss, 3)],
        ['Largest winning trade', (s) => `${money(s.largestWin)}  ${pct(s.largestWinPct)}`],
        ['Largest losing trade', (s) => `${money(-s.largestLoss)}  ${pct(-s.largestLossPct)}`],
        ['Avg # bars in trades', (s) => fmtNum(s.avgBars, 1)],
        ['Avg # bars in winning trades', (s) => fmtNum(s.avgBarsWin, 1)],
        ['Avg # bars in losing trades', (s) => fmtNum(s.avgBarsLoss, 1)],
        ['Max consecutive wins', (s) => String(s.maxConsecWins)],
        ['Max consecutive losses', (s) => String(s.maxConsecLosses)],
        ['Expectancy', (s) => money(s.expectancy)],
    ];
    const t1 = h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Metric'), h('th', {}, 'All'), h('th', {}, 'Long'), h('th', {}, 'Short'))), h('tbody', {}, ...rows.map(([k, f]) => h('tr', {}, h('td', {}, k), h('td', {}, f(m.all)), h('td', {}, f(m.long)), h('td', {}, f(m.short))))));
    const acct: Array<[string, string]> = [
        ['Initial capital', money(m.initialCapital)],
        ['Final equity', money(m.finalEquity)],
        ['Open P&L', money(m.openPnl)],
        ['Max run-up', `${money(m.maxRunup)}  ${pct(m.maxRunupPct)}`],
        ['Max drawdown', `${money(-m.maxDrawdown)}  ${pct(-m.maxDrawdownPct)}`],
        ['Buy & hold return', `${money(m.buyHoldPnl)}  ${pct(m.buyHoldPct)}`],
        ['Strategy outperformance', money(m.outperformance)],
        ['Sharpe ratio (monthly)', fmtNum(m.sharpe, 3)],
        ['Sortino ratio (monthly)', fmtNum(m.sortino, 3)],
        ['CAGR', pct(m.cagr)],
        ['Calmar ratio', fmtNum(m.calmar, 3)],
        ['Recovery factor', fmtNum(m.recoveryFactor, 3)],
        ['Annualised volatility', pct(m.volatilityPct)],
        ['Time in market', pct(m.exposurePct)],
        ['Max contracts held', fmtNum(m.maxContractsHeld, 4)],
        ['Bars tested', String(m.bars)],
        ['Period', `${fmtDate(m.startTime)} → ${fmtDate(m.endTime)}`],
    ];
    const t2 = h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Account'), h('th', {}, 'Value'))), h('tbody', {}, ...acct.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v)))));
    body.replaceChildren(h('div', { class: 'grid2' }, t1, t2), exportButtons());
}

function renderTrades(): void {
    const r = last!.result;
    let sortKey: keyof Trade | 'n' = 'n';
    let dir = -1;
    const cols: Array<[string, keyof Trade | 'n', (t: Trade, i: number) => string | Node]> = [
        ['#', 'n', (_t, i) => String(i + 1)],
        ['Side', 'side', (t) => h('span', { class: t.side === 'long' ? 'pos' : 'neg' }, t.side + (t.open ? ' (open)' : ''))],
        ['Entry', 'entryTime', (t) => `${fmtDateTime(t.entryTime)}  ${t.entryComment ?? t.entryId}`],
        ['Entry price', 'entryPrice', (t) => fmtNum(t.entryPrice, 4)],
        ['Exit', 'exitTime', (t) => (t.exitTime ? `${fmtDateTime(t.exitTime)}  ${t.open ? '' : (t.exitComment ?? t.exitId ?? '')}` : '')],
        ['Exit price', 'exitPrice', (t) => (t.exitPrice != null ? fmtNum(t.exitPrice, 4) : '')],
        ['Qty', 'qty', (t) => fmtNum(t.qty, 4)],
        ['P&L', 'pnl', (t) => h('span', { class: tone(t.pnl) }, `${money(t.pnl)}  ${pct(t.pnlPct)}`)],
        ['Run-up', 'maxRunup', (t) => money(t.maxRunup)],
        ['Drawdown', 'maxDrawdown', (t) => money(-t.maxDrawdown)],
        ['Bars', 'bars', (t) => String(t.bars)],
        ['Cum. P&L', 'cumPnl', (t) => (t.cumPnl != null ? money(t.cumPnl) : '')],
    ];
    const table = h('table');
    const draw = () => {
        const idx = r.trades.map((t, i) => ({ t, i }));
        if (sortKey !== 'n') idx.sort((a, b) => ((a.t[sortKey as keyof Trade] as number) - (b.t[sortKey as keyof Trade] as number)) * dir);
        else if (dir < 0) idx.reverse();
        table.replaceChildren(
            h('thead', {}, h('tr', {}, ...cols.map(([label, key]) => h('th', { onclick: () => ((dir = sortKey === key ? -dir : -1), (sortKey = key), draw()) }, label + (sortKey === key ? (dir < 0 ? ' ▾' : ' ▴') : ''))))),
            h(
                'tbody',
                {},
                ...idx.slice(0, 2000).map(({ t, i }) =>
                    h(
                        'tr',
                        {
                            class: 'click',
                            onclick: () => {
                                const pad = Math.max(20, t.bars) * (r.times[1] - r.times[0]);
                                chart.setVisibleRange({ from: t.entryTime - pad, to: (t.exitTime ?? t.entryTime) + pad });
                            },
                        },
                        ...cols.map(([, , f]) => h('td', {}, f(t, i))),
                    ),
                ),
            ),
        );
    };
    draw();
    body.replaceChildren(h('div', { class: 'row muted' }, `${r.trades.length} trades · click a row to jump to it on the chart`, exportButtons()), table);
}

// ── worker jobs ──────────────────────────────────────────────────────────────
let worker: Worker | null = null;
function job<T>(req: WorkerReq, onProgress: (done: number, total: number, best?: { params: Params; value: number }) => void): { promise: Promise<T>; cancel: () => void } {
    worker?.terminate();
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker = w;
    const promise = new Promise<T>((res, rej) => {
        w.onmessage = (ev) => {
            const m = ev.data;
            if (m.type === 'progress') onProgress(m.done, m.total, m.best);
            else if (m.type === 'done') {
                res(m as T);
                w.terminate();
            } else if (m.type === 'error') {
                rej(new Error(m.message));
                w.terminate();
            }
        };
        w.onerror = (e) => rej(new Error(e.message));
    });
    w.postMessage(req);
    return { promise, cancel: () => w.postMessage({ kind: 'cancel' }) };
}
const barsForJobs = (): Bar[] => (last?.bars ?? []).map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 }));
const jobSettings = (): Partial<BacktestSettings> => ({ ...state.settings });

interface ParamRangeUI {
    spec: ParamSpec;
    on: HTMLInputElement;
    min?: HTMLInputElement;
    max?: HTMLInputElement;
    step?: HTMLInputElement;
}
function paramRangeEditor(def: StrategyDef, onChange: () => void): { el: HTMLElement; read: () => Pick<OptimizeSpec, 'keys' | 'ranges'> } {
    const ui: ParamRangeUI[] = [];
    const table = h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Optimise'), h('th', {}, 'Param'), h('th', {}, 'From'), h('th', {}, 'To'), h('th', {}, 'Step'), h('th', {}, 'Values'))));
    const tb = h('tbody');
    table.append(tb);
    def.params.forEach((s, i) => {
        const numeric = s.type === 'int' || s.type === 'float';
        const on = h('input', { type: 'checkbox', checked: !s.fixed && i < 3 && numeric });
        const r: ParamRangeUI = { spec: s, on };
        if (numeric) {
            r.min = h('input', { type: 'number', value: String(s.min ?? s.default), style: 'width:70px' });
            r.max = h('input', { type: 'number', value: String(s.max ?? s.default), style: 'width:70px' });
            r.step = h('input', { type: 'number', value: String(s.step ?? 1), style: 'width:60px' });
        }
        const count = h('td', { class: 'muted' });
        const upd = () => {
            count.textContent = String(paramGrid({ ...s, fixed: false, min: r.min ? +r.min.value : s.min, max: r.max ? +r.max.value : s.max, step: r.step ? +r.step.value : s.step }, 50).length);
            onChange();
        };
        [on, r.min, r.max, r.step].forEach((x) => x?.addEventListener('input', upd));
        tb.append(h('tr', {}, h('td', {}, on), h('td', {}, s.title ?? s.key), h('td', {}, r.min ?? ''), h('td', {}, r.max ?? ''), h('td', {}, r.step ?? ''), count));
        ui.push(r);
        upd();
    });
    return {
        el: table,
        read: () => ({
            keys: ui.filter((u) => u.on.checked).map((u) => u.spec.key),
            ranges: Object.fromEntries(ui.filter((u) => u.on.checked && u.min).map((u) => [u.spec.key, { min: +u.min!.value, max: +u.max!.value, step: +u.step!.value }])),
        }),
    };
}

function applyParams(p: Params): void {
    state.params[state.source] = { ...p };
    save();
    runStrategy();
}

interface OptRow {
    params: Params;
    value: number;
    m: { net: number; netPct: number; trades: number; winRate: number; pf: number; dd: number; sharpe: number; sortino: number; cagr: number; avgTrade: number };
}

function buildOptimizer(): HTMLElement {
    const def = currentDef();
    const root = h('div');
    if (!def) return h('div', { class: 'err' }, 'Strategy does not compile.');
    const objSel = h('select', {}, ...OBJECTIVES.map((o) => h('option', { value: o }, o === 'score' ? 'Robust score (return/DD × √PF)' : o)));
    const maxRuns = h('input', { type: 'number', value: '1500', style: 'width:80px' });
    const minTrades = h('input', { type: 'number', value: '20', style: 'width:60px' });
    const combos = h('span', { class: 'muted' });
    let editor: ReturnType<typeof paramRangeEditor>;
    const updCombos = () => editor && (combos.textContent = `${countCombos(def, { ...editor.read(), objective: 'score' })} combinations`);
    editor = paramRangeEditor(def, updCombos);
    updCombos();
    const bar = h('div', { class: 'progress' }, h('div'));
    const runBtn = h('button', { class: 'primary' }, 'Run optimisation');
    const stopBtn = h('button', { disabled: true }, 'Stop');
    const info = h('span', { class: 'muted' });
    const results = h('div');
    const heat = h('canvas', { class: 'chart', style: 'height:260px' });
    let cancel = () => {};
    runBtn.addEventListener('click', async () => {
        const bars = barsForJobs();
        if (!bars.length) return;
        const spec: OptimizeSpec = { ...editor.read(), objective: objSel.value as OptimizeSpec['objective'], maxRuns: +maxRuns.value, minTrades: +minTrades.value, base: currentParams(), settings: jobSettings() };
        runBtn.disabled = true;
        stopBtn.disabled = false;
        const t0 = performance.now();
        const j = job<{ rows: OptRow[] }>({ kind: 'optimize', source: sourceText(), bars, spec }, (d, t, best) => {
            (bar.firstChild as HTMLElement).style.width = `${(100 * d) / Math.max(1, t)}%`;
            info.textContent = `${d}/${t}` + (best ? ` · best ${fmtNum(best.value, 3)} @ ${JSON.stringify(best.params)}` : '');
        });
        cancel = j.cancel;
        try {
            const { rows } = await j.promise;
            info.textContent = `${rows.length} runs in ${((performance.now() - t0) / 1000).toFixed(1)}s`;
            showResults(rows, spec);
        } catch (e) {
            info.textContent = 'Error: ' + (e as Error).message;
        }
        runBtn.disabled = false;
        stopBtn.disabled = true;
    });
    stopBtn.addEventListener('click', () => cancel());
    const showResults = (rows: OptRow[], spec: OptimizeSpec) => {
        const keys = spec.keys;
        const tb = h('tbody');
        for (const r of rows.slice(0, 200))
            tb.append(
                h(
                    'tr',
                    {},
                    h('td', {}, h('button', { onclick: () => applyParams(r.params) }, 'Apply')),
                    ...keys.map((k) => h('td', {}, String(r.params[k]))),
                    h('td', {}, fmtNum(r.value, 3)),
                    h('td', { class: tone(r.m.net) }, pct(r.m.netPct)),
                    h('td', {}, String(r.m.trades)),
                    h('td', {}, pct(r.m.winRate)),
                    h('td', {}, fmtNum(r.m.pf, 2)),
                    h('td', { class: 'neg' }, pct(r.m.dd)),
                    h('td', {}, fmtNum(r.m.sharpe, 2)),
                    h('td', {}, pct(r.m.cagr)),
                ),
            );
        results.replaceChildren(
            h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), ...keys.map((k) => h('th', {}, k)), ...['Objective', 'Net %', 'Trades', 'Win %', 'PF', 'Max DD', 'Sharpe', 'CAGR'].map((x) => h('th', {}, x)))), tb),
        );
        const num = keys.filter((k) => typeof rows[0]?.params[k] === 'number');
        if (num.length >= 2) {
            const [kx, ky] = num;
            const xs = [...new Set(rows.map((r) => r.params[kx] as number))].sort((a, b) => a - b);
            const ys = [...new Set(rows.map((r) => r.params[ky] as number))].sort((a, b) => a - b);
            const z = ys.map(() => xs.map(() => NaN));
            for (const r of rows) {
                const xi = xs.indexOf(r.params[kx] as number);
                const yi = ys.indexOf(r.params[ky] as number);
                if (!(z[yi][xi] >= r.value)) z[yi][xi] = r.value; // best over the other dims
            }
            heat.style.display = '';
            requestAnimationFrame(() => drawHeatmap(heat, xs, ys, z, kx, ky));
        } else heat.style.display = 'none';
    };
    root.append(
        h('div', { class: 'row' }, h('label', {}, 'Objective', objSel), h('label', {}, 'Max runs', maxRuns), h('label', {}, 'Min trades', minTrades), combos, runBtn, stopBtn, bar, info),
        h('div', { class: 'grid2' }, editor.el, heat),
        h('div', { class: 'muted', style: 'margin:6px 0' }, 'Runs on the chart’s loaded bars with the current Properties. Heatmap = best objective for each pair of the first two numeric params. More combos than “max runs” are random-sampled.'),
        results,
    );
    return root;
}

function buildWalkForward(): HTMLElement {
    const def = currentDef();
    if (!def) return h('div', { class: 'err' }, 'Strategy does not compile.');
    const editor = paramRangeEditor(def, () => {});
    const windows = h('input', { type: 'number', value: '5', style: 'width:60px' });
    const ratio = h('input', { type: 'number', value: '0.6', step: '0.05', style: 'width:60px' });
    const anchored = h('input', { type: 'checkbox' });
    const maxRuns = h('input', { type: 'number', value: '200', style: 'width:70px' });
    const objSel = h('select', {}, ...OBJECTIVES.map((o) => h('option', { value: o }, o)));
    const bar = h('div', { class: 'progress' }, h('div'));
    const runBtn = h('button', { class: 'primary' }, 'Run walk-forward');
    const out = h('div');
    runBtn.addEventListener('click', async () => {
        const bars = barsForJobs();
        runBtn.disabled = true;
        const spec = { ...editor.read(), objective: objSel.value as OptimizeSpec['objective'], maxRuns: +maxRuns.value, base: currentParams(), settings: jobSettings(), windows: +windows.value, trainRatio: +ratio.value, anchored: anchored.checked };
        const j = job<{ wf: { windows: Array<{ best: Params; inSample: OptRow['m']; outSample: OptRow['m']; from: number; to: number }>; oosNetProfitPct: number; oosWinRate: number; oosProfitFactor: number; efficiency: number; oosTrades: Trade[] } }>(
            { kind: 'walkforward', source: sourceText(), bars, spec },
            (d, t) => ((bar.firstChild as HTMLElement).style.width = `${(100 * d) / t}%`),
        );
        try {
            const { wf } = await j.promise;
            const eq: number[] = [0];
            for (const t of wf.oosTrades) eq.push(eq[eq.length - 1] + t.pnlPct);
            const cv = h('canvas', { class: 'chart small' });
            out.replaceChildren(
                h(
                    'div',
                    { class: 'figs' },
                    fig('OOS net (sum of windows)', pct(wf.oosNetProfitPct), tone(wf.oosNetProfitPct)),
                    fig('OOS trades', String(wf.oosTrades.length)),
                    fig('OOS win rate', pct(wf.oosWinRate)),
                    fig('OOS profit factor', fmtNum(wf.oosProfitFactor, 2)),
                    fig('WF efficiency', fmtNum(wf.efficiency, 2), wf.efficiency >= 0.5 ? 'pos' : 'neg', '≥ 0.5 = robust'),
                    fig('Profitable windows', `${wf.windows.filter((w) => w.outSample.net > 0).length}/${wf.windows.length}`),
                ),
                cv,
                h(
                    'table',
                    {},
                    h('thead', {}, h('tr', {}, ...['Window', 'Test period', 'Best params', 'IS net %', 'IS PF', 'OOS net %', 'OOS trades', 'OOS PF', 'OOS DD', ''].map((x) => h('th', {}, x)))),
                    h(
                        'tbody',
                        {},
                        ...wf.windows.map((w, i) =>
                            h(
                                'tr',
                                {},
                                h('td', {}, String(i + 1)),
                                h('td', {}, `${fmtDate(w.from)} → ${fmtDate(w.to)}`),
                                h('td', { style: 'text-align:left' }, spec.keys.map((k) => `${k}=${w.best[k]}`).join(' ')),
                                h('td', { class: tone(w.inSample.net) }, pct(w.inSample.netPct)),
                                h('td', {}, fmtNum(w.inSample.pf, 2)),
                                h('td', { class: tone(w.outSample.net) }, pct(w.outSample.netPct)),
                                h('td', {}, String(w.outSample.trades)),
                                h('td', {}, fmtNum(w.outSample.pf, 2)),
                                h('td', { class: 'neg' }, pct(w.outSample.dd)),
                                h('td', {}, h('button', { onclick: () => applyParams(w.best) }, 'Apply')),
                            ),
                        ),
                    ),
                ),
            );
            requestAnimationFrame(() => drawChart(cv, { lines: [{ values: eq, color: '#2962ff', width: 2, label: 'Stitched OOS cumulative % (per trade)' }], zeroLine: true, yFormat: (v) => v.toFixed(0) + '%' }));
        } catch (e) {
            out.replaceChildren(h('div', { class: 'err' }, (e as Error).message));
        }
        runBtn.disabled = false;
    });
    return h(
        'div',
        {},
        h('div', { class: 'row' }, h('label', {}, 'Windows', windows), h('label', {}, 'Train ratio', ratio), h('label', {}, anchored, 'Anchored'), h('label', {}, 'Objective', objSel), h('label', {}, 'Runs / window', maxRuns), runBtn, bar),
        h('div', { class: 'grid2' }, editor.el, h('div', { class: 'muted' }, 'Optimise on the train slice, trade the next unseen slice with the winner, slide forward. Out-of-sample results are what you can expect live; in-sample results are not.')),
        out,
    );
}

function buildMonteCarlo(): HTMLElement {
    const runs = h('input', { type: 'number', value: '1000', style: 'width:80px' });
    const method = h('select', {}, h('option', { value: 'bootstrap' }, 'Bootstrap (resample with replacement)'), h('option', { value: 'shuffle' }, 'Shuffle trade order'));
    const runBtn = h('button', { class: 'primary' }, 'Run Monte Carlo');
    const out = h('div');
    runBtn.addEventListener('click', async () => {
        runBtn.disabled = true;
        const j = job<{ mc: import('../bt/montecarlo').MonteCarloResult; trades: number }>({ kind: 'montecarlo', source: sourceText(), bars: barsForJobs(), params: currentParams(), settings: jobSettings(), runs: +runs.value, method: method.value as 'bootstrap' }, () => {});
        try {
            const { mc, trades } = await j.promise;
            const cv = h('canvas', { class: 'chart', style: 'height:260px' });
            const q = (o: Record<string, number>) => `${o.p5.toFixed(1)} / ${o.p50.toFixed(1)} / ${o.p95.toFixed(1)}`;
            out.replaceChildren(
                h(
                    'div',
                    { class: 'figs' },
                    fig('Trades sampled', String(trades)),
                    fig('Return % (5th / median / 95th)', q(mc.finalReturnPct)),
                    fig('Max DD % (5th / median / 95th)', q(mc.maxDrawdownPct)),
                    fig('Probability of profit', pct(mc.probProfit), tone(mc.probProfit - 50)),
                    fig('Probability of −50% ruin', pct(mc.probRuin), mc.probRuin > 5 ? 'neg' : ''),
                ),
                cv,
            );
            requestAnimationFrame(() =>
                drawChart(cv, {
                    zeroLine: true,
                    yFormat: (v) => v.toFixed(0) + '%',
                    lines: [
                        ...mc.samples.slice(0, 25).map((s) => ({ values: s, color: 'rgba(138,147,166,.18)', width: 1 })),
                        { values: mc.bands.p95, color: '#26a69a', width: 2, label: '95th pct' },
                        { values: mc.bands.p50, color: '#2962ff', width: 2, label: 'Median' },
                        { values: mc.bands.p5, color: '#ef5350', width: 2, label: '5th pct' },
                    ],
                }),
            );
        } catch (e) {
            out.replaceChildren(h('div', { class: 'err' }, (e as Error).message));
        }
        runBtn.disabled = false;
    });
    return h('div', {}, h('div', { class: 'row' }, h('label', {}, 'Simulations', runs), method, runBtn), out);
}

let codeErr: HTMLElement | null = null;
function renderCodeError(msg: string) {
    if (codeErr) codeErr.textContent = msg;
}
function buildCode(): HTMLElement {
    const ta = h('textarea', { class: 'code', spellcheck: false, value: state.code });
    ta.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
            e.preventDefault();
            ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
        }
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') compile();
    });
    codeErr = h('div', { class: 'err' });
    const compile = () => {
        state.code = ta.value;
        try {
            resolveStrategy(state.code);
            codeErr!.textContent = '';
            state.source = 'custom';
            stratSel.value = 'custom';
            delete state.params.custom;
            save();
            runStrategy();
            persistentTabs.delete('optimizer');
            persistentTabs.delete('walkforward');
        } catch (e) {
            codeErr!.textContent = (e as Error).message;
        }
    };
    const fromBuiltin = h('select', {}, h('option', { value: '' }, 'Load template…'), h('option', { value: 'template' }, 'EMA cross + RSI (starter)'));
    fromBuiltin.addEventListener('change', () => {
        if (fromBuiltin.value === 'template') ta.value = USER_TEMPLATE;
        fromBuiltin.value = '';
    });
    return h('div', {}, h('div', { class: 'row' }, h('button', { class: 'primary', onclick: compile }, 'Compile & run  (⌘/Ctrl+Enter)'), fromBuiltin, h('span', { class: 'muted' }, 'Plain JavaScript; runs in your browser.')), ta, codeErr);
}

interface LbEntry {
    id: string;
    strategyId: string;
    strategyName: string;
    symbol: string;
    timeframe: string;
    params: Params;
    risk: { stopLossPct?: number; takeProfitPct?: number; trailingStopPct?: number };
    score: number;
    is: { netPct: number; trades: number; pf: number; maxDDPct: number };
    oos: { netPct: number; trades: number; winRate: number; pf: number; maxDDPct: number; sharpe: number; cagr: number; buyHoldPct: number };
    full: { netPct: number; trades: number; maxDDPct: number };
    verified?: { pass: boolean; wfEfficiency: number; wfOosPct: number; wfWinWindows: number; wfWindows: number; mcP5: number; mcProbProfit: number; stability: number };
}
function buildLeaderboard(): HTMLElement {
    const root = h('div');
    const head = h('div', { class: 'row' });
    const tbl = h('div');
    const onlyVerified = h('input', { type: 'checkbox' });
    let data: { updatedAt: string; evaluations: number; verifiedCount: number; entries: LbEntry[]; costs: { commissionPct: number; slippageTicks: number } } | null = null;
    const draw = () => {
        if (!data) return;
        const rows = data.entries.filter((e) => !onlyVerified.checked || e.verified?.pass);
        head.replaceChildren(
            h('span', {}, `${data.evaluations.toLocaleString()} strategies evaluated · ${data.verifiedCount} verified · updated ${new Date(data.updatedAt).toLocaleTimeString()}`),
            h('label', {}, onlyVerified, 'Verified only'),
            h('span', { class: 'muted' }, `costs: ${data.costs.commissionPct}% + ${data.costs.slippageTicks} ticks, conservative fills, 70/30 IS/OOS split`),
        );
        tbl.replaceChildren(
            h(
                'table',
                {},
                h('thead', {}, h('tr', {}, ...['', 'Strategy', 'Market', 'Params', 'Score', 'OOS net', 'OOS trades', 'OOS win', 'OOS PF', 'OOS DD', 'OOS B&H', 'IS net', 'WF', 'MC p5', 'Stab.'].map((x) => h('th', {}, x)))),
                h(
                    'tbody',
                    {},
                    ...rows.slice(0, 150).map((e) =>
                        h(
                            'tr',
                            {},
                            h('td', {}, h('button', { onclick: () => loadEntry(e) }, 'Load'), cli.tv ? h('button', { title: 'Open this market in TradingView Desktop', onclick: () => openInTv(e.symbol, e.timeframe) }, 'TV') : ''),
                            h('td', {}, e.strategyName, ' ', e.verified?.pass ? h('span', { class: 'badge ok' }, '✓ verified') : e.verified ? h('span', { class: 'badge' }, 'audited') : ''),
                            h('td', {}, `${e.symbol} ${e.timeframe}`),
                            h('td', { style: 'text-align:left;max-width:280px;overflow:hidden;text-overflow:ellipsis', title: JSON.stringify({ ...e.params, ...e.risk }) }, Object.entries({ ...e.params, ...e.risk }).map(([k, v]) => `${k}=${v}`).join(' ')),
                            h('td', {}, fmtNum(e.score, 2)),
                            h('td', { class: tone(e.oos.netPct) }, pct(e.oos.netPct)),
                            h('td', {}, String(e.oos.trades)),
                            h('td', {}, pct(e.oos.winRate)),
                            h('td', {}, fmtNum(e.oos.pf, 2)),
                            h('td', { class: 'neg' }, pct(e.oos.maxDDPct)),
                            h('td', { class: tone(e.oos.buyHoldPct) }, pct(e.oos.buyHoldPct)),
                            h('td', { class: tone(e.is.netPct) }, pct(e.is.netPct)),
                            h('td', {}, e.verified ? `${e.verified.wfWinWindows}/${e.verified.wfWindows} · ${pct(e.verified.wfOosPct)}` : '…'),
                            h('td', {}, e.verified ? pct(e.verified.mcP5) : '…'),
                            h('td', {}, e.verified ? fmtNum(e.verified.stability, 2) : '…'),
                        ),
                    ),
                ),
            ),
        );
    };
    onlyVerified.addEventListener('change', draw);
    const refresh = async () => {
        try {
            const r = await fetch('/leaderboard.json?t=' + Date.now());
            if (!r.ok) throw new Error(String(r.status));
            data = await r.json();
            draw();
        } catch {
            head.replaceChildren(h('span', { class: 'muted' }, 'No leaderboard yet — start the search with `vela-lab start` (or `npm run search`).'));
        }
    };
    let timer = 0;
    root.addEventListener('shown', () => {
        refresh();
        clearInterval(timer);
        timer = window.setInterval(() => (state.tab === 'leaderboard' ? refresh() : clearInterval(timer)), 20000);
    });
    root.append(head, tbl);
    return root;
}


// ── Backtest Loop (local idea search → LuxAlgo Vela Quant /loop) ─────────────
interface LoopView {
    status: string;
    running: boolean;
    attempts: number;
    found: number;
    wanted: number;
    best: string | null;
    meets: [number, number] | null;
    description: string | null;
    criteria: Array<{ name: string; op: string; target: string; is: string; isMet: boolean; oos: string; oosMet: boolean }>;
    usage: string | null;
    timeLeft: string | null;
    url: string;
}
interface LoopRoundUI {
    n: number;
    seed: { name: string; symbol: string; timeframe: string; oosNetPct: number; oosPf: number; oosDDPct: number; source: string } | null;
    startedAt: string;
    endedAt?: string;
    vela: LoopView | null;
    passed: boolean;
}
interface LoopStateUI {
    status: string;
    message: string;
    round: number;
    config: Record<string, number | string | boolean>;
    local: { tested: number; isPass: number; oosPass: number; audited: number; found: number; elapsedSec: number } | null;
    rounds: LoopRoundUI[];
    winner: (LoopRoundUI & { chatUrl: string }) | null;
    updatedAt: string;
}
const GOALS: Array<[string, string, 'text' | 'number' | 'bool']> = [
    ['symbol', 'Market (Vela)', 'text'],
    ['timeframe', 'Timeframe', 'text'],
    ['minNetPct', 'Net profit ≥ % (IS)', 'number'],
    ['minNetOosPct', 'Net profit ≥ % (OOS)', 'number'],
    ['minPf', 'Profit factor ≥ (IS)', 'number'],
    ['minPfOos', 'Profit factor ≥ (OOS)', 'number'],
    ['maxDdPct', 'Max drawdown ≤ % (IS)', 'number'],
    ['maxDdOosPct', 'Max drawdown ≤ % (OOS)', 'number'],
    ['minTrades', 'Closed trades ≥ (IS)', 'number'],
    ['minTradesOos', 'Closed trades ≥ (OOS)', 'number'],
    ['maxPbo', 'Overfitting PBO ≤ %', 'number'],
    ['commissionPct', 'Commission % / side', 'number'],
    ['slippageTicks', 'Slippage ticks', 'number'],
    ['maxRounds', 'Max Vela rounds', 'number'],
    ['localMinutes', 'Local search min / round', 'number'],
    ['purgedCv', 'Purged cross-validation', 'bool'],
];
function loadLoopSeed(source: string): void {
    state.code = source;
    state.source = 'custom';
    stratSel.value = 'custom';
    delete state.params.custom;
    persistentTabs.delete('code');
    persistentTabs.delete('optimizer');
    persistentTabs.delete('walkforward');
    state.tab = 'overview';
    save();
    runStrategy();
}
function buildLoop(): HTMLElement {
    const root = h('div', { class: 'loop' });
    const conn = h('div', { class: 'row' });
    const form = h('div', { class: 'form loopgoals' });
    const inputs = new Map<string, HTMLInputElement>();
    const ctl = h('div', { class: 'row' });
    const statusEl = h('div', { class: 'loopstatus' });
    const winnerEl = h('div');
    const roundsEl = h('div');
    let cfgLoaded = false;
    const post = (path: string, body?: unknown) =>
        fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
    const startBtn = h('button', {
        class: 'primary',
        onclick: async () => {
            const body: Record<string, unknown> = {};
            for (const [k, , t] of GOALS) {
                const el = inputs.get(k)!;
                body[k] = t === 'bool' ? el.checked : t === 'number' ? Number(el.value) : el.value.trim().toUpperCase();
            }
            const r = await post('/api/loop/start', body);
            statusEl.textContent = r.ok ? 'Starting…' : 'Could not start: ' + (r.error ?? 'error');
            refresh();
        },
    }, '▶ Start loop');
    const stopBtn = h('button', { onclick: async () => (await post('/api/loop/stop'), refresh()) }, '■ Stop');
    ctl.append(startBtn, stopBtn, h('span', { class: 'muted' }, 'Invents new strategies locally, then LuxAlgo Vela Quant /loop backtests and iterates on each one in your browser. Stops by itself when one meets every goal.'));
    for (const [k, label, t] of GOALS) {
        const el = h('input', { type: t === 'bool' ? 'checkbox' : t, step: 'any', size: 10 }) as HTMLInputElement;
        inputs.set(k, el);
        form.append(h('label', {}, label), el);
    }
    const crit = (v: LoopView) =>
        h(
            'table',
            {},
            h('thead', {}, h('tr', {}, ...['Criterion', 'Goal', 'In sample', '', 'Out of sample', ''].map((x) => h('th', {}, x)))),
            h('tbody', {}, ...v.criteria.map((c) => h('tr', {}, h('td', {}, c.name), h('td', {}, `${c.op} ${c.target}`), h('td', {}, c.is), h('td', { class: c.isMet ? 'pos' : 'neg' }, c.isMet ? '✓' : '✗'), h('td', {}, c.oos), h('td', { class: c.oosMet ? 'pos' : 'neg' }, c.oosMet ? '✓' : '✗')))),
        );
    const refresh = async () => {
        let s: any;
        try {
            s = await fetch('/api/status?t=' + Date.now()).then((r) => (r.ok ? r.json() : Promise.reject()));
        } catch {
            conn.replaceChildren(h('span', { class: 'muted' }, 'The Backtest Loop needs the vela-lab app: run `vela-lab start` (or `npm run build && node bin/vela-lab.mjs start`).'));
            return;
        }
        const v = s.vela ?? {};
        conn.replaceChildren(
            h('span', { class: 'pill ' + (v.connected && v.signedIn ? 'on' : 'off') }, !v.enabled ? '○ Vela not set up' : !v.connected ? '○ Vela window closed' : v.signedIn ? '● LuxAlgo Vela connected' : '◌ Vela open — sign in'),
            v.connected && v.signedIn ? '' : h('button', { onclick: async () => (await post('/api/vela/open'), setTimeout(refresh, 2500)) }, 'Open Vela in browser'),
            h('span', { class: 'muted' }, v.enabled ? 'Separate browser profile; sign in to vela.luxalgo.com once.' : 'Without Vela the loop stops at the first locally verified strategy.'),
        );
        if (!cfgLoaded) {
            const c = await fetch('/api/loop/config').then((r) => r.json()).catch(() => ({}));
            for (const [k, , t] of GOALS) {
                const el = inputs.get(k)!;
                if (t === 'bool') el.checked = !!c[k];
                else el.value = String(c[k] ?? '');
            }
            cfgLoaded = true;
        }
        const l: LoopStateUI | null = s.loop;
        startBtn.disabled = !!s.loopRunning;
        stopBtn.disabled = !s.loopRunning;
        if (!l) {
            statusEl.textContent = 'Not started yet. Set your goals and press Start.';
            return;
        }
        const tag = s.loopRunning ? '● Running' : l.status === 'found' ? '✓ Found' : l.status === 'error' ? '✗ Error' : '■ ' + l.status;
        statusEl.replaceChildren(
            h('b', { class: l.status === 'found' ? 'pos' : l.status === 'error' ? 'neg' : '' }, tag),
            ` · round ${l.round || 0} · ${l.message}`,
            l.local ? h('div', { class: 'muted' }, `Local idea search: ${l.local.tested.toLocaleString()} new strategies tested · ${l.local.oosPass} passed out-of-sample · ${l.local.audited} audited`) : '',
        );
        const w = l.winner;
        winnerEl.replaceChildren(
            w
                ? h(
                      'div',
                      { class: 'card win' },
                      h('h3', {}, '✓ ', w.vela?.best ?? w.seed?.name ?? 'Strategy found'),
                      w.vela?.description ? h('p', {}, w.vela.description) : '',
                      w.vela ? crit(w.vela) : '',
                      h('div', { class: 'row' }, w.chatUrl ? h('a', { href: w.chatUrl, target: '_blank', rel: 'noopener' }, 'Open in Vela ↗') : '', w.seed ? h('button', { onclick: () => loadLoopSeed(w.seed!.source) }, 'Load local seed on chart') : ''),
                  )
                : '',
        );
        roundsEl.replaceChildren(
            h(
                'table',
                {},
                h('thead', {}, h('tr', {}, ...['#', 'Local idea (new strategy)', 'Local OOS', 'Vela loop', 'Vela best', 'Criteria', 'Attempts', 'Result', ''].map((x) => h('th', {}, x)))),
                h(
                    'tbody',
                    {},
                    ...[...l.rounds].reverse().map((r) =>
                        h(
                            'tr',
                            {},
                            h('td', {}, String(r.n)),
                            h('td', { style: 'text-align:left;max-width:360px', title: r.seed?.name ?? '' }, r.seed?.name ?? h('span', { class: 'muted' }, 'none — Vela from scratch')),
                            h('td', {}, r.seed ? `${pct(r.seed.oosNetPct)} · PF ${fmtNum(r.seed.oosPf, 2)} · DD ${pct(r.seed.oosDDPct)}` : '—'),
                            h('td', {}, r.vela ? `${r.vela.status}${r.vela.timeLeft ? ' · ' + r.vela.timeLeft + ' left' : ''}` : r.endedAt ? '—' : 'starting…'),
                            h('td', { style: 'text-align:left' }, r.vela?.best ?? '—'),
                            h('td', {}, r.vela?.meets ? `${r.vela.meets[0]}/${r.vela.meets[1]}` : '—'),
                            h('td', {}, r.vela ? String(r.vela.attempts) : '—'),
                            h('td', { class: r.passed ? 'pos' : r.endedAt ? 'neg' : '' }, r.passed ? '✓ passed' : r.endedAt ? '✗' : '…'),
                            h('td', {}, r.vela?.url ? h('a', { href: r.vela.url, target: '_blank', rel: 'noopener' }, 'Vela ↗') : '', r.seed ? h('button', { onclick: () => loadLoopSeed(r.seed!.source) }, 'Chart') : ''),
                        ),
                    ),
                ),
            ),
        );
    };
    let timer = 0;
    root.addEventListener('shown', () => {
        refresh();
        clearInterval(timer);
        timer = window.setInterval(() => (state.tab === 'loop' ? refresh() : clearInterval(timer)), 3000);
    });
    root.append(conn, h('h3', {}, 'Goals'), form, ctl, statusEl, winnerEl, h('h3', {}, 'Rounds'), roundsEl);
    return root;
}

function loadEntry(e: LbEntry): void {
    state.source = 'builtin:' + e.strategyId;
    state.params[state.source] = { ...e.params };
    state.settings = mergeSettings(state.settings, {
        commission: { type: 'percent', value: 0.075 },
        slippageTicks: 2,
        conservativeFills: true,
        orderSize: { type: 'percent', value: 100 },
        pyramiding: 1,
        risk: { stopLossPct: e.risk.stopLossPct, takeProfitPct: e.risk.takeProfitPct, trailingStopPct: e.risk.trailingStopPct, maxBarsInTrade: undefined },
    });
    stratSel.value = state.source;
    symIn.value = e.symbol;
    tfSel.value = e.timeframe;
    if (+depthSel.value < 5000) depthSel.value = '5000';
    persistentTabs.delete('optimizer');
    persistentTabs.delete('walkforward');
    state.tab = 'overview';
    setMarket();
    runStrategy();
}

// ── CLI server integration (vela-lab start): live search progress + TradingView link ──
const cli = { tv: false };
async function openInTv(symbol: string, tf: string): Promise<void> {
    const r = await fetch(`/api/tv/show?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}`, { method: 'POST' }).then((x) => x.json()).catch((e) => ({ ok: false, error: String(e) }));
    if (!r.ok) alertBar('TradingView: ' + (r.error ?? 'failed'));
}
function alertBar(msg: string): void {
    const el = document.getElementById('status');
    if (el) el.textContent = msg;
}
async function pollCli(): Promise<void> {
    const pill = document.getElementById('searchpill')!;
    const tv = document.getElementById('tvpill')!;
    try {
        const s = await fetch('/api/status?t=' + Date.now()).then((r) => (r.ok ? r.json() : Promise.reject()));
        pill.hidden = false;
        const l = s.loop ?? {};
        pill.textContent = s.loopRunning ? `⟳ Loop · ${l.message ?? 'running'}`.slice(0, 110) : l.status === 'found' ? '✓ Loop found a strategy' : '■ Loop idle';
        pill.className = 'pill ' + (s.loopRunning || l.status === 'found' ? 'on' : 'off');
        pill.title = l.message ?? '';
        pill.onclick = () => switchTab('loop');
        cli.tv = !!s.tradingview?.connected;
        const v = s.vela ?? {};
        tv.hidden = false;
        tv.textContent = v.connected && v.signedIn ? '● Vela' : v.connected ? '◌ Vela: sign in' : '○ Vela offline';
        tv.className = 'pill ' + (v.connected && v.signedIn ? 'on' : 'off');
        tv.onclick = () => switchTab('loop');
    } catch {
        pill.hidden = true; // plain `npm run dev` — no CLI server
    }
}
pollCli();
setInterval(pollCli, 4000);

renderForms();
renderTab();
