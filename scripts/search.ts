// Continuous strategy discovery. Runs forever:
//  1. keeps a local cache of Binance history for a symbol × timeframe universe;
//  2. explores strategies × params × risk overlays (random + mutation of leaders);
//  3. scores each candidate in-sample (first 70 %) AND out-of-sample (last 30 %);
//  4. survivors get a walk-forward + Monte Carlo audit → "verified" flag;
//  5. writes public/leaderboard.json (read by the app's Leaderboard tab).
//
//   npm run search            # forever
//   npm run search -- --once  # one batch, for testing

import { mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchBinanceBars } from '../src/bt/data';
import { runBacktest, toColumns } from '../src/bt/backtest';
import { BUILTIN_STRATEGIES, getStrategy } from '../src/bt/strategies';
import { compositeScore, mutateParams, randomParams, walkForward, neighborhoodStability } from '../src/bt/optimize';
import { monteCarlo } from '../src/bt/montecarlo';
import type { BacktestSettings, Bar, Columns, Metrics, Params } from '../src/bt/types';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// VELA_HOME (set by the CLI) keeps all state outside the install dir.
const HOME = process.env.VELA_HOME;
const CACHE = HOME ?? join(ROOT, '.cache');
const DATA = join(CACHE, 'data');
const OUT = HOME ? join(HOME, 'leaderboard.json') : join(ROOT, 'public', 'leaderboard.json');
const STATE = join(CACHE, 'search-state.json');
const LOG = join(CACHE, 'search.log');
mkdirSync(DATA, { recursive: true });
mkdirSync(dirname(OUT), { recursive: true });

const SYMBOLS = (process.env.SYMBOLS ?? 'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,DOGEUSDT,ADAUSDT,AVAXUSDT,LINKUSDT,LTCUSDT').split(',');
const TFS: Record<string, number> = { '60': 12000, '240': 6000, '1D': 2500 };
const TRAIN = 0.7;
const ONCE = process.argv.includes('--once');
const REFRESH_MS = 6 * 3600e3;

const PROGRESS = join(CACHE, 'progress.json');
const progress = (o: Record<string, unknown>): void => {
    try {
        writeFileSync(PROGRESS, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...o }));
    } catch {}
};
const log = (msg: string): void => {
    const line = `[${new Date().toISOString()}] ${msg}`;
    console.log(line);
    appendFileSync(LOG, line + '\n');
};

interface Dataset {
    key: string;
    symbol: string;
    tf: string;
    d: Columns;
    split: number; // first OOS bar
    mintick: number;
}

async function loadDataset(symbol: string, tf: string): Promise<Dataset | null> {
    const file = join(DATA, `${symbol}_${tf}.json`);
    let bars: Bar[] | null = null;
    if (existsSync(file) && Date.now() - statSync(file).mtimeMs < REFRESH_MS) bars = JSON.parse(readFileSync(file, 'utf8'));
    if (!bars) {
        try {
            bars = await fetchBinanceBars(symbol, tf, TFS[tf]);
            bars = bars.slice(0, -1); // drop the forming bar
            writeFileSync(file, JSON.stringify(bars));
        } catch (e) {
            log(`data ${symbol} ${tf} failed: ${(e as Error).message}`);
            if (existsSync(file)) bars = JSON.parse(readFileSync(file, 'utf8'));
        }
    }
    if (!bars || bars.length < 500) return null;
    const d = toColumns(bars);
    const px = bars[bars.length - 1].close;
    const mintick = Math.pow(10, Math.floor(Math.log10(px)) - 4);
    return { key: `${symbol}:${tf}`, symbol, tf, d, split: Math.floor(bars.length * TRAIN), mintick };
}

interface Risk {
    stopLossPct?: number;
    takeProfitPct?: number;
    trailingStopPct?: number;
}

export interface Entry {
    id: string;
    strategyId: string;
    strategyName: string;
    symbol: string;
    timeframe: string;
    params: Params;
    risk: Risk;
    score: number;
    isScore: number;
    oosScore: number;
    is: Summary;
    oos: Summary;
    full: Summary;
    verified?: { wfEfficiency: number; wfOosPct: number; wfWinWindows: number; wfWindows: number; mcP5: number; mcProbProfit: number; mcDDp95: number; stability: number; pass: boolean };
    foundAt: string;
    evals: number;
}

interface Summary {
    netPct: number;
    trades: number;
    winRate: number;
    pf: number;
    maxDDPct: number;
    sharpe: number;
    sortino: number;
    cagr: number;
    buyHoldPct: number;
    from: number;
    to: number;
}

const summarize = (m: Metrics): Summary => ({
    netPct: +m.all.netProfitPct.toFixed(2),
    trades: m.all.totalTrades,
    winRate: +m.all.percentProfitable.toFixed(1),
    pf: Number.isFinite(m.all.profitFactor) ? +m.all.profitFactor.toFixed(2) : 99,
    maxDDPct: +m.maxDrawdownPct.toFixed(2),
    sharpe: +m.sharpe.toFixed(3),
    sortino: +m.sortino.toFixed(3),
    cagr: +m.cagr.toFixed(2),
    buyHoldPct: +m.buyHoldPct.toFixed(2),
    from: m.startTime,
    to: m.endTime,
});

