// Strategy genomes: NEW strategies built by composing indicator conditions (entry AND-rules, exit
// OR-rules, stop / target / time exits). A genome compiles to plain strategy JavaScript (same format
// as the Code tab), so a discovered strategy can be loaded, edited, optimised and exported.

import type { ParamSpec } from './types';

type Rnd = () => number;
interface GeneSpec {
    key: string;
    min: number;
    max: number;
    step: number;
}
interface CondDef {
    kind: string;
    /** Which side the condition is a natural fit for (for entry generation). */
    bias: 'long' | 'short' | 'any';
    genes: GeneSpec[];
    /** JS lines that compute value(s); `$` = param prefix. Must define `ok`. */
    code: (k: (g: string) => string) => string;
    label: (v: Record<string, number>) => string;
}

const g = (key: string, min: number, max: number, step: number): GeneSpec => ({ key, min, max, step });
const P = (k: (s: string) => string, s: string) => `p.${k(s)}`;

/** Condition library. Every expression reads only bars ≤ i (no look-ahead). */
export const CONDS: CondDef[] = [
    { kind: 'rsiBelow', bias: 'long', genes: [g('len', 2, 30, 1), g('x', 10, 45, 1)], code: (k) => `ctx.ta.rsi(d.close, ${P(k, 'len')})[i] < ${P(k, 'x')}`, label: (v) => `RSI(${v.len})<${v.x}` },
    { kind: 'rsiAbove', bias: 'short', genes: [g('len', 2, 30, 1), g('x', 55, 90, 1)], code: (k) => `ctx.ta.rsi(d.close, ${P(k, 'len')})[i] > ${P(k, 'x')}`, label: (v) => `RSI(${v.len})>${v.x}` },
    { kind: 'rsiCrossUp', bias: 'long', genes: [g('len', 5, 30, 1), g('x', 20, 60, 1)], code: (k) => `ctx.crossover(ctx.ta.rsi(d.close, ${P(k, 'len')}), ${P(k, 'x')})`, label: (v) => `RSI(${v.len})↑${v.x}` },
    { kind: 'rsiCrossDown', bias: 'short', genes: [g('len', 5, 30, 1), g('x', 40, 80, 1)], code: (k) => `ctx.crossunder(ctx.ta.rsi(d.close, ${P(k, 'len')}), ${P(k, 'x')})`, label: (v) => `RSI(${v.len})↓${v.x}` },
    { kind: 'aboveEma', bias: 'long', genes: [g('len', 10, 250, 5)], code: (k) => `d.close[i] > ctx.ta.ema(d.close, ${P(k, 'len')})[i]`, label: (v) => `C>EMA(${v.len})` },
    { kind: 'belowEma', bias: 'short', genes: [g('len', 10, 250, 5)], code: (k) => `d.close[i] < ctx.ta.ema(d.close, ${P(k, 'len')})[i]`, label: (v) => `C<EMA(${v.len})` },
    { kind: 'aboveSma', bias: 'long', genes: [g('len', 20, 300, 10)], code: (k) => `d.close[i] > ctx.ta.sma(d.close, ${P(k, 'len')})[i]`, label: (v) => `C>SMA(${v.len})` },
    { kind: 'belowSma', bias: 'short', genes: [g('len', 20, 300, 10)], code: (k) => `d.close[i] < ctx.ta.sma(d.close, ${P(k, 'len')})[i]`, label: (v) => `C<SMA(${v.len})` },
    { kind: 'emaCrossUp', bias: 'long', genes: [g('fast', 3, 50, 1), g('slow', 20, 200, 5)], code: (k) => `${P(k, 'fast')} < ${P(k, 'slow')} && ctx.crossover(ctx.ta.ema(d.close, ${P(k, 'fast')}), ctx.ta.ema(d.close, ${P(k, 'slow')}))`, label: (v) => `EMA${v.fast}↑EMA${v.slow}` },
    { kind: 'emaCrossDown', bias: 'short', genes: [g('fast', 3, 50, 1), g('slow', 20, 200, 5)], code: (k) => `${P(k, 'fast')} < ${P(k, 'slow')} && ctx.crossunder(ctx.ta.ema(d.close, ${P(k, 'fast')}), ctx.ta.ema(d.close, ${P(k, 'slow')}))`, label: (v) => `EMA${v.fast}↓EMA${v.slow}` },
    { kind: 'emaRising', bias: 'long', genes: [g('len', 10, 200, 5), g('lb', 1, 20, 1)], code: (k) => `i >= ${P(k, 'lb')} && ctx.ta.ema(d.close, ${P(k, 'len')})[i] > ctx.ta.ema(d.close, ${P(k, 'len')})[i - ${P(k, 'lb')}]`, label: (v) => `EMA(${v.len}) rising/${v.lb}` },
    { kind: 'emaFalling', bias: 'short', genes: [g('len', 10, 200, 5), g('lb', 1, 20, 1)], code: (k) => `i >= ${P(k, 'lb')} && ctx.ta.ema(d.close, ${P(k, 'len')})[i] < ctx.ta.ema(d.close, ${P(k, 'len')})[i - ${P(k, 'lb')}]`, label: (v) => `EMA(${v.len}) falling/${v.lb}` },
    { kind: 'breakoutHigh', bias: 'long', genes: [g('n', 5, 120, 5)], code: (k) => `i > 0 && d.close[i] > ctx.ta.highest(d.high, ${P(k, 'n')})[i - 1]`, label: (v) => `C>High(${v.n})` },
    { kind: 'breakdownLow', bias: 'short', genes: [g('n', 5, 120, 5)], code: (k) => `i > 0 && d.close[i] < ctx.ta.lowest(d.low, ${P(k, 'n')})[i - 1]`, label: (v) => `C<Low(${v.n})` },
    { kind: 'zBelow', bias: 'long', genes: [g('n', 10, 120, 5), g('x', 1, 3, 0.25)], code: (k) => `ctx.ta.zscore(d.close, ${P(k, 'n')})[i] < -${P(k, 'x')}`, label: (v) => `Z(${v.n})<-${v.x}` },
    { kind: 'zAbove', bias: 'short', genes: [g('n', 10, 120, 5), g('x', 1, 3, 0.25)], code: (k) => `ctx.ta.zscore(d.close, ${P(k, 'n')})[i] > ${P(k, 'x')}`, label: (v) => `Z(${v.n})>${v.x}` },
    { kind: 'bbLower', bias: 'long', genes: [g('n', 10, 60, 2), g('m', 1.5, 3, 0.25)], code: (k) => `d.close[i] < ctx.ta.bb(d.close, ${P(k, 'n')}, ${P(k, 'm')}).lower[i]`, label: (v) => `C<BB(${v.n},${v.m}).lo` },
    { kind: 'bbUpper', bias: 'short', genes: [g('n', 10, 60, 2), g('m', 1.5, 3, 0.25)], code: (k) => `d.close[i] > ctx.ta.bb(d.close, ${P(k, 'n')}, ${P(k, 'm')}).upper[i]`, label: (v) => `C>BB(${v.n},${v.m}).up` },
    { kind: 'kcBreakUp', bias: 'long', genes: [g('n', 10, 60, 2), g('m', 1, 3, 0.25)], code: (k) => `d.close[i] > ctx.ta.keltner(${P(k, 'n')}, ${P(k, 'm')}).upper[i]`, label: (v) => `C>KC(${v.n},${v.m})` },
    { kind: 'kcBreakDown', bias: 'short', genes: [g('n', 10, 60, 2), g('m', 1, 3, 0.25)], code: (k) => `d.close[i] < ctx.ta.keltner(${P(k, 'n')}, ${P(k, 'm')}).lower[i]`, label: (v) => `C<KC(${v.n},${v.m})` },
    { kind: 'macdUp', bias: 'long', genes: [g('f', 5, 20, 1), g('s', 21, 60, 1), g('sig', 5, 15, 1)], code: (k) => `ctx.crossover(ctx.ta.macd(d.close, ${P(k, 'f')}, ${P(k, 's')}, ${P(k, 'sig')}).hist, 0)`, label: (v) => `MACD(${v.f},${v.s},${v.sig}) hist↑0` },
    { kind: 'macdDown', bias: 'short', genes: [g('f', 5, 20, 1), g('s', 21, 60, 1), g('sig', 5, 15, 1)], code: (k) => `ctx.crossunder(ctx.ta.macd(d.close, ${P(k, 'f')}, ${P(k, 's')}, ${P(k, 'sig')}).hist, 0)`, label: (v) => `MACD(${v.f},${v.s},${v.sig}) hist↓0` },
    { kind: 'adxAbove', bias: 'any', genes: [g('n', 7, 30, 1), g('x', 15, 40, 1)], code: (k) => `ctx.ta.dmi(${P(k, 'n')}, ${P(k, 'n')}).adx[i] > ${P(k, 'x')}`, label: (v) => `ADX(${v.n})>${v.x}` },
    { kind: 'adxBelow', bias: 'any', genes: [g('n', 7, 30, 1), g('x', 12, 30, 1)], code: (k) => `ctx.ta.dmi(${P(k, 'n')}, ${P(k, 'n')}).adx[i] < ${P(k, 'x')}`, label: (v) => `ADX(${v.n})<${v.x}` },
    { kind: 'diBull', bias: 'long', genes: [g('n', 7, 30, 1)], code: (k) => `ctx.ta.dmi(${P(k, 'n')}, ${P(k, 'n')}).plus[i] > ctx.ta.dmi(${P(k, 'n')}, ${P(k, 'n')}).minus[i]`, label: (v) => `+DI>-DI(${v.n})` },
    { kind: 'diBear', bias: 'short', genes: [g('n', 7, 30, 1)], code: (k) => `ctx.ta.dmi(${P(k, 'n')}, ${P(k, 'n')}).plus[i] < ctx.ta.dmi(${P(k, 'n')}, ${P(k, 'n')}).minus[i]`, label: (v) => `+DI<-DI(${v.n})` },
    { kind: 'rocAbove', bias: 'long', genes: [g('n', 3, 60, 1), g('x', 0, 15, 0.5)], code: (k) => `ctx.ta.roc(d.close, ${P(k, 'n')})[i] > ${P(k, 'x')}`, label: (v) => `ROC(${v.n})>${v.x}%` },
    { kind: 'rocBelow', bias: 'short', genes: [g('n', 3, 60, 1), g('x', 0, 15, 0.5)], code: (k) => `ctx.ta.roc(d.close, ${P(k, 'n')})[i] < -${P(k, 'x')}`, label: (v) => `ROC(${v.n})<-${v.x}%` },
    { kind: 'stochBelow', bias: 'long', genes: [g('n', 5, 30, 1), g('x', 5, 30, 1)], code: (k) => `ctx.ta.stoch(${P(k, 'n')})[i] < ${P(k, 'x')}`, label: (v) => `Stoch(${v.n})<${v.x}` },
    { kind: 'stochAbove', bias: 'short', genes: [g('n', 5, 30, 1), g('x', 70, 95, 1)], code: (k) => `ctx.ta.stoch(${P(k, 'n')})[i] > ${P(k, 'x')}`, label: (v) => `Stoch(${v.n})>${v.x}` },
    { kind: 'cciBelow', bias: 'long', genes: [g('n', 10, 50, 2), g('x', 50, 250, 10)], code: (k) => `ctx.ta.cci(d.close, ${P(k, 'n')})[i] < -${P(k, 'x')}`, label: (v) => `CCI(${v.n})<-${v.x}` },
    { kind: 'cciAbove', bias: 'short', genes: [g('n', 10, 50, 2), g('x', 50, 250, 10)], code: (k) => `ctx.ta.cci(d.close, ${P(k, 'n')})[i] > ${P(k, 'x')}`, label: (v) => `CCI(${v.n})>${v.x}` },
    { kind: 'stUp', bias: 'long', genes: [g('f', 1.5, 5, 0.5), g('n', 7, 21, 1)], code: (k) => `ctx.ta.supertrend(${P(k, 'f')}, ${P(k, 'n')}).dir[i] < 0`, label: (v) => `ST(${v.f},${v.n}) up` },
    { kind: 'stDown', bias: 'short', genes: [g('f', 1.5, 5, 0.5), g('n', 7, 21, 1)], code: (k) => `ctx.ta.supertrend(${P(k, 'f')}, ${P(k, 'n')}).dir[i] > 0`, label: (v) => `ST(${v.f},${v.n}) down` },
    { kind: 'volSpike', bias: 'any', genes: [g('n', 10, 50, 5), g('k', 1.2, 4, 0.2)], code: (k) => `d.volume[i] > ctx.ta.sma(d.volume, ${P(k, 'n')})[i] * ${P(k, 'k')}`, label: (v) => `Vol>${v.k}×avg(${v.n})` },
    { kind: 'ibsLow', bias: 'long', genes: [g('x', 0.05, 0.4, 0.05)], code: (k) => `d.high[i] > d.low[i] && (d.close[i] - d.low[i]) / (d.high[i] - d.low[i]) < ${P(k, 'x')}`, label: (v) => `IBS<${v.x}` },
    { kind: 'ibsHigh', bias: 'short', genes: [g('x', 0.6, 0.95, 0.05)], code: (k) => `d.high[i] > d.low[i] && (d.close[i] - d.low[i]) / (d.high[i] - d.low[i]) > ${P(k, 'x')}`, label: (v) => `IBS>${v.x}` },
    { kind: 'downStreak', bias: 'long', genes: [g('n', 2, 7, 1)], code: (k) => `(() => { for (let j = 0; j < ${P(k, 'n')}; j++) if (i - j < 1 || d.close[i - j] >= d.close[i - j - 1]) return false; return true; })()`, label: (v) => `${v.n} down closes` },
    { kind: 'upStreak', bias: 'short', genes: [g('n', 2, 7, 1)], code: (k) => `(() => { for (let j = 0; j < ${P(k, 'n')}; j++) if (i - j < 1 || d.close[i - j] <= d.close[i - j - 1]) return false; return true; })()`, label: (v) => `${v.n} up closes` },
    { kind: 'atrExpand', bias: 'any', genes: [g('n', 7, 21, 1), g('k', 1.1, 2.5, 0.1)], code: (k) => `ctx.ta.atr(${P(k, 'n')})[i] > ctx.ta.custom('atrsma' + ${P(k, 'n')}, () => ta.sma(ctx.ta.atr(${P(k, 'n')}), 50))[i] * ${P(k, 'k')}`, label: (v) => `ATR(${v.n})>${v.k}×avg` },
    { kind: 'atrSqueeze', bias: 'any', genes: [g('n', 7, 21, 1), g('k', 0.5, 0.95, 0.05)], code: (k) => `ctx.ta.atr(${P(k, 'n')})[i] < ctx.ta.custom('atrsma' + ${P(k, 'n')}, () => ta.sma(ctx.ta.atr(${P(k, 'n')}), 50))[i] * ${P(k, 'k')}`, label: (v) => `ATR(${v.n})<${v.k}×avg` },
];
const COND = new Map(CONDS.map((c) => [c.kind, c]));

