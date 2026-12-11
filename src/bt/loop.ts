// Backtest Loop: keeps generating NEW strategies (genomes) and backtesting them until one passes
// every gate, then stops. Evolution only ever sees the in-sample slice; the out-of-sample slice,
// walk-forward, Monte Carlo and parameter-stability checks are pure gates (never optimised on).
// Pure module — runs in a Web Worker (UI) and in Node (`npm run loop`).

import { runBacktest } from './backtest';
import { compileStrategy } from './compile';
import { compositeScore, neighborhoodStability, walkForward } from './optimize';
import { monteCarlo } from './montecarlo';
import { crossover, genomeKey, genomeName, genomeShape, genomeToSource, mutateGenome, randomGenome, type Genome } from './genome';
import type { BacktestSettings, Columns, Metrics } from './types';
import type { StrategyDef } from './strategy';

export interface LoopDataset {
    key: string;
    symbol: string;
    tf: string;
    d: Columns;
    /** First out-of-sample bar. */
    split: number;
    mintick: number;
}

export interface LoopCriteria {
    minOosNetPct: number;
    minOosPf: number;
    maxOosDDPct: number;
    minOosTrades: number;
    minIsTrades: number;
    /** OOS return must beat buy & hold over the same window. */
    beatBuyHold: boolean;
    /** Walk-forward: share of profitable OOS windows (0..1) and min efficiency. */
    minWfWinShare: number;
    minWfEfficiency: number;
    /** Monte Carlo 5th-percentile final return, %. */
    minMcP5: number;
    /** Neighbourhood stability 0..1. */
    minStability: number;
    /** Stop after this many discoveries. */
    target: number;
    /** Safety stop; 0 = no limit. */
    maxMinutes: number;
    sides: Array<'long' | 'short'>;
    commissionPct: number;
    slippageTicks: number;
}

export const DEFAULT_CRITERIA: LoopCriteria = {
    minOosNetPct: 10,
    minOosPf: 1.4,
    maxOosDDPct: 20,
    minOosTrades: 20,
    minIsTrades: 40,
    beatBuyHold: false,
    minWfWinShare: 0.75,
    minWfEfficiency: 0.4,
    minMcP5: 0,
    minStability: 0.6,
    target: 1,
    maxMinutes: 0,
    sides: ['long', 'short'],
    commissionPct: 0.075,
    slippageTicks: 2,
};

export interface Summary {
    netPct: number;
    trades: number;
    winRate: number;
    pf: number;
    maxDDPct: number;
    sharpe: number;
    cagr: number;
    buyHoldPct: number;
    from: number;
    to: number;
}
export const summarize = (m: Metrics): Summary => ({
    netPct: +m.all.netProfitPct.toFixed(2),
    trades: m.all.totalTrades,
    winRate: +m.all.percentProfitable.toFixed(1),
    pf: Number.isFinite(m.all.profitFactor) ? +m.all.profitFactor.toFixed(2) : 99,
    maxDDPct: +m.maxDrawdownPct.toFixed(2),
    sharpe: +m.sharpe.toFixed(3),
    cagr: +m.cagr.toFixed(2),
    buyHoldPct: +m.buyHoldPct.toFixed(2),
    from: m.startTime,
    to: m.endTime,
});

export interface Audit {
    wfWinWindows: number;
    wfWindows: number;
    wfOosPct: number;
    wfEfficiency: number;
    mcP5: number;
    mcProbProfit: number;
    mcDDp95: number;
    stability: number;
    /** Other markets (same timeframe) where the strategy is net profitable, out of `breadthOf`. */
    breadth: number;
    breadthOf: number;
}

export interface Discovery {
    id: string;
    name: string;
    genome: Genome;
    source: string;
    symbol: string;
    timeframe: string;
    is: Summary;
    oos: Summary;
    full: Summary;
    audit: Audit;
    foundAt: string;
    /** How many strategies had been tested when this one was found. */
    tested: number;
}

export interface Candidate {
    name: string;
    symbol: string;
    timeframe: string;
    isScore: number;
    oos: Summary;
    reason: string;
}

export interface LoopStats {
    tested: number;
    generations: number;
    isPass: number;
    oosPass: number;
    audited: number;
    found: number;
    startedAt: number;
    elapsedSec: number;
    /** Closest miss so far (best OOS among in-sample survivors). */
    closest: Candidate | null;
    rejects: Record<string, number>;
}

export type LoopEvent = { type: 'log'; msg: string } | { type: 'found'; discovery: Discovery } | { type: 'stats'; stats: LoopStats };

interface Elite {
    g: Genome;
    ds: LoopDataset;
    fit: number;
}

const hash = (s: string): string => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
};

export class BacktestLoop {
    readonly stats: LoopStats;
    readonly found: Discovery[] = [];
    private elite: Elite[] = [];
    private seen = new Set<string>();
    private foundShapes = new Set<string>();
    private stopReason = '';