const baseSettings = (ds: Dataset, risk: Risk): Partial<BacktestSettings> => ({
    initialCapital: 10_000,
    orderSize: { type: 'percent', value: 100 },
    commission: { type: 'percent', value: 0.075 },
    slippageTicks: 2,
    mintick: ds.mintick,
    conservativeFills: true,
    risk,
});

const RISK_CHOICES: Risk[] = [{}, {}, {}, { stopLossPct: 2 }, { stopLossPct: 5 }, { stopLossPct: 3, takeProfitPct: 9 }, { stopLossPct: 2, takeProfitPct: 6 }, { trailingStopPct: 3 }, { trailingStopPct: 6 }, { stopLossPct: 8 }];

const hash = (o: unknown): string => {
    const s = JSON.stringify(o);
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
};

function evaluate(ds: Dataset, strategyId: string, params: Params, risk: Risk): Entry | null {
    const def = getStrategy(strategyId)!;
    const st = baseSettings(ds, risk);
    const isRun = runBacktest(def, ds.d, { params, settings: { ...st, dateTo: ds.d.time[ds.split - 1] }, lean: true });
    const isScore = compositeScore(isRun.metrics, 30);
    if (!(isScore > 0)) return null;
    const oosRun = runBacktest(def, ds.d, { params, settings: { ...st, dateFrom: ds.d.time[ds.split] }, lean: true });
    const oosScore = compositeScore(oosRun.metrics, 12);
    const full = runBacktest(def, ds.d, { params, settings: st, lean: true });
    // OOS carries more weight; an OOS failure sinks the candidate.
    const score = oosScore > 0 ? 0.35 * isScore + 0.65 * oosScore : oosScore;
    return {
        id: hash([strategyId, ds.key, params, risk]),
        strategyId,
        strategyName: def.name,
        symbol: ds.symbol,
        timeframe: ds.tf,
        params,
        risk,
        score: +score.toFixed(4),
        isScore: +isScore.toFixed(4),
        oosScore: +oosScore.toFixed(4),
        is: summarize(isRun.metrics),
        oos: summarize(oosRun.metrics),
        full: summarize(full.metrics),
        foundAt: new Date().toISOString(),
        evals: 0,
    };
}

function audit(ds: Dataset, e: Entry): Entry['verified'] {
    const def = getStrategy(e.strategyId)!;
    const st = baseSettings(ds, e.risk);
    const keys = def.params.filter((p) => !p.fixed).map((p) => p.key);
    const wf = walkForward(def, ds.d, { keys, objective: 'score', minTrades: 15, maxRuns: 60, windows: 4, trainRatio: 0.6, base: e.params, settings: st });
    const full = runBacktest(def, ds.d, { params: e.params, settings: st });
    const mc = monteCarlo(full.trades, { runs: 500 });
    const stability = neighborhoodStability(def, ds.d, e.params, 'score', st, 10);
    const wins = wf.windows.filter((w) => w.outSample.all.netProfit > 0).length;
    const pass = wf.oosNetProfitPct > 0 && wins >= Math.ceil(wf.windows.length / 2) && mc.finalReturnPct.p5 > -10 && stability >= 0.4;
    return {
        wfEfficiency: +wf.efficiency.toFixed(3),
        wfOosPct: +wf.oosNetProfitPct.toFixed(2),
        wfWinWindows: wins,
        wfWindows: wf.windows.length,
        mcP5: +mc.finalReturnPct.p5.toFixed(2),
        mcProbProfit: +mc.probProfit.toFixed(1),
        mcDDp95: +mc.maxDrawdownPct.p95.toFixed(2),
        stability: +stability.toFixed(2),
        pass,
    };
}

interface State {
    evals: number;
    started: string;
    board: Entry[];
}

function loadState(): State {
    if (existsSync(STATE)) {
        try {
            return JSON.parse(readFileSync(STATE, 'utf8'));
        } catch {
            /* fresh */
        }
    }
    return { evals: 0, started: new Date().toISOString(), board: [] };
}

function save(state: State, datasets: Dataset[]): void {
    writeFileSync(STATE, JSON.stringify(state));
    const verified = state.board.filter((e) => e.verified?.pass);
    writeFileSync(
        OUT,
        JSON.stringify(
            {
                updatedAt: new Date().toISOString(),
                started: state.started,
                evaluations: state.evals,
                universe: datasets.map((d) => d.key),
                trainRatio: TRAIN,
                costs: { commissionPct: 0.075, slippageTicks: 2 },
                verifiedCount: verified.length,
                entries: state.board.slice(0, 150),
            },
            null,
            1,
        ),
    );
}

