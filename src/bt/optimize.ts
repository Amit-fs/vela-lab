// Parameter optimisation: grid / random search, walk-forward analysis, robustness scoring.

import type { BacktestResult, BacktestSettings, Columns, Metrics, ParamSpec, Params, Trade } from './types';
import type { StrategyDef } from './strategy';
import { defaultParams } from './strategy';
import { runBacktest } from './backtest';

export type Objective = 'netProfit' | 'profitFactor' | 'sharpe' | 'sortino' | 'calmar' | 'recovery' | 'score';

export const OBJECTIVES: Objective[] = ['score', 'netProfit', 'profitFactor', 'sharpe', 'sortino', 'calmar', 'recovery'];

/**
 * A composite, overfit-resistant score: rewards return per unit of drawdown and consistency,
 * punishes too few trades. Used by the auto-search and as the default objective.
 */
export function compositeScore(m: Metrics, minTrades = 20): number {
    const n = m.all.totalTrades;
    if (n < Math.max(3, minTrades / 3)) return -1e9 + n;
    // Annualised return (comparable across window lengths), capped so one lucky run can't dominate.
    const ret = Math.min(m.cagr !== 0 ? m.cagr : m.all.netProfitPct, 300);
    const dd = Math.max(m.maxDrawdownPct, 2);
    const pf = Math.min(Number.isFinite(m.all.profitFactor) ? m.all.profitFactor : 5, 5);
    const tradePenalty = Math.min(1, n / minTrades);
    const base = Math.min(ret / dd, 10) * Math.sqrt(Math.max(pf, 0.01)) * tradePenalty;
    return base + Math.max(-2, Math.min(2, m.sortino)) * 0.25;
}

export function objectiveValue(m: Metrics, obj: Objective, minTrades = 20): number {
    switch (obj) {
        case 'netProfit':
            return m.all.netProfit;
        case 'profitFactor':
            return m.all.totalTrades < minTrades / 3 ? -1 : Number.isFinite(m.all.profitFactor) ? m.all.profitFactor : 100;
        case 'sharpe':
            return m.sharpe;
        case 'sortino':
            return m.sortino;
        case 'calmar':
            return m.calmar;
        case 'recovery':
            return m.recoveryFactor;
        default:
            return compositeScore(m, minTrades);
    }
}

/** Values a param takes in a search. */
export function paramGrid(spec: ParamSpec, maxSteps = 12): Array<Params[string]> {
    if (spec.fixed) return [spec.default];
    if (spec.type === 'bool') return [false, true];
    if (spec.type === 'enum') return [...(spec.options ?? [spec.default as string])];
    const min = spec.min ?? (spec.default as number);
    const max = spec.max ?? (spec.default as number);
    let step = spec.step ?? (spec.type === 'int' ? 1 : (max - min) / 10);
    if (step <= 0) step = 1;
    const steps = Math.floor((max - min) / step) + 1;
    if (steps > maxSteps) step = (max - min) / (maxSteps - 1);
    const out: number[] = [];
    for (let v = min; v <= max + 1e-9; v += step) out.push(spec.type === 'int' ? Math.round(v) : +v.toFixed(6));
    return [...new Set(out)];
}

export function randomParams(def: StrategyDef, rnd: () => number = Math.random): Params {
    const p: Params = {};
    for (const s of def.params) {
        const g = paramGrid(s, 1000);
        p[s.key] = g[Math.floor(rnd() * g.length)];
    }
    return p;
}

/** Nudge a parameter set (local search around a good point). */
export function mutateParams(def: StrategyDef, base: Params, rnd: () => number = Math.random, rate = 0.35): Params {
    const p = { ...base };
    let changed = false;
    for (const s of def.params) {
        if (s.fixed || rnd() > rate) continue;
        const g = paramGrid(s, 1000);
        const idx = Math.max(0, g.indexOf(base[s.key]));
        const j = s.type === 'enum' || s.type === 'bool' ? Math.floor(rnd() * g.length) : Math.min(g.length - 1, Math.max(0, idx + Math.round((rnd() - 0.5) * 6)));
        p[s.key] = g[j];
        changed = true;
    }
    return changed ? p : randomParams(def, rnd);
}

export interface OptimizeSpec {
    /** Only these keys are varied; others stay at `base`. */
    keys: string[];
    ranges?: Record<string, { min?: number; max?: number; step?: number; values?: Array<Params[string]> }>;
    base?: Params;
    objective: Objective;
    minTrades?: number;
    maxRuns?: number;
    settings?: Partial<BacktestSettings>;
}