export interface Cond {
    kind: string;
    v: Record<string, number>;
}
export interface Genome {
    side: 'long' | 'short';
    /** All must hold to enter. */
    entry: Cond[];
    /** Any one closes the position (besides stops). */
    exit: Cond[];
    /** ATR multiples; 0 = off. */
    slAtr: number;
    tpAtr: number;
    /** Close after N bars; 0 = off. */
    maxBars: number;
}

const pick = <T>(a: readonly T[], r: Rnd): T => a[Math.floor(r() * a.length)];
const snap = (s: GeneSpec, x: number): number => {
    const v = Math.min(s.max, Math.max(s.min, s.min + Math.round((x - s.min) / s.step) * s.step));
    return +v.toFixed(4);
};
const randGene = (s: GeneSpec, r: Rnd): number => snap(s, s.min + r() * (s.max - s.min));

function randCond(r: Rnd, side: 'long' | 'short', role: 'entry' | 'exit', avoid: Set<string>): Cond {
    // Exits favour the opposite-bias conditions (e.g. long exits on RSI>x).
    const want = role === 'entry' ? side : side === 'long' ? 'short' : 'long';
    const pool = CONDS.filter((c) => !avoid.has(c.kind) && (c.bias === want || c.bias === 'any'));
    const c = pick(pool, r);
    return { kind: c.kind, v: Object.fromEntries(c.genes.map((s) => [s.key, randGene(s, r)])) };
}

