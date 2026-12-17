// Vela Lab loop daemon: LuxAlgo Vela Quant's `/loop` invents, backtests and iterates on strategies in the
// user's signed-in Vela window until one meets every goal. Each confirmed strategy is saved to
// <VELA_HOME>/strategies.json; live state → loop.json (read by the UI, CLI and MCP).
import { appendFileSync, writeFileSync } from 'node:fs';
import { P, readConfig, writeConfig, type LoopConfig } from '../cli/paths';
import { velaConnected, velaLaunch, velaReadLoop, velaSignedIn, velaStartLoop, velaTick, velaAddToChart, velaStop, type VelaLoopView } from '../cli/vela';
import { readStrategies, readTries, type FoundStrategy } from '../cli/strategies';
import { applyFilters, dropBadMetrics, type FilterResult } from '../cli/filters';

export interface LoopRound {
    n: number;
    idea: string;
    startedAt: string;
    endedAt?: string;
    vela: VelaLoopView | null;
    /** Vela said it met every goal. */
    velaPassed?: boolean;
    /** Wrapper filters on Vela's result (Phase 1). */
    filters?: FilterResult;
    passed: boolean;
}
export interface LoopState {
    pid: number;
    status: 'starting' | 'waiting' | 'vela' | 'found' | 'exhausted' | 'stopped' | 'error';
    message: string;
    config: LoopConfig;
    startedAt: string;
    updatedAt: string;
    round: number;
    rounds: LoopRound[];
    winner: (LoopRound & { chatUrl: string }) | null;
}

const cfg = readConfig();
const L = cfg.loop;
const port = cfg.vela.port;
const TFLABEL: Record<string, string> = { '15': '15m', '60': '1h', '240': '4h', '1D': '1D' };

/** A different strategy family each round, so Vela explores instead of repeating itself. */
const IDEAS = [
    'trend-following (moving averages, breakouts, ADX filter)',
    'mean reversion (RSI / Bollinger / VWAP deviation)',
    'volatility breakout (ATR / range expansion / squeeze)',
    'momentum with a higher-timeframe trend filter',
    'market structure (swing highs/lows, break of structure, pullback entries)',
    'volume-based (OBV, volume spikes, VWAP)',
    'session / time-of-day behaviour',
    'any original idea of your own',
];

