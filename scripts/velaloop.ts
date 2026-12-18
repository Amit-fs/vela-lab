// Vela Lab loop daemon: LuxAlgo Vela Quant's `/loop` invents, backtests and iterates on strategies in the
// user's signed-in Vela window until one meets every goal. Each confirmed strategy is saved to
// <VELA_HOME>/strategies.json; live state → loop.json (read by the UI, CLI and MCP).
import { appendFileSync, writeFileSync } from 'node:fs';
import { P, readConfig, readJson, writeConfig, type LoopConfig } from '../cli/paths';
import { velaBusy, velaChatText, velaConnected, velaLaunch, velaReadLoop, velaSend, velaSignedIn, velaStartLoop, velaTick, velaAddToChart, velaStop, type VelaLoopView } from '../cli/vela';
import { readStrategies, readTries, type FoundStrategy } from '../cli/strategies';
import { applyFilters, applyPhase2, dropBadMetrics, type FilterResult, type Phase2Result } from '../cli/filters';
import { extractReport, parseReport, reportRequest, type LineupStrategy, type Report } from '../cli/report';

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
    /** Phase 2: Vela's robustness report and the checks on it. */
    report?: Omit<Report, 'raw'> | null;
    phase2?: Phase2Result;
    /** Per-round overrides from the idea (e.g. short-only on 4h). */
    timeframe?: string;
    direction?: LoopConfig['direction'];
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

interface Idea {
    text: string;
    timeframe?: string;
    direction?: LoopConfig['direction'];
}
/**
 * Parked ideas first, then the review's search directions. ADX/EMA trend designs are left out (9 of 18 rejects);
 * order flow only once real CVD/funding is available (config `orderFlow`).
 */
const IDEAS: Idea[] = [
    ...L.parked.map((p): Idea => ({
        text: `re-test the parked idea ${p}`,
        direction: /long only/i.test(p) ? 'long' : /short only/i.test(p) ? 'short' : undefined,
    })),
    { text: 'mean reversion (RSI / Bollinger / VWAP deviation back to the mean)' },
    { text: 'short-only with a fixed profit target', timeframe: '240', direction: 'short' },
    { text: 'session breakout (opening range / session high-low) without stacked filters' },
    ...(L.orderFlow ? [{ text: 'order flow from real CVD and funding rate' }] : []),
    { text: 'any original idea of your own that is not an ADX/EMA trend design' },
];
const ideaOf = (n: number) => IDEAS[(n - 1) % IDEAS.length];
const BAR_MS: Record<string, number> = { '15': 9e5, '60': 36e5, '240': 144e5, '1D': 864e5 };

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

function prompt(n: number, R: LoopConfig): string {
    const tf = TFLABEL[R.timeframe] ?? R.timeframe;
    const idea = ideaOf(n).text;
    const L = R;
    const avoid = [...readStrategies().filter((s) => s.symbol === L.symbol).map((s) => s.name), ...state.rounds.map((r) => r.vela?.best).filter(Boolean)];
    const goals = `Goals: net profit ≥ ${L.minNetPct}%, profit factor ≥ ${L.minPf}, max drawdown ≤ ${L.maxDdPct}% in each window, at least ${L.minTrades} closed trades in sample and ${L.minTradesOos} out of sample, PBO ≤ ${L.maxPbo}%, commission ${L.commissionPct}% per side, ${L.slippageTicks} tick slippage. Each side traded must have profit factor ≥ ${L.minSidePf} on its own, average trade ≥ ${L.minAvgTradePct}% after costs, no single trade may supply more than ${L.maxLargestTradePct}% of in-sample gross profit, and out of sample the profit factor without the best trade must stay ≥ ${L.minPfNoBestTradeOos}. Always use a hard stop. Keep iterating until every goal is met in sample and out of sample.`;
    const dir = L.direction === 'long' ? 'long only' : L.direction === 'short' ? 'short only' : 'long and/or short';
    const fam = L.excludeFamilies.includes('adx-ema-trend') ? ' Do not use ADX/EMA trend-following designs.' : '';
    return `Find a new, original strategy for ${L.symbol} ${tf} (${dir}). Explore: ${idea}.${fam} Stops must fill at the stop price plus slippage; charge funding on positions held over 8 hours.${avoid.length ? ` Make it different from these, already tried: ${[...new Set(avoid)].slice(-12).join('; ')}.` : ''} ${goals}`;
}