    constructor(
        private readonly datasets: LoopDataset[],
        readonly criteria: LoopCriteria,
        private readonly emit: (e: LoopEvent) => void = () => {},
        private readonly rnd: () => number = Math.random,
    ) {
        if (!datasets.length) throw new Error('No market data');
        this.stats = { tested: 0, generations: 0, isPass: 0, oosPass: 0, audited: 0, found: 0, startedAt: Date.now(), elapsedSec: 0, closest: null, rejects: {} };
    }

    get done(): boolean {
        return !!this.stopReason;
    }
    get reason(): string {
        return this.stopReason;
    }
    stop(reason = 'Stopped by user'): void {
        if (!this.stopReason) this.stopReason = reason;
    }

    settings(ds: LoopDataset): Partial<BacktestSettings> {
        return {
            initialCapital: 10_000,
            orderSize: { type: 'percent', value: 100 },
            pyramiding: 1,
            commission: { type: 'percent', value: this.criteria.commissionPct },
            slippageTicks: this.criteria.slippageTicks,
            mintick: ds.mintick,
            conservativeFills: true,
            risk: {},
        };
    }

    private reject(why: string): void {
        this.stats.rejects[why] = (this.stats.rejects[why] ?? 0) + 1;
    }

    private next(): { g: Genome; ds: LoopDataset } {
        const r = this.rnd;
        const anyDs = () => this.datasets[Math.floor(r() * this.datasets.length)];
        const sides: Array<'long' | 'short'> = this.criteria.sides.length ? this.criteria.sides : ['long'];
        for (let tries = 0; tries < 20; tries++) {
            let g: Genome;
            let ds: LoopDataset;
            const x = r();
            if (this.elite.length < 8 || x < 0.35) {
                g = randomGenome(r, [...sides]);
                ds = anyDs();
            } else {
                const parent = this.elite[Math.floor(Math.pow(r(), 2) * this.elite.length)];
                if (x < 0.8) g = mutateGenome(parent.g, r);
                else g = crossover(parent.g, this.elite[Math.floor(r() * this.elite.length)].g, r);
                ds = r() < 0.15 ? anyDs() : parent.ds;
            }
            if (!sides.includes(g.side)) continue;
            const k = genomeKey(g) + ds.key;
            if (this.seen.has(k)) continue;
            this.seen.add(k);
            return { g, ds };
        }
        return { g: randomGenome(r, [...sides]), ds: anyDs() };
    }

    private addElite(e: Elite): void {
        this.elite.push(e);
        this.elite.sort((a, b) => b.fit - a.fit);
        // keep structural diversity: max 3 per shape
        const per = new Map<string, number>();
        this.elite = this.elite.filter((x) => {
            const s = genomeShape(x.g);
            const n = (per.get(s) ?? 0) + 1;
            per.set(s, n);
            return n <= 3;
        });
        if (this.elite.length > 40) this.elite.length = 40;
    }

