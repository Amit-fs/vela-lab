// Phase 2: after Vela passes a candidate, the loop asks Quant (same chat) for a fixed-format report:
// trade list, per-side stats, walk-forward, uptrend stress, cross-market and parameter-stability runs.
// Everything else (window comparison, concentration, overlap, deflation) is computed here from that report.
import type { LoopConfig } from './paths';
import type { VelaSides, VelaSide } from './vela';

export const BEGIN = 'VELA-LAB REPORT';
export const END = 'END VELA-LAB REPORT';

export interface Trade {
    dir: 'long' | 'short';
    entry: number;
    exit: number;
    pnl: number;
    win: 'is' | 'oos';
    exitType?: string;
}
export interface Report {
    raw: string;
    strategy: string | null;
    windows: { is: [number, number] | null; oos: [number, number] | null };
    params: string | null;
    code: string | null;
    sides: VelaSides | null;
    costs: { withPct: number | null; withoutPct: number | null };
    exits: Record<string, number>;
    boundary: boolean | null;
    funding: boolean | null;
    trades: Trade[];
    wf: number[];
    stress: { pf: number | null; dd: number | null } | null;
    cross: Record<string, number | null>;
    paramMinPf: number | null;
}

const fmtDate = (s: string) => s;
/** The message sent to Quant after its loop passed a candidate. `nonce` marks where the reply starts. */
export function reportRequest(L: LoopConfig, name: string, nonce: string, tf: string): string {
    const wf = `${L.wfWindows} fixed, equal, consecutive windows from ${fmtDate(L.wfStart)} to ${fmtDate(L.wfEnd)}`;
    return [
        `Robustness report for "${name}" from this loop. Use exactly the same strategy code and settings (${L.symbol} ${tf}, commission ${L.commissionPct}% per side, ${L.slippageTicks} ticks slippage; stops fill at the stop price plus slippage; charge funding on positions held over 8 hours). Run these backtests, then reply with ONLY the block below, filled in, one item per line, numbers without units except where shown:`,
        BEGIN,
        'strategy: <name>',
        'window is: <YYYY-MM-DD>..<YYYY-MM-DD>',
        'window oos: <YYYY-MM-DD>..<YYYY-MM-DD>',
        'params: <name=value; name=value…>',
        'side is long: pf=<x> net=<net profit %> trades=<n>',
        'side is short: pf=<x> net=<net profit %> trades=<n>',
        'side oos long: pf=<x> net=<net profit %> trades=<n>',
        'side oos short: pf=<x> net=<net profit %> trades=<n>',
        'largest is: win=<largest winning trade> gross=<gross profit>',
        'largest oos: win=<largest winning trade> gross=<gross profit>',
        'costs: with=<net profit % with costs> without=<net profit % without costs>',
        'exits: <type>=<% of trades>; … (stop, target, time, signal)',
        'boundary: <yes if any trade is open or force-closed at the in-sample/out-of-sample boundary or at the end, else no>',
        'funding: <yes if funding was charged, else no>',
        `wf: <profit factor of each of the ${wf}, space-separated, in order>`,
        `stress ${L.stressStart}..${L.stressEnd}: pf=<x> dd=<max drawdown %>`,
        ...L.crossMarkets.map((m) => `cross ${m}: pf=<profit factor on ${m} ${tf}, same settings, not re-tuned>`),
        `param: min_pf=<lowest profit factor with each parameter moved -${L.paramShiftPct}% and +${L.paramShiftPct}% one at a time>`,
        'trades:',
        '<one line per closed trade, both windows: direction,entry time ISO UTC,exit time ISO UTC,net pnl %,is|oos,exit type>',
        'code:',
        '<the full strategy code>',
        END,
        `(request ${nonce})`,
    ].join('\n');
}

const num = (s?: string | null) => {
    const m = s?.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : null;
};
const kv = (s: string, k: string) => num(s.match(new RegExp(`${k}\\s*=\\s*(-?[\\d.,]+)`, 'i'))?.[1]);
const range = (s?: string): [number, number] | null => {
    const m = s?.match(/(\d{4}-\d{2}-\d{2})\s*(?:\.\.|–|—|to|-(?=\s*\d{4}))\s*(\d{4}-\d{2}-\d{2})/);
    return m ? [Date.parse(m[1] + 'T00:00:00Z'), Date.parse(m[2] + 'T23:59:59Z')] : null;
};
const yes = (s?: string) => (s == null ? null : /^\s*(yes|true|y)\b/i.test(s));