const state: LoopState = {
    pid: process.pid,
    status: 'starting',
    message: 'Starting…',
    config: L,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    round: 0,
    rounds: [],
    winner: null,
};
const save = () => {
    state.updatedAt = new Date().toISOString();
    writeFileSync(P.loop, JSON.stringify(state, null, 1));
};
const log = (m: string) => {
    const line = `[${new Date().toISOString()}] ${m}`;
    console.log(line);
    appendFileSync(P.loopLog, line + '\n');
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let stopping = false;
process.on('SIGTERM', () => (stopping = true));
process.on('SIGINT', () => (stopping = true));

async function waitUntil(fn: () => Promise<boolean>, ms: number): Promise<boolean> {
    const t0 = Date.now();
    while (Date.now() - t0 < ms && !stopping) {
        if (await fn().catch(() => false)) return true;
        await sleep(3000);
    }
    return false;
}

/** Make sure the Vela window is open and signed in — opens it if needed and waits for sign-in. */
async function ensureVela(): Promise<void> {
    if (!(await velaConnected(port))) {
        state.status = 'waiting';
        state.message = 'Opening LuxAlgo Vela…';
        save();
        if (!(await velaLaunch(port, cfg.vela.browser))) throw new Error('No Chromium browser found — install Chrome/Dia/Brave or run `vela-lab vela`');
        if (!(await waitUntil(() => velaConnected(port), 60_000))) throw new Error('Vela window did not open — quit your browser fully (Cmd+Q) and press Find strategies again');
    }
    if (!(await velaSignedIn(port).catch(() => false))) {
        state.status = 'waiting';
        state.message = 'Sign in to vela.luxalgo.com in the Vela window — waiting…';
        save();
        if (!(await waitUntil(() => velaSignedIn(port), 15 * 60_000))) throw new Error('Not signed in to vela.luxalgo.com');
    }
    if (!cfg.vela.enabled) {
        const c = readConfig();
        c.vela.enabled = true;
        writeConfig(c);
    }
}

function prompt(n: number): string {
    const tf = TFLABEL[L.timeframe] ?? L.timeframe;
    const idea = IDEAS[(n - 1) % IDEAS.length];
    const avoid = [...readStrategies().filter((s) => s.symbol === L.symbol).map((s) => s.name), ...state.rounds.map((r) => r.vela?.best).filter(Boolean)];
    const goals = `Goals: net profit ≥ ${L.minNetPct}%, profit factor ≥ ${L.minPf}, max drawdown ≤ ${L.maxDdPct}% in each window, at least ${L.minTrades} closed trades in sample and ${L.minTradesOos} out of sample, PBO ≤ ${L.maxPbo}%, commission ${L.commissionPct}% per side, ${L.slippageTicks} tick slippage. Each side traded must have profit factor ≥ ${L.minSidePf} on its own, average trade ≥ ${L.minAvgTradePct}%, and no single trade may supply more than ${L.maxLargestTradePct}% of gross profit. Always use a hard stop. Keep iterating until every goal is met in sample and out of sample.`;
    const dir = L.direction === 'long' ? 'long only' : L.direction === 'short' ? 'short only' : 'long and/or short';
    return `Find a new, original strategy for ${L.symbol} ${tf} (${dir}). Explore: ${idea}.${avoid.length ? ` Make it different from these, already tried: ${[...new Set(avoid)].slice(-12).join('; ')}.` : ''} ${goals}`;
}

async function velaRound(round: LoopRound): Promise<boolean> {
    const url = await velaStartLoop(port, prompt(round.n));
    log(`round ${round.n}: Vela loop started (${round.idea}) ${url}`);
    const crit = {
        commissionPct: L.commissionPct,
        slippageTicks: L.slippageTicks,
        minNetIs: L.minNetPct,
        minNetOos: L.minNetOosPct,
        minPfIs: L.minPf,
        minPfOos: L.minPfOos,
        maxDdIs: L.maxDdPct,
        maxDdOos: L.maxDdPct, // same drawdown cap in each window
        minTradesIs: L.minTrades,
        minTradesOos: L.minTradesOos,
        maxPbo: L.maxPbo,
        purgedCv: L.purgedCv,
        wanted: Math.max(1, L.target ?? 1),
        direction: L.direction,
    };
    const t0 = Date.now();
    let sawRunning = false;
    for (;;) {
        if (stopping) {
            await velaStop(port).catch(() => {});
            return false;
        }
        const tick = await velaTick(port, crit).catch((e) => ({ phase: 'error' as const, text: String(e), url }));
        if (tick.phase === 'error') log('vela tick error: ' + tick.text.slice(0, 300));
        const view = await velaReadLoop(port).catch(() => null);
        if (view) round.vela = view;
        if (tick.phase === 'running' || view?.running) sawRunning = true;
        state.message =
            tick.phase === 'questions'
                ? 'Vela Quant: answering setup questions'
                : tick.phase === 'plan'
                  ? 'Vela Quant: setting goals and starting the loop'
                  : view
                    ? `Vela is testing strategies · ${view.attempts} attempts${view.best ? ` · best so far: ${view.best}${view.meets ? ` (${view.meets[0]}/${view.meets[1]} goals)` : ''}` : ''}${view.timeLeft ? ` · ${view.timeLeft} left` : ''}`
                    : "Vela Quant is preparing the plan…";
        save();
        if (view && view.found >= 1) return true;
        if (sawRunning && view && !view.running) return !!view.meets && view.meets[0] === view.meets[1];
        if (Date.now() - t0 > (view?.running ? 90 : 40) * 60e3) {
            log('round timed out');
            await velaStop(port).catch(() => {});
            return false;
        }
        await sleep(10_000);
    }
}

function record(round: LoopRound): FoundStrategy {
    const v = round.vela!;
    const f = round.filters!;
    const s: FoundStrategy = {
        attempts: v.attempts,
        filters: f.checks,
        sides: v.sides,
        keptSides: f.sides,
        score: f.score,
        id: `${Date.now().toString(36)}`,
        name: v.best ?? `Strategy ${round.n}`,
        description: v.description,
        symbol: L.symbol,
        timeframe: L.timeframe,
        criteria: dropBadMetrics(v.criteria),
        url: v.url,
        foundAt: new Date().toISOString(),
    };
    writeFileSync(P.strategies, JSON.stringify([s, ...readStrategies()], null, 1));
    return s;
}

async function main() {
    const target = Math.max(1, L.target ?? 1);
    log(`loop start · ${L.symbol} ${L.timeframe} · find ${target} · LuxAlgo Vela Quant`);
    await ensureVela();
    let found = 0;
    for (let n = 1; n <= Math.max(1, L.maxRounds) && !stopping; n++) {
        await ensureVela();
        state.round = n;
        state.status = 'vela';
        const round: LoopRound = { n, idea: IDEAS[(n - 1) % IDEAS.length], startedAt: new Date().toISOString(), vela: null, passed: false };
        state.rounds.push(round);
        save();
        round.velaPassed = await velaRound(round);
        if (round.vela) round.filters = applyFilters(round.vela.criteria, L, round.vela.sides);
        // Post only if Vela passed it AND every wrapper filter passes (checked per window).
        round.passed = !!round.velaPassed && !!round.filters?.pass;
        round.endedAt = new Date().toISOString();
        if (round.velaPassed && !round.passed) log(`round ${n}: Vela passed ${round.vela?.best} but the filters rejected it: ${round.filters!.checks.filter((c) => c.pass === false).map((c) => c.name).join(', ')}`);
        save();
        if (round.passed && round.vela) {
            await velaAddToChart(port).catch(() => false);
            const s = record(round);
            found++;
            state.winner = { ...round, chatUrl: round.vela.url };
            log(`FOUND ${s.name}`);
            if (found >= target) {
                state.status = 'found';
                state.message = `New strategy: ${s.name}`;
                save();
                return;
            }
            continue;
        }
        if (round.vela?.best) {
            const v = round.vela;
            const t = { name: v.best!, description: v.description, symbol: L.symbol, timeframe: L.timeframe, idea: round.idea, attempts: v.attempts, meets: v.meets, criteria: dropBadMetrics(v.criteria), filters: round.filters?.checks, url: v.url, at: new Date().toISOString() };
            writeFileSync(P.tries, JSON.stringify([t, ...readTries()].slice(0, 50), null, 1));
        }
        if (!round.velaPassed) log(`round ${n}: no strategy met every goal (best ${round.vela?.best ?? '—'} ${round.vela?.meets?.join('/') ?? ''})`);
    }
    state.status = stopping ? 'stopped' : found ? 'found' : 'exhausted';
    state.message = stopping ? 'Stopped' : found ? `Found ${found} strategies` : `No strategy met every goal after ${L.maxRounds} rounds — loosen a goal or raise max rounds`;
    save();
}

main()
    .catch((e) => {
        state.status = 'error';
        state.message = (e as Error).message;
        save();
        log('error ' + (e as Error).stack);
    })
    .finally(() => process.exit(0));