    /** Run `n` evaluations. Returns discoveries made in this step. */
    step(n = 40): Discovery[] {
        const out: Discovery[] = [];
        const c = this.criteria;
        for (let k = 0; k < n && !this.done; k++) {
            const { g, ds } = this.next();
            this.stats.tested++;
            let def: StrategyDef;
            const source = genomeToSource(g);
            try {
                def = compileStrategy(source, 'loop');
            } catch {
                this.reject('compile');
                continue;
            }
            const st = this.settings(ds);
            // 1) in-sample — the only thing evolution optimises
            const isRun = runBacktest(def, ds.d, { settings: { ...st, dateTo: ds.d.time[ds.split - 1] }, lean: true });
            const im = isRun.metrics;
            const isScore = compositeScore(im, c.minIsTrades);
            if (im.all.totalTrades < c.minIsTrades) {
                this.reject('too few IS trades');
                continue;
            }
            if (!(isScore > 0) || im.all.netProfit <= 0) {
                this.reject('IS unprofitable');
                continue;
            }
            this.stats.isPass++;
            this.addElite({ g, ds, fit: isScore });
            // 2) out-of-sample gate (never fed back into selection)
            const oosRun = runBacktest(def, ds.d, { settings: { ...st, dateFrom: ds.d.time[ds.split] }, lean: true });
            const oos = summarize(oosRun.metrics);
            const why = oos.trades < c.minOosTrades ? 'OOS trades' : oos.netPct < c.minOosNetPct ? 'OOS return' : oos.pf < c.minOosPf ? 'OOS profit factor' : oos.maxDDPct > c.maxOosDDPct ? 'OOS drawdown' : c.beatBuyHold && oos.netPct <= oos.buyHoldPct ? 'OOS < buy&hold' : '';
            const cand: Candidate = { name: genomeName(g), symbol: ds.symbol, timeframe: ds.tf, isScore: +isScore.toFixed(3), oos, reason: why || 'auditing' };
            const cs = this.stats.closest;
            if (!cs || oos.netPct / Math.max(2, oos.maxDDPct) > cs.oos.netPct / Math.max(2, cs.oos.maxDDPct)) this.stats.closest = cand;
            if (why) {
                this.reject(why);
                continue;
            }
            const shapeKey = genomeShape(g) + ds.key;
            if (this.foundShapes.has(shapeKey)) {
                this.reject('duplicate of a discovery');
                continue;
            }
            this.stats.oosPass++;
            this.emit({ type: 'log', msg: `OOS pass → auditing: ${cand.name} · ${ds.symbol} ${ds.tf} · OOS ${oos.netPct}% PF ${oos.pf} DD ${oos.maxDDPct}% (${oos.trades} trades)` });
            // 3) robustness audit
            const audit = this.audit(def, ds);
            this.stats.audited++;
            const wfShare = audit.wfWindows ? audit.wfWinWindows / audit.wfWindows : 0;
            const fail =
                wfShare < c.minWfWinShare
                    ? `walk-forward ${audit.wfWinWindows}/${audit.wfWindows} windows`
                    : audit.wfEfficiency < c.minWfEfficiency
                      ? `WF efficiency ${audit.wfEfficiency}`
                      : audit.mcP5 < c.minMcP5
                        ? `Monte Carlo p5 ${audit.mcP5}%`
                        : audit.stability < c.minStability
                          ? `stability ${audit.stability}`
                          : '';
            if (fail) {
                this.reject('audit: ' + fail.replace(/[\d./%-]+/g, '').trim());
                this.emit({ type: 'log', msg: `  ✗ rejected (${fail})` });
                continue;
            }
            const full = summarize(runBacktest(def, ds.d, { settings: st, lean: true }).metrics);
            const disc: Discovery = {
                id: hash(source + ds.key),
                name: genomeName(g),
                genome: g,
                source,
                symbol: ds.symbol,
                timeframe: ds.tf,
                is: summarize(im),
                oos,
                full,
                audit,
                foundAt: new Date().toISOString(),
                tested: this.stats.tested,
            };
            this.foundShapes.add(shapeKey);
            this.found.push(disc);
            out.push(disc);
            this.stats.found++;
            this.emit({ type: 'log', msg: `  ✓ FOUND #${this.found.length}: ${disc.name} · ${ds.symbol} ${ds.tf}` });
            this.emit({ type: 'found', discovery: disc });
            if (this.found.length >= c.target) this.stop(`Found ${this.found.length} strateg${this.found.length === 1 ? 'y' : 'ies'} — target reached`);
        }
        this.stats.generations++;
        this.stats.elapsedSec = Math.round((Date.now() - this.stats.startedAt) / 1000);
        if (c.maxMinutes > 0 && this.stats.elapsedSec > c.maxMinutes * 60) this.stop(`Time limit (${c.maxMinutes} min) reached`);
        this.emit({ type: 'stats', stats: this.stats });
        return out;
    }

    private audit(def: StrategyDef, ds: LoopDataset): Audit {
        const st = this.settings(ds);
        const keys = def.params.map((p) => p.key);
        const wf = walkForward(def, ds.d, { keys, objective: 'score', minTrades: 10, maxRuns: 40, windows: 4, trainRatio: 0.6, settings: st });
        const full = runBacktest(def, ds.d, { settings: st });
        const mc = monteCarlo(full.trades, { runs: 500 });
        const stability = neighborhoodStability(def, ds.d, Object.fromEntries(def.params.map((p) => [p.key, p.default])), 'score', st, 10);
        const others = this.datasets.filter((x) => x.tf === ds.tf && x.key !== ds.key);
        const breadth = others.filter((o) => runBacktest(def, o.d, { settings: this.settings(o), lean: true }).metrics.all.netProfit > 0).length;
        return {
            wfWinWindows: wf.windows.filter((w) => w.outSample.all.netProfit > 0).length,
            wfWindows: wf.windows.length,
            wfOosPct: +wf.oosNetProfitPct.toFixed(2),
            wfEfficiency: +wf.efficiency.toFixed(3),
            mcP5: +mc.finalReturnPct.p5.toFixed(2),
            mcProbProfit: +mc.probProfit.toFixed(1),
            mcDDp95: +mc.maxDrawdownPct.p95.toFixed(2),
            stability: +stability.toFixed(2),
            breadth,
            breadthOf: others.length,
        };
    }
}

/** Shared helper: bars → dataset with a train/test split and a tick size guess. */
export function makeDataset(symbol: string, tf: string, d: Columns, trainRatio = 0.7): LoopDataset {
    const px = d.close[d.length - 1];
    return { key: `${symbol}:${tf}`, symbol, tf, d, split: Math.floor(d.length * trainRatio), mintick: Math.pow(10, Math.floor(Math.log10(px)) - 4) };
}