export interface OptimizeRow {
    params: Params;
    value: number;
    metrics: Metrics;
}

export function* gridCombos(def: StrategyDef, spec: OptimizeSpec): Generator<Params> {
    const base = { ...defaultParams(def), ...(spec.base ?? {}) };
    const axes = spec.keys.map((k) => {
        const ps = def.params.find((p) => p.key === k);
        if (!ps) return { k, vals: [base[k]] };
        const r = spec.ranges?.[k];
        if (r?.values) return { k, vals: r.values };
        return { k, vals: paramGrid({ ...ps, fixed: false, min: r?.min ?? ps.min, max: r?.max ?? ps.max, step: r?.step ?? ps.step }, 50) };
    });
    const idx = axes.map(() => 0);
    if (!axes.length) {
        yield base;
        return;
    }
    for (;;) {
        const p = { ...base };
        axes.forEach((a, j) => (p[a.k] = a.vals[idx[j]]));
        yield p;
        let j = 0;
        while (j < axes.length) {
            idx[j]++;
            if (idx[j] < axes[j].vals.length) break;
            idx[j] = 0;
            j++;
        }
        if (j === axes.length) return;
    }
}

export function countCombos(def: StrategyDef, spec: OptimizeSpec): number {
    let n = 1;
    for (const k of spec.keys) {
        const ps = def.params.find((p) => p.key === k);
        if (!ps) continue;
        const r = spec.ranges?.[k];
        n *= r?.values ? r.values.length : paramGrid({ ...ps, fixed: false, min: r?.min ?? ps.min, max: r?.max ?? ps.max, step: r?.step ?? ps.step }, 50).length;
    }
    return n;
}

/** Exhaustive grid when it fits `maxRuns`, else random sampling of the same grid. */
export function optimize(def: StrategyDef, d: Columns, spec: OptimizeSpec, onProgress?: (done: number, total: number, best?: OptimizeRow) => boolean | void): OptimizeRow[] {
    const total = countCombos(def, spec);
    const maxRuns = spec.maxRuns ?? 2000;
    const rows: OptimizeRow[] = [];
    let best: OptimizeRow | undefined;
    const evalP = (params: Params): void => {
        const r = runBacktest(def, d, { params, settings: spec.settings, lean: true });
        const row = { params, value: objectiveValue(r.metrics, spec.objective, spec.minTrades), metrics: r.metrics };
        rows.push(row);
        if (!best || row.value > best.value) best = row;
    };
    if (total <= maxRuns) {
        let i = 0;
        for (const p of gridCombos(def, spec)) {
            evalP(p);
            if (++i % 10 === 0 && onProgress?.(i, total, best) === false) break;
        }
    } else {
        // Sample random grid points directly — never materialise the full grid (can be billions of combos).
        const base = { ...defaultParams(def), ...(spec.base ?? {}) };
        const axes = spec.keys.map((k) => {
            const ps = def.params.find((p) => p.key === k);
            if (!ps) return { k, vals: [base[k]] };
            const r = spec.ranges?.[k];
            if (r?.values) return { k, vals: r.values };
            return { k, vals: paramGrid({ ...ps, fixed: false, min: r?.min ?? ps.min, max: r?.max ?? ps.max, step: r?.step ?? ps.step }, 50) };
        });
        const seen = new Set<string>();
        for (let i = 0, tries = 0; i < maxRuns && tries < maxRuns * 20; tries++) {
            const p = { ...base };
            for (const a of axes) p[a.k] = a.vals[Math.floor(Math.random() * a.vals.length)];
            const key = JSON.stringify(p);
            if (seen.has(key)) continue;
            seen.add(key);
            evalP(p);
            if (i++ % 10 === 0 && onProgress?.(i, maxRuns, best) === false) break;
        }
    }
    onProgress?.(rows.length, Math.min(total, maxRuns), best);
    return rows.sort((a, b) => b.value - a.value);
}

/** Slice columns [from, to] inclusive. */
export function sliceColumns(d: Columns, from: number, to: number): Columns {
    return {
        time: d.time.subarray(from, to + 1),
        open: d.open.subarray(from, to + 1),
        high: d.high.subarray(from, to + 1),
        low: d.low.subarray(from, to + 1),
        close: d.close.subarray(from, to + 1),
        volume: d.volume.subarray(from, to + 1),
        length: to - from + 1,
    };
}

