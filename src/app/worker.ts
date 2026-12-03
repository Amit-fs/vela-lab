/// <reference lib="webworker" />
import { resolveStrategy } from '../vela/engine';
import { toColumns, runBacktest } from '../bt/backtest';
import { optimize, walkForward, type OptimizeSpec } from '../bt/optimize';
import { monteCarlo } from '../bt/montecarlo';
import type { Bar, BacktestSettings, Params } from '../bt/types';

export type WorkerReq =
    | { kind: 'optimize'; source: string; bars: Bar[]; spec: OptimizeSpec }
    | { kind: 'walkforward'; source: string; bars: Bar[]; spec: OptimizeSpec & { windows: number; trainRatio: number; anchored?: boolean } }
    | { kind: 'montecarlo'; source: string; bars: Bar[]; params: Params; settings: Partial<BacktestSettings>; runs: number; method: 'shuffle' | 'bootstrap' };

let cancelled = false;

self.onmessage = (ev: MessageEvent<WorkerReq | { kind: 'cancel' }>) => {
    const req = ev.data;
    if (req.kind === 'cancel') {
        cancelled = true;
        return;
    }
    cancelled = false;
    try {
        const def = resolveStrategy(req.source);
        const d = toColumns(req.bars);
        if (req.kind === 'optimize') {
            const rows = optimize(def, d, req.spec, (done, total, best) => {
                self.postMessage({ type: 'progress', done, total, best: best ? { params: best.params, value: best.value } : undefined });
                return !cancelled;
            });
            // Strip heavy fields; keep what the table + heatmap need.
            self.postMessage({ type: 'done', kind: 'optimize', rows: rows.slice(0, 3000).map((r) => ({ params: r.params, value: r.value, m: slim(r.metrics) })) });
        } else if (req.kind === 'walkforward') {
            const wf = walkForward(def, d, req.spec, (done, total) => self.postMessage({ type: 'progress', done, total }));
            self.postMessage({
                type: 'done',
                kind: 'walkforward',
                wf: {
                    ...wf,
                    oosTrades: wf.oosTrades,
                    windows: wf.windows.map((w) => ({ ...w, inSample: slim(w.inSample), outSample: slim(w.outSample), trades: [], from: req.bars[w.testFrom].time, to: req.bars[w.testTo].time })),
                },
            });
        } else {
            const r = runBacktest(def, d, { params: req.params, settings: req.settings });
            const mc = monteCarlo(r.trades, { runs: req.runs, method: req.method });
            self.postMessage({ type: 'done', kind: 'montecarlo', mc, trades: r.trades.filter((t) => !t.open).length });
        }
    } catch (e) {
        self.postMessage({ type: 'error', message: (e as Error).message });
    }
};

function slim(m: import('../bt/types').Metrics) {
    return {
        net: m.all.netProfit,
        netPct: m.all.netProfitPct,
        trades: m.all.totalTrades,
        winRate: m.all.percentProfitable,
        pf: m.all.profitFactor,
        dd: m.maxDrawdownPct,
        sharpe: m.sharpe,
        sortino: m.sortino,
        cagr: m.cagr,
        avgTrade: m.all.avgTrade,
    };
}