const SL = [0, 0, 1, 1.5, 2, 2.5, 3, 4];
const TP = [0, 0, 1.5, 2, 3, 4, 6, 8];
const MAXB = [0, 0, 0, 5, 10, 20, 40];

export function randomGenome(r: Rnd = Math.random, sides: Array<'long' | 'short'> = ['long', 'long', 'short']): Genome {
    const side = pick(sides, r);
    const nEntry = 1 + Math.floor(r() * 3);
    const used = new Set<string>();
    const entry: Cond[] = [];
    for (let k = 0; k < nEntry; k++) {
        const c = randCond(r, side, 'entry', used);
        used.add(c.kind);
        entry.push(c);
    }
    const exit: Cond[] = [];
    const nExit = Math.floor(r() * 3);
    for (let k = 0; k < nExit; k++) exit.push(randCond(r, side, 'exit', new Set(exit.map((e) => e.kind))));
    const g: Genome = { side, entry, exit, slAtr: pick(SL, r), tpAtr: pick(TP, r), maxBars: pick(MAXB, r) };
    // Every strategy needs SOME way out.
    if (!g.exit.length && !g.tpAtr && !g.maxBars) g.tpAtr = pick([2, 3, 4, 6], r);
    if (!g.exit.length && !g.slAtr) g.slAtr = pick([1.5, 2, 3], r);
    return g;
}