export interface WalkForwardWindow {
    trainFrom: number;
    trainTo: number;
    testFrom: number;
    testTo: number;
    best: Params;
    inSample: Metrics;
    outSample: Metrics;
    trades: Trade[];
}

export interface WalkForwardResult {
    windows: WalkForwardWindow[];
    /** Out-of-sample trades stitched together, re-based on one account. */
    oosTrades: Trade[];
    oosNetProfit: number;
    oosNetProfitPct: number;
    oosWinRate: number;
    oosProfitFactor: number;
    /** OOS annualised return ÷ IS annualised return (≥ 0.5 is usually considered robust). */
    efficiency: number;
}

/**
 * Rolling walk-forward: optimise on `trainBars`, trade the next `testBars` with the winner,
 * slide by `testBars`. Indicators warm up on the train slice so test trades are realistic.
 */
export function walkForward(
    def: StrategyDef,
    d: Columns,
    spec: OptimizeSpec & { windows: number; trainRatio: number; anchored?: boolean },
    onProgress?: (done: number, total: number) => void,
): WalkForwardResult {
    const n = d.length;
    const k = Math.max(1, spec.windows);
    const testBars = Math.floor((n * (1 - spec.trainRatio)) / k);
    const trainBars = Math.floor(n * spec.trainRatio);
    const windows: WalkForwardWindow[] = [];
    for (let w = 0; w < k; w++) {
        const testFrom = trainBars + w * testBars;
        const testTo = w === k - 1 ? n - 1 : testFrom + testBars - 1;
        const trainFrom = spec.anchored ? 0 : testFrom - trainBars;
        const trainTo = testFrom - 1;
        if (testFrom >= n || trainFrom < 0) break;
        const train = sliceColumns(d, trainFrom, trainTo);
        const rows = optimize(def, train, { ...spec, maxRuns: spec.maxRuns ?? 300 });
        const best = rows[0]?.params ?? defaultParams(def);
        const full = sliceColumns(d, trainFrom, testTo);
        const oos = runBacktest(def, full, { params: best, settings: { ...(spec.settings ?? {}), dateFrom: d.time[testFrom], dateTo: d.time[testTo] } });
        windows.push({ trainFrom, trainTo, testFrom, testTo, best, inSample: rows[0]?.metrics ?? oos.metrics, outSample: oos.metrics, trades: oos.trades.filter((t) => !t.open) });
        onProgress?.(w + 1, k);
    }
    const oosTrades = windows.flatMap((w) => w.trades);
    const cap = spec.settings?.initialCapital ?? 10_000;
    const net = windows.reduce((s, w) => s + w.outSample.all.netProfitPct, 0);
    const gp = oosTrades.filter((t) => t.pnl > 0).reduce((s, t) => s + t.pnlPct, 0);
    const gl = -oosTrades.filter((t) => t.pnl < 0).reduce((s, t) => s + t.pnlPct, 0);
    const isAnn = windows.reduce((s, w) => s + w.inSample.all.netProfitPct / Math.max(1, w.trainTo - w.trainFrom), 0);
    const oosAnn = windows.reduce((s, w) => s + w.outSample.all.netProfitPct / Math.max(1, w.testTo - w.testFrom), 0);
    return {
        windows,
        oosTrades,
        oosNetProfit: (net / 100) * cap,
        oosNetProfitPct: net,
        oosWinRate: oosTrades.length ? (oosTrades.filter((t) => t.pnl > 0).length / oosTrades.length) * 100 : 0,
        oosProfitFactor: gl > 0 ? gp / gl : gp > 0 ? Infinity : 0,
        efficiency: isAnn > 0 ? oosAnn / isAnn : 0,
    };
}

/** How much a result's quality survives small parameter changes (0..1). */
export function neighborhoodStability(def: StrategyDef, d: Columns, best: Params, obj: Objective, settings?: Partial<BacktestSettings>, samples = 8): number {
    const ref = objectiveValue(runBacktest(def, d, { params: best, settings, lean: true }).metrics, obj);
    if (!(ref > 0)) return 0;
    let ok = 0;
    for (let i = 0; i < samples; i++) {
        const p = mutateParams(def, best, Math.random, 0.5);
        const v = objectiveValue(runBacktest(def, d, { params: p, settings, lean: true }).metrics, obj);
        if (v > ref * 0.5) ok++;
    }
    return ok / samples;
}

export type { BacktestResult };