async function velaRound(round: LoopRound, L: LoopConfig): Promise<boolean> {
    const url = await velaStartLoop(port, prompt(round.n, L));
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
        // one candidate per Vela round; the wrapper collects `target` of them, filters and ranks them
        wanted: 1,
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

/** Phase 2: ask Quant (same chat) for the robustness report and wait for it. */
async function askReport(round: LoopRound, R: LoopConfig): Promise<Report | null> {
    const v = round.vela!;
    if (v.running || (await velaBusy(port).catch(() => false))) {
        await velaStop(port).catch(() => {});
        await waitUntil(async () => !(await velaBusy(port)), 120_000);
    }
    const nonce = `vl-${Date.now().toString(36)}`;
    const tf = TFLABEL[R.timeframe] ?? R.timeframe;
    if (!(await velaSend(port, reportRequest(R, v.best ?? 'the best strategy', nonce, tf)).catch(() => false))) {
        log(`round ${round.n}: could not send the report request`);
        return null;
    }
    state.message = `Vela Quant: robustness report for ${v.best} (trade list, walk-forward, stress window, ${R.crossMarkets.join('/')}, ±${R.paramShiftPct}% parameters)`;
    save();
    log(`round ${round.n}: asked Vela for the robustness report (${nonce})`);
    const t0 = Date.now();
    while (!stopping && Date.now() - t0 < 30 * 60e3) {
        await sleep(15_000);
        const text = await velaChatText(port).catch(() => '');
        const raw = extractReport(text, nonce);
        if (raw && !(await velaBusy(port).catch(() => false))) return parseReport(raw);
    }
    log(`round ${round.n}: no robustness report from Vela`);
    return null;
}

const pboOf = (round: LoopRound) => {
    const c = round.vela?.criteria.find((x) => /PBO|Overfitting/i.test(x.name));
    return Number(c?.is?.replace(/[^\d.-]/g, '')) || 0;
};

function record(round: LoopRound, R: LoopConfig): FoundStrategy {
    const v = round.vela!;
    const f = round.filters!;
    const p2 = round.phase2;
    const s: FoundStrategy = {
        id: `${Date.now().toString(36)}`,
        name: v.best ?? `Strategy ${round.n}`,
        description: v.description,
        symbol: R.symbol,
        timeframe: R.timeframe,
        criteria: dropBadMetrics(v.criteria),
        url: v.url,
        foundAt: new Date().toISOString(),
        attempts: v.attempts,
        filters: [...f.checks, ...(p2?.checks ?? [])],
        sides: p2?.sides ?? v.sides,
        keptSides: f.sides,
        score: score(round),
        family: p2?.family,
        direction: R.direction,
        report: round.report ?? null,
        annualised: p2?.annualised,
        deflated: p2?.deflated,
        overlap: p2?.overlap,
        topTrades: p2?.topTrades,
    };
    writeFileSync(P.strategies, JSON.stringify([s, ...readStrategies()], null, 1));
    return s;
}
/** Rank score: deflated out-of-sample-confirmed PF when the trade list is known, else OOS PF; discounted by PBO. */
const score = (round: LoopRound) => {
    const base = round.phase2?.deflated.deflatedPf ?? null;
    return base != null && isFinite(base) ? +(base * (1 - Math.min(100, pboOf(round)) / 100)).toFixed(3) : round.filters?.score ?? 0;
};

async function main() {
    const target = Math.max(1, L.target ?? 1);
    log(`loop start · ${L.symbol} ${L.timeframe} · find ${target} · LuxAlgo Vela Quant`);
    await ensureVela();
    let found = 0;
    const lineup = readJson<LineupStrategy[]>(P.lineup) ?? [];
    const families: string[] = [];
    for (let n = 1; n <= Math.max(1, L.maxRounds) && !stopping; n++) {
        await ensureVela();
        state.round = n;
        state.status = 'vela';
        const idea = ideaOf(n);
        const tfs = [...new Set([L.timeframe, ...(L.alsoTimeframes ?? [])])];
        const R: LoopConfig = { ...L, timeframe: idea.timeframe ?? tfs[(n - 1) % tfs.length], direction: idea.direction ?? L.direction };
        const round: LoopRound = { n, idea: idea.text, timeframe: R.timeframe, direction: R.direction, startedAt: new Date().toISOString(), vela: null, passed: false };
        state.rounds.push(round);
        save();
        round.velaPassed = await velaRound(round, R);
        if (round.vela) round.filters = applyFilters(round.vela.criteria, R, round.vela.sides);
        // Filters run in order: Phase 1 on what Vela returns first; Phase 2 (report: walk-forward, stress window,
        // BTC/SOL, ±20% parameters) only for candidates that pass it, since each report costs Quant usage.
        // Vela's own ❌ marks do not gate (it scores the short OOS window against the IS goals).
        if (round.vela?.best && round.filters?.pass && !stopping) {
            const rep = R.requireReport ? await askReport(round, R) : null;
            if (rep) {
                const { raw: _raw, ...rest } = rep;
                round.report = rest;
                // per-side figures Vela's card did not show: re-run Phase 1 with the report's
                if (!round.vela!.sides && rep.sides) round.filters = applyFilters(round.vela!.criteria, R, rep.sides);
            }
            const trials = state.rounds.reduce((a, r) => a + (r.vela?.attempts ?? 0), 0);
            round.phase2 = applyPhase2(round.vela!.criteria, round.vela!.sides, rep, `${round.vela!.best} ${round.vela!.description ?? ''}`, R, { trials, lineup, barMs: BAR_MS[R.timeframe] ?? 36e5, familiesFound: families, score: round.filters!.score });
        }
        // Post only if every wrapper filter passes (checked per window).
        const failed = [...(round.filters?.checks ?? []), ...(round.phase2?.checks ?? [])].filter((c) => c.pass === false).map((c) => c.name);
        round.passed = !!round.vela?.best && !!round.filters && !failed.length && (!R.requireReport || !!round.phase2);
        round.endedAt = new Date().toISOString();
        if (round.vela?.best && !round.passed) log(`round ${n}: ${round.vela.best} rejected by the filters: ${failed.join(', ')}`);
        save();
        if (round.passed && round.vela) {
            await velaAddToChart(port).catch(() => false);
            const s = record(round, R);
            if (round.phase2) families.push(round.phase2.family);
            found++;
            state.winner = { ...round, chatUrl: round.vela.url };
            log(`FOUND ${s.name} (score ${s.score})`);
            if (found >= target) {
                state.status = 'found';
                state.message = `Found ${found} strategies — ranked in the UI`;
                save();
                return;
            }
            continue;
        }
        if (round.vela?.best) {
            const v = round.vela;
            const t = { name: v.best!, description: v.description, symbol: R.symbol, timeframe: R.timeframe, idea: round.idea, attempts: v.attempts, meets: v.meets, criteria: dropBadMetrics(v.criteria), filters: [...(round.filters?.checks ?? []), ...(round.phase2?.checks ?? [])], url: v.url, at: new Date().toISOString() };
            writeFileSync(P.tries, JSON.stringify([t, ...readTries()].slice(0, 50), null, 1));
        }
        if (!round.vela?.best) log(`round ${n}: no strategy met every goal (best ${round.vela?.best ?? '—'} ${round.vela?.meets?.join('/') ?? ''})`);
    }
    state.status = stopping ? 'stopped' : found ? 'found' : 'exhausted';
    state.message = stopping ? 'Stopped' : found ? `Found ${found} strategies` : `No strategy passed every goal and filter after ${L.maxRounds} rounds — loosen a goal or raise max rounds`;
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