const clone = (g: Genome): Genome => JSON.parse(JSON.stringify(g));

/** Small structural or numeric change. */
export function mutateGenome(src: Genome, r: Rnd = Math.random): Genome {
    const g = clone(src);
    const op = r();
    if (op < 0.5) {
        // tweak a gene
        const pool = [...g.entry, ...g.exit];
        const c = pick(pool, r);
        const def = COND.get(c.kind)!;
        const s = pick(def.genes, r);
        c.v[s.key] = snap(s, c.v[s.key] + (r() - 0.5) * 6 * s.step);
    } else if (op < 0.65) {
        // swap one entry condition
        const k = Math.floor(r() * g.entry.length);
        g.entry[k] = randCond(r, g.side, 'entry', new Set(g.entry.map((e) => e.kind)));
    } else if (op < 0.72 && g.entry.length < 3) g.entry.push(randCond(r, g.side, 'entry', new Set(g.entry.map((e) => e.kind))));
    else if (op < 0.78 && g.entry.length > 1) g.entry.splice(Math.floor(r() * g.entry.length), 1);
    else if (op < 0.86) {
        if (g.exit.length && r() < 0.5) g.exit.splice(Math.floor(r() * g.exit.length), 1);
        else if (g.exit.length < 2) g.exit.push(randCond(r, g.side, 'exit', new Set(g.exit.map((e) => e.kind))));
    } else if (op < 0.92) g.slAtr = pick(SL, r);
    else if (op < 0.97) g.tpAtr = pick(TP, r);
    else g.maxBars = pick(MAXB, r);
    if (!g.exit.length && !g.tpAtr && !g.maxBars) g.tpAtr = 3;
    if (!g.exit.length && !g.slAtr) g.slAtr = 2;
    return g;
}