function insert(state: State, e: Entry): boolean {
    const i = state.board.findIndex((x) => x.id === e.id);
    if (i >= 0) return false;
    // Keep diversity: at most 6 entries per strategy × market.
    const same = state.board.filter((x) => x.strategyId === e.strategyId && x.symbol === e.symbol && x.timeframe === e.timeframe);
    if (same.length >= 6) {
        const worst = same.reduce((a, b) => (a.score < b.score ? a : b));
        if (worst.score >= e.score) return false;
        state.board = state.board.filter((x) => x !== worst);
    }
    state.board.push(e);
    state.board.sort((a, b) => (b.verified?.pass ? 1 : 0) - (a.verified?.pass ? 1 : 0) || b.score - a.score);
    state.board = state.board.slice(0, 400);
    return true;
}

async function main(): Promise<void> {
    const state = loadState();
    log(`search start · ${state.evals} prior evals · board ${state.board.length}`);
    let datasets: Dataset[] = [];
    let loadedAt = 0;
    let batch = 0;
    for (;;) {
        if (!datasets.length || Date.now() - loadedAt > REFRESH_MS) {
            const next: Dataset[] = [];
            const total = SYMBOLS.length * Object.keys(TFS).length;
            for (const s of SYMBOLS) for (const tf of Object.keys(TFS)) {
                progress({ phase: 'data', detail: `Loading market data ${s} ${tf}`, done: next.length, total });
                const ds = await loadDataset(s, tf);
                if (ds) next.push(ds);
            }
            if (next.length) datasets = next;
            loadedAt = Date.now();
            log(`datasets: ${datasets.map((d) => `${d.key}(${d.d.length})`).join(' ')}`);
        }
        const byKey = new Map(datasets.map((d) => [d.key, d]));
        const t0 = Date.now();
        let found = 0;
        for (let k = 0; k < 300; k++) {
            state.evals++;
            const exploit = state.board.length > 10 && Math.random() < 0.5;
            let ds: Dataset;
            let sid: string;
            let params: Params;
            let risk: Risk;
            if (exploit) {
                const top = state.board[Math.floor(Math.pow(Math.random(), 2) * Math.min(40, state.board.length))];
                const def = getStrategy(top.strategyId)!;
                // Mutate params, sometimes the risk overlay, sometimes transplant to another market.
                params = mutateParams(def, top.params);
                risk = Math.random() < 0.2 ? RISK_CHOICES[Math.floor(Math.random() * RISK_CHOICES.length)] : top.risk;
                sid = top.strategyId;
                ds = Math.random() < 0.15 ? datasets[Math.floor(Math.random() * datasets.length)] : (byKey.get(`${top.symbol}:${top.timeframe}`) ?? datasets[0]);
            } else {
                const def = BUILTIN_STRATEGIES[Math.floor(Math.random() * BUILTIN_STRATEGIES.length)];
                sid = def.id;
                params = randomParams(def);
                params.mode = ['both', 'long', 'long'][Math.floor(Math.random() * 3)];
                risk = RISK_CHOICES[Math.floor(Math.random() * RISK_CHOICES.length)];
                ds = datasets[Math.floor(Math.random() * datasets.length)];
            }
            try {
                const e = evaluate(ds, sid, params, risk);
                if (e && e.score > 0 && insert(state, e)) found++;
            } catch (err) {
                log(`eval error ${sid} ${ds.key}: ${(err as Error).message}`);
            }
        }
        // Audit up to 3 unaudited leaders per batch.
        const todo = state.board.filter((e) => !e.verified).slice(0, 3);
        for (const e of todo) {
            const ds = byKey.get(`${e.symbol}:${e.timeframe}`);
            if (!ds) continue;
            try {
                e.verified = audit(ds, e);
            } catch (err) {
                log(`audit error: ${(err as Error).message}`);
            }
        }
        state.board.sort((a, b) => (b.verified?.pass ? 1 : 0) - (a.verified?.pass ? 1 : 0) || b.score - a.score);
        save(state, datasets);
        batch++;
        const best = state.board.find((e) => e.verified?.pass) ?? state.board[0];
        log(
            `batch ${batch} · ${state.evals} evals · +${found} new · ${((Date.now() - t0) / 1000).toFixed(1)}s · board ${state.board.length} · verified ${state.board.filter((e) => e.verified?.pass).length}` +
                (best ? ` · best ${best.strategyName} ${best.symbol} ${best.timeframe} score ${best.score} OOS ${best.oos.netPct}% DD ${best.oos.maxDDPct}% PF ${best.oos.pf}${best.verified?.pass ? ' ✓' : ''}` : ''),
        );
        progress({ phase: 'search', batch, evals: state.evals, found, batchSec: +((Date.now() - t0) / 1000).toFixed(1), board: state.board.length, verified: state.board.filter((e) => e.verified?.pass).length, best: best ? { name: best.strategyName, symbol: best.symbol, tf: best.timeframe, score: best.score, oos: best.oos.netPct } : null });
        if (ONCE) break;
        await new Promise((r) => setTimeout(r, 50));
    }
}

main().catch((e) => {
    log(`fatal: ${(e as Error).stack}`);
    process.exit(1);
});
