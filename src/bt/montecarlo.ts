// Monte Carlo robustness: resample / reshuffle closed-trade returns to see the range of
// equity paths and drawdowns the same edge could have produced.

import type { Trade } from './types';

export interface MonteCarloResult {
    runs: number;
    method: 'shuffle' | 'bootstrap';
    finalReturnPct: { p5: number; p25: number; p50: number; p75: number; p95: number };
    maxDrawdownPct: { p5: number; p25: number; p50: number; p75: number; p95: number };
    probProfit: number;
    probRuin: number; // equity fell below `ruinPct` of start
    /** A few sample paths (equity % per trade) for charting, plus percentile bands. */
    bands: { p5: number[]; p50: number[]; p95: number[] };
    samples: number[][];
}

const pct = (a: number[], q: number): number => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    const i = Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))));
    return s[i];
};

export function monteCarlo(trades: Trade[], opts: { runs?: number; method?: 'shuffle' | 'bootstrap'; ruinPct?: number; compounding?: boolean } = {}): MonteCarloResult {
    const runs = opts.runs ?? 1000;
    const method = opts.method ?? 'bootstrap';
    const ruin = opts.ruinPct ?? 50;
    const rets = trades.filter((t) => !t.open).map((t) => t.pnlPct / 100);
    const n = rets.length;
    const finals: number[] = [];
    const dds: number[] = [];
    const paths: number[][] = [];
    let ruined = 0;
    for (let r = 0; r < runs; r++) {
        let seq: number[];
        if (method === 'shuffle') {
            seq = [...rets];
            for (let i = n - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [seq[i], seq[j]] = [seq[j], seq[i]];
            }
        } else seq = Array.from({ length: n }, () => rets[Math.floor(Math.random() * n)]);
        let eq = 1;
        let peak = 1;
        let mdd = 0;
        let hitRuin = false;
        const path = [0];
        for (const x of seq) {
            eq = opts.compounding === false ? eq + x : eq * (1 + x);
            peak = Math.max(peak, eq);
            mdd = Math.max(mdd, (peak - eq) / peak);
            if (eq <= 1 - ruin / 100) hitRuin = true;
            path.push((eq - 1) * 100);
        }
        if (hitRuin) ruined++;
        finals.push((eq - 1) * 100);
        dds.push(mdd * 100);
        paths.push(path);
    }
    const band = (q: number) => Array.from({ length: n + 1 }, (_, i) => pct(paths.map((p) => p[i]), q));
    const q5 = (a: number[]) => ({ p5: pct(a, 0.05), p25: pct(a, 0.25), p50: pct(a, 0.5), p75: pct(a, 0.75), p95: pct(a, 0.95) });
    return {
        runs,
        method,
        finalReturnPct: q5(finals),
        maxDrawdownPct: q5(dds),
        probProfit: (finals.filter((f) => f > 0).length / Math.max(1, runs)) * 100,
        probRuin: (ruined / Math.max(1, runs)) * 100,
        bands: n ? { p5: band(0.05), p50: band(0.5), p95: band(0.95) } : { p5: [], p50: [], p95: [] },
        samples: paths.slice(0, 40),
    };
}