/** Mix two same-side parents. */
export function crossover(a: Genome, b: Genome, r: Rnd = Math.random): Genome {
    if (a.side !== b.side) return mutateGenome(a, r);
    const pool = [...a.entry, ...b.entry];
    const seen = new Set<string>();
    const entry = pool.filter((c) => r() < 0.5 && !seen.has(c.kind) && (seen.add(c.kind), true)).slice(0, 3);
    if (!entry.length) entry.push(clone(a).entry[0]);
    return clone({ side: a.side, entry, exit: r() < 0.5 ? a.exit : b.exit, slAtr: r() < 0.5 ? a.slAtr : b.slAtr, tpAtr: r() < 0.5 ? a.tpAtr : b.tpAtr, maxBars: r() < 0.5 ? a.maxBars : b.maxBars });
}

/** Structural fingerprint (ignores numeric values) — used to keep discoveries distinct. */
export const genomeShape = (g: Genome): string => `${g.side}|${g.entry.map((c) => c.kind).sort().join('+')}|${g.exit.map((c) => c.kind).sort().join('+')}|${g.slAtr > 0 ? 'sl' : ''}${g.tpAtr > 0 ? 'tp' : ''}${g.maxBars > 0 ? 'tb' : ''}`;
export const genomeKey = (g: Genome): string => JSON.stringify(g);