/** Find the report in the chat text after the request nonce; null until Quant has finished it. */
export function extractReport(chat: string, nonce: string): string | null {
    const at = chat.lastIndexOf(nonce);
    if (at < 0) return null;
    const after = chat.slice(at + nonce.length);
    const b = after.indexOf(BEGIN);
    if (b < 0) return null;
    const e = after.indexOf(END, b + BEGIN.length);
    return e < 0 ? null : after.slice(b + BEGIN.length, e);
}

export function parseReport(raw: string): Report {
    const lines = raw.split('\n').map((l) => l.replace(/^[\s>*`-]+(?=\w)/, '').trimEnd());
    const get = (re: RegExp) => lines.find((l) => re.test(l))?.replace(re, '').trim();
    const side = (w: string, s: string): VelaSide | undefined => {
        const l = get(new RegExp(`^side ${w} ${s}\\s*:`, 'i'));
        return l ? { pf: kv(l, 'pf'), net: kv(l, 'net'), trades: kv(l, 'trades') } : undefined;
    };
    const largest = (w: string) => {
        const l = get(new RegExp(`^largest ${w}\\s*:`, 'i'));
        const win = l ? kv(l, 'win') : null,
            gross = l ? kv(l, 'gross') : null;
        return win != null && gross ? (Math.abs(win) / Math.abs(gross)) * 100 : null;
    };
    const sides = {
        is: { long: side('is', 'long'), short: side('is', 'short'), largestShare: largest('is') },
        oos: { long: side('oos', 'long'), short: side('oos', 'short'), largestShare: largest('oos') },
    } satisfies VelaSides;
    const exits: Record<string, number> = {};
    for (const m of (get(/^exits\s*:/i) ?? '').matchAll(/([a-z ]+?)\s*=\s*([\d.]+)/gi)) exits[m[1].trim().toLowerCase()] = +m[2];
    const cross: Record<string, number | null> = {};
    for (const l of lines) {
        const m = l.match(/^cross\s+([A-Z0-9.:_-]+)\s*:\s*(.*)$/i);
        if (m) cross[m[1].toUpperCase()] = kv(m[2], 'pf') ?? num(m[2]);
    }
    const stressLine = lines.find((l) => /^stress\b/i.test(l));
    const trades: Trade[] = [];
    const ti = lines.findIndex((l) => /^trades\s*:/i.test(l));
    if (ti >= 0)
        for (const l of lines.slice(ti + 1)) {
            if (/^code\s*:/i.test(l)) break;
            const c = l.split(/\s*[,;\t]\s*/);
            if (c.length < 4) continue;
            const dir = /^s/i.test(c[0]) ? 'short' : /^l/i.test(c[0]) ? 'long' : null;
            const entry = Date.parse(c[1]),
                exit = Date.parse(c[2]),
                pnl = num(c[3]);
            if (!dir || isNaN(entry) || isNaN(exit) || pnl == null) continue;
            trades.push({ dir, entry, exit, pnl, win: /oos|out/i.test(c[4] ?? '') ? 'oos' : 'is', exitType: c[5]?.toLowerCase() });
        }
    const ci = raw.search(/^\s*code\s*:/im);
    const code = ci >= 0 ? raw.slice(ci).replace(/^\s*code\s*:\s*/i, '').replace(/^```\w*\n?|```\s*$/gm, '').trim() || null : null;
    const wins = { is: range(get(/^window is\s*:/i)), oos: range(get(/^window oos\s*:/i)) };
    // trades without a window label: place them by the window dates
    if (wins.oos) for (const t of trades) t.win = t.entry >= wins.oos[0] ? 'oos' : 'is';
    return {
        raw,
        strategy: get(/^strategy\s*:/i) ?? null,
        windows: wins,
        params: get(/^params\s*:/i) ?? null,
        code,
        sides: sides.is.long || sides.is.short || sides.oos.long || sides.oos.short ? sides : null,
        costs: { withPct: kv(get(/^costs\s*:/i) ?? '', 'with'), withoutPct: kv(get(/^costs\s*:/i) ?? '', 'without') },
        exits,
        boundary: yes(get(/^boundary\s*:/i)),
        funding: yes(get(/^funding\s*:/i)),
        trades,
        wf: (get(/^wf\s*:/i) ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [],
        stress: stressLine ? { pf: kv(stressLine, 'pf'), dd: kv(stressLine, 'dd') } : null,
        cross,
        paramMinPf: kv(get(/^param\s*:/i) ?? '', 'min_pf'),
    };
}

// ---------- local maths on the trade list ----------
export function pf(pnls: number[]): number | null {
    if (!pnls.length) return null;
    const w = pnls.filter((x) => x > 0).reduce((a, b) => a + b, 0);
    const l = -pnls.filter((x) => x < 0).reduce((a, b) => a + b, 0);
    return l === 0 ? (w > 0 ? Infinity : null) : w / l;
}
const DAY = 864e5;
const dayOf = (t: number) => Math.floor(t / DAY);

/** Profit factor of a window with the trades of its `n` best (exit) days removed. */
export function pfWithoutBestDays(trades: Trade[], n: number): number | null {
    const byDay = new Map<number, number>();
    for (const t of trades) byDay.set(dayOf(t.exit), (byDay.get(dayOf(t.exit)) ?? 0) + t.pnl);
    const best = new Set([...byDay].sort((a, b) => b[1] - a[1]).slice(0, n).map(([d]) => d));
    return pf(trades.filter((t) => !best.has(dayOf(t.exit))).map((t) => t.pnl));
}
/** Profit factor with every trade within ±days of the single biggest-profit day removed (the "29 Aug" test). */
export function pfWithoutBestDayCluster(trades: Trade[], days: number): { pf: number | null; day: string | null } {
    const byDay = new Map<number, number>();
    for (const t of trades) byDay.set(dayOf(t.exit), (byDay.get(dayOf(t.exit)) ?? 0) + t.pnl);
    const top = [...byDay].sort((a, b) => b[1] - a[1])[0];
    if (!top) return { pf: null, day: null };
    const lo = (top[0] - days) * DAY,
        hi = (top[0] + days + 1) * DAY;
    const keep = trades.filter((t) => t.exit < lo || t.entry >= hi);
    return { pf: pf(keep.map((t) => t.pnl)), day: new Date(top[0] * DAY).toISOString().slice(0, 10) };
}
/** Trades open across the in-sample / out-of-sample boundary or the end of the data. */
export function boundaryTrades(trades: Trade[], w: Report['windows']): number {
    const cuts = [w.is?.[1], w.oos?.[0], w.oos?.[1]].filter((x): x is number => x != null);
    return trades.filter((t) => cuts.some((c) => t.entry < c && t.exit > c)).length;
}
export const sideStats = (trades: Trade[]) => {
    const out: { long?: VelaSide; short?: VelaSide } = {};
    for (const s of ['long', 'short'] as const) {
        const p = trades.filter((t) => t.dir === s).map((t) => t.pnl);
        if (p.length) out[s] = { pf: pf(p), net: p.reduce((a, b) => a + b, 0), trades: p.length };
    }
    return out;
};

// ---------- deflation for the number of variants tried ----------
function normCdf(x: number): number {
    const t = 1 / (1 + 0.2316419 * Math.abs(x));
    const d = 0.3989423 * Math.exp((-x * x) / 2);
    const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return x > 0 ? 1 - p : p;
}
/** Inverse normal CDF (Acklam). */
export function normInv(p: number): number {
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
    const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
    const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    const q = Math.min(Math.max(p, 1e-12), 1 - 1e-12);
    if (q < 0.02425) {
        const r = Math.sqrt(-2 * Math.log(q));
        return (((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5]) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1);
    }
    if (q > 1 - 0.02425) return -normInv(1 - q);
    const r = q - 0.5,
        s = r * r;
    return ((((((a[0] * s + a[1]) * s + a[2]) * s + a[3]) * s + a[4]) * s + a[5]) * r) / (((((b[0] * s + b[1]) * s + b[2]) * s + b[3]) * s + b[4]) * s + 1);
}
/**
 * Deflated Sharpe ratio (Bailey & López de Prado) on per-trade returns, for `trials` variants tried,
 * and the profit factor after taking the expected best-of-`trials` noise edge off every trade.
 */
export function deflate(pnls: number[], trials: number): { sharpe: number | null; dsr: number | null; deflatedPf: number | null } {
    const T = pnls.length;
    if (T < 3) return { sharpe: null, dsr: null, deflatedPf: null };
    const m = pnls.reduce((a, b) => a + b, 0) / T;
    const sd = Math.sqrt(pnls.reduce((a, b) => a + (b - m) ** 2, 0) / (T - 1));
    if (!sd) return { sharpe: null, dsr: null, deflatedPf: null };
    const sr = m / sd;
    const skew = pnls.reduce((a, b) => a + ((b - m) / sd) ** 3, 0) / T;
    const kurt = pnls.reduce((a, b) => a + ((b - m) / sd) ** 4, 0) / T;
    const N = Math.max(1, trials);
    const g = 0.5772156649;
    const sr0 = N > 1 ? Math.sqrt(1 / (T - 1)) * ((1 - g) * normInv(1 - 1 / N) + g * normInv(1 - 1 / (N * Math.E))) : 0;
    const den = Math.sqrt(Math.max(1e-9, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
    const dsr = normCdf(((sr - sr0) * Math.sqrt(T - 1)) / den);
    const haircut = sr0 * sd;
    return { sharpe: sr, dsr, deflatedPf: pf(pnls.map((x) => x - haircut)) };
}

// ---------- overlap with the existing lineup ----------
export interface LineupStrategy {
    name: string;
    /** score on the same scale as the loop's, if known: a candidate that beats it may overlap */
    score?: number;
    entries: { t: number; dir: 'long' | 'short' }[];
}
/** Share of candidate entries within ±bars of a same-side entry of each lineup strategy. */
export function overlap(trades: Trade[], lineup: LineupStrategy[], barMs: number, bars = 3): { name: string; pct: number; score?: number }[] {
    if (!trades.length) return [];
    return lineup.map((s) => {
        const ent = { long: s.entries.filter((e) => e.dir === 'long').map((e) => e.t).sort((a, b) => a - b), short: s.entries.filter((e) => e.dir === 'short').map((e) => e.t).sort((a, b) => a - b) };
        const near = trades.filter((t) => {
            const arr = ent[t.dir];
            let lo = 0,
                hi = arr.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                arr[mid] < t.entry - bars * barMs ? (lo = mid + 1) : (hi = mid);
            }
            return lo < arr.length && arr[lo] <= t.entry + bars * barMs;
        }).length;
        return { name: s.name, pct: (near / trades.length) * 100, score: s.score };
    });
}

/** Parse a TradingView "List of trades" CSV (or simple `direction,time` rows) into entries. */
export function parseEntriesCsv(csv: string): LineupStrategy['entries'] {
    const rows = csv.split(/\r?\n/).filter(Boolean);
    const head = rows[0].split(',').map((h) => h.trim().toLowerCase());
    const ty = head.findIndex((h) => h === 'type' || h === 'direction' || h === 'side');
    const dt = head.findIndex((h) => /date|time/.test(h));
    const out: LineupStrategy['entries'] = [];
    for (const r of rows.slice(ty >= 0 ? 1 : 0)) {
        const c = r.split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
        const type = ty >= 0 ? c[ty] : c[0];
        if (ty >= 0 && /exit/i.test(type)) continue;
        const dir = /short/i.test(type) ? 'short' : /long/i.test(type) ? 'long' : null;
        const t = Date.parse(dt >= 0 ? c[dt] : c[1]);
        if (dir && !isNaN(t)) out.push({ t, dir });
    }
    return out;
}

// ---------- design families ----------
const FAMILIES: [string, RegExp][] = [
    ['adx-ema-trend', /\b(adx|dmi)\b[\s\S]*\b(ema|sma|moving average)|\b(ema|sma|moving average)[\s\S]*\b(adx|dmi)\b|\btrend[- ]following\b/i],
    ['order-flow', /\b(cvd|order ?flow|delta|funding)\b/i],
    ['session-breakout', /\b(session|opening range|asia|london|new york|time[- ]of[- ]day)\b/i],
    ['mean-reversion', /\b(mean[- ]revers|revert|reversion|snapback|bollinger|rsi|vwap deviation|oversold|overbought)/i],
    ['volatility-breakout', /\b(atr|squeeze|range expansion|volatility|nest|inside bar|breakout)\b/i],
    ['market-structure', /\b(swing|structure|pivot|bos|break of structure|pullback)\b/i],
    ['volume', /\b(obv|volume|vwap)\b/i],
    ['momentum', /\b(momentum|macd|roc)\b/i],
];
export const familyOf = (text: string) => FAMILIES.find(([, re]) => re.test(text))?.[0] ?? 'other';