export function genomeName(g: Genome): string {
    const lab = (c: Cond) => COND.get(c.kind)!.label(c.v);
    const exits = [...g.exit.map(lab), g.slAtr ? `SL ${g.slAtr}ATR` : '', g.tpAtr ? `TP ${g.tpAtr}ATR` : '', g.maxBars ? `${g.maxBars} bars` : ''].filter(Boolean);
    return `${g.side === 'long' ? 'Long' : 'Short'}: ${g.entry.map(lab).join(' & ')} → ${exits.join(' | ')}`;
}

/** Strategy JavaScript (Code-tab format). Thresholds become params so the optimiser can tune them. */
export function genomeToSource(g: Genome): string {
    const params: ParamSpec[] = [];
    const exprs = (list: Cond[], prefix: string) =>
        list.map((c, idx) => {
            const def = COND.get(c.kind)!;
            const k = (s: string) => `${prefix}${idx + 1}_${s}`;
            for (const s of def.genes) params.push({ key: k(s.key), type: Number.isInteger(s.step) && Number.isInteger(s.min) ? 'int' : 'float', default: c.v[s.key], min: s.min, max: s.max, step: s.step });
            return `/* ${def.label(c.v)} */ (${def.code(k)})`;
        });
    const ent = exprs(g.entry, 'e');
    const ext = exprs(g.exit, 'x');
    if (g.slAtr) params.push({ key: 'slAtr', type: 'float', default: g.slAtr, min: 0.5, max: 6, step: 0.5 });
    if (g.tpAtr) params.push({ key: 'tpAtr', type: 'float', default: g.tpAtr, min: 1, max: 12, step: 0.5 });
    if (g.maxBars) params.push({ key: 'maxBars', type: 'int', default: g.maxBars, min: 2, max: 80, step: 2 });
    const side = g.side;
    const s = side === 'long' ? 1 : -1;
    const bracket =
        g.slAtr || g.tpAtr
            ? `\n      const a = ctx.ta.atr(14)[i];\n      if (Number.isFinite(a)) ctx.exit('Bracket', 'Entry', { ${[g.slAtr ? `stop: d.close[i] - ${s} * p.slAtr * a` : '', g.tpAtr ? `limit: d.close[i] + ${s} * p.tpAtr * a` : ''].filter(Boolean).join(', ')} });`
            : '';
    return `// Generated by Backtest Loop — ${new Date().toISOString().slice(0, 10)}
// ${genomeName(g)}
return {
  name: ${JSON.stringify(genomeName(g))},
  description: 'Auto-discovered strategy (Backtest Loop).',
  params: ${JSON.stringify(params)},
  onBar(ctx) {
    const { d, i, p } = ctx;
    if (ctx.position.size === 0) {
      const enter = ${ent.join(' &&\n        ')};
      if (enter) {
        ctx.entry('Entry', '${side}');${bracket}
      }
    } else {
      const out = ${ext.length ? ext.join(' ||\n        ') : 'false'}${g.maxBars ? ' || ctx.position.barsInTrade >= p.maxBars' : ''};
      if (out) ctx.close('Entry', 'Exit');
    }
  },
};`;
}
