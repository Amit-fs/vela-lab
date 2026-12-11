// Vela Lab loop daemon: invents NEW strategies locally, then has LuxAlgo Vela's Quant `/loop`
// backtest and iterate on each idea in the user's signed-in Chrome — until Vela confirms one that
// meets every goal. Then it stops. State → <VELA_HOME>/loop.json (read by the UI, CLI and MCP).
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { P, readConfig, HOME, type LoopConfig } from '../cli/paths';
import { velaConnected, velaReadLoop, velaSignedIn, velaStartLoop, velaTick, velaAddToChart, velaStop, type VelaLoopView } from '../cli/vela';
import { fetchBinanceBars } from '../src/bt/data';
import { toColumns } from '../src/bt/backtest';
import { BacktestLoop, DEFAULT_CRITERIA, makeDataset, type Discovery, type LoopStats } from '../src/bt/loop';
import type { Bar } from '../src/bt/types';

export interface LoopRound {
    n: number;
    seed: { name: string; symbol: string; timeframe: string; oosNetPct: number; oosPf: number; oosDDPct: number; source: string } | null;
    startedAt: string;
    endedAt?: string;
    vela: VelaLoopView | null;
    passed: boolean;
}
export interface LoopState {
    pid: number;
    status: 'starting' | 'local' | 'vela' | 'found' | 'exhausted' | 'stopped' | 'error';
    message: string;
    config: LoopConfig;
    startedAt: string;
    updatedAt: string;
    round: number;
    local: LoopStats | null;
    rounds: LoopRound[];
    winner: (LoopRound & { chatUrl: string }) | null;
    localDiscoveries: Array<Pick<Discovery, 'id' | 'name' | 'symbol' | 'timeframe' | 'oos' | 'is' | 'audit' | 'source' | 'foundAt'>>;
}

const cfg = readConfig();
const L = cfg.loop;
const port = cfg.vela.port;
const DATA = join(HOME, 'data');
mkdirSync(DATA, { recursive: true });
const TFLABEL: Record<string, string> = { '15': '15m', '60': '1h', '240': '4h', '1D': '1D' };
const BARS: Record<string, number> = { '15': 20000, '60': 15000, '240': 6000, '1D': 2500 };

const state: LoopState = {
    pid: process.pid,
    status: 'starting',
    message: 'Starting…',
    config: L,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    round: 0,
    local: null,
    rounds: [],
    winner: null,
    localDiscoveries: [],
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

async function bars(symbol: string, tf: string): Promise<Bar[]> {
    const file = join(DATA, `${symbol}_${tf}.json`);
    if (existsSync(file) && Date.now() - statSync(file).mtimeMs < 6 * 3600e3) return JSON.parse(readFileSync(file, 'utf8'));
    const b = (await fetchBinanceBars(symbol, tf, BARS[tf] ?? 5000)).slice(0, -1);
    writeFileSync(file, JSON.stringify(b));
    return b;
}

/** Local phase: evolve brand-new strategy genomes until one passes OOS + robustness gates. */
async function localIdea(): Promise<Discovery | null> {
    const spot = L.symbol.replace(/\.P$/i, '').replace(/^.*:/, '');
    const ds = makeDataset(spot, L.timeframe, toColumns(await bars(spot, L.timeframe)));
    const seen = new Set(state.localDiscoveries.map((d) => d.name));
    const loop = new BacktestLoop(
        [ds],
        {
            ...DEFAULT_CRITERIA,
            minOosNetPct: L.minNetOosPct,
            minOosPf: L.minPfOos,
            maxOosDDPct: L.maxDdOosPct,
            minOosTrades: L.minTradesOos,
            minIsTrades: L.minTrades,
            commissionPct: L.commissionPct,
            slippageTicks: Math.max(1, L.slippageTicks),
            target: 1,
            maxMinutes: L.localMinutes,
        },
        (e) => {
            if (e.type === 'log') log('local ' + e.msg.trim());
        },
    );
    let last = 0;
    while (!loop.done && !stopping) {
        loop.step(30);
        if (loop.found.length && seen.has(loop.found[0].name)) loop.found.length = 0;
        if (Date.now() - last > 2000) {
            last = Date.now();
            state.local = { ...loop.stats };
            state.message = `Inventing strategies locally · ${loop.stats.tested} tested · ${loop.stats.oosPass} passed out-of-sample`;
            save();
        }
        await sleep(0);
    }
    state.local = { ...loop.stats };
    const d = loop.found[0] ?? null;
    if (d) state.localDiscoveries.push({ id: d.id, name: d.name, symbol: d.symbol, timeframe: d.timeframe, oos: d.oos, is: d.is, audit: d.audit, source: d.source, foundAt: d.foundAt });
    save();
    return d;
}

function prompt(seed: Discovery | null): string {
    const tf = TFLABEL[L.timeframe] ?? L.timeframe;
    const goals = `Goals: net profit ≥ ${L.minNetPct}%, profit factor ≥ ${L.minPf}, max drawdown ≤ ${L.maxDdPct}%, at least ${L.minTrades} closed trades, commission ${L.commissionPct}% per side, ${L.slippageTicks} tick slippage. Keep iterating until every goal is met in sample and out of sample.`;
    if (!seed) return `Find a new, original strategy for ${L.symbol} ${tf} (long and/or short). ${goals}`;
    const rules = seed.source.split('\n')[1]?.replace(/^\/\/\s*/, '') ?? seed.name;
    return `Find a new, original strategy for ${L.symbol} ${tf}. Start from this idea my own search found (it passed my local out-of-sample and walk-forward checks): ${rules}. Exits use ATR(14) multiples where stated. Build it, then vary and improve it. ${goals}`;
}

async function velaRound(seed: Discovery | null, round: LoopRound): Promise<boolean> {
    const url = await velaStartLoop(port, prompt(seed));
    log(`vela round ${round.n}: started ${url}`);
    const crit = {
        commissionPct: L.commissionPct,
        slippageTicks: L.slippageTicks,
        minNetIs: L.minNetPct,
        minNetOos: L.minNetOosPct,
        minPfIs: L.minPf,
        minPfOos: L.minPfOos,
        maxDdIs: L.maxDdPct,
        maxDdOos: L.maxDdOosPct,
        minTradesIs: L.minTrades,
        minTradesOos: L.minTradesOos,
        maxPbo: L.maxPbo,
        purgedCv: L.purgedCv,
    };
    const t0 = Date.now();
    let sawRunning = false;
    for (;;) {
        if (stopping) {
            await velaStop(port).catch(() => {});
            return false;
        }
        const tick = await velaTick(port, crit).catch((e) => ({ phase: 'error' as const, text: String(e), url }));
        const view = await velaReadLoop(port).catch(() => null);
        if (view) round.vela = view;
        if (tick.phase === 'running' || view?.running) sawRunning = true;
        state.message =
            tick.phase === 'questions' ? 'Vela Quant: answering setup questions' : tick.phase === 'plan' ? 'Vela Quant: setting goals and executing the plan' : view ? `Vela loop ${view.status} · ${view.attempts} attempts · ${view.found}/${view.wanted} found${view.best ? ` · best ${view.best}${view.meets ? ` (${view.meets[0]}/${view.meets[1]} criteria)` : ''}` : ''}${view.timeLeft ? ` · ${view.timeLeft} left` : ''}` : `Vela: ${tick.phase}`;
        save();
        if (view && view.found >= 1) return true;
        if (sawRunning && view && !view.running) return view.found >= 1 || (!!view.meets && view.meets[0] === view.meets[1]);
        if (Date.now() - t0 > 40 * 60e3) {
            log('vela round timed out');
            await velaStop(port).catch(() => {});
            return false;
        }
        await sleep(10_000);
    }
}

async function main() {
    log(`loop start · ${L.symbol} ${L.timeframe} · Vela ${cfg.vela.enabled ? 'on' : 'off'}`);
    if (cfg.vela.enabled) {
        if (!(await velaConnected(port))) throw new Error('Vela is not open — run `vela-lab vela` and sign in to vela.luxalgo.com');
        if (!(await velaSignedIn(port))) throw new Error('Not signed in to vela.luxalgo.com in the Vela Lab Chrome window');
    }
    for (let n = 1; n <= Math.max(1, L.maxRounds) && !stopping; n++) {
        state.round = n;
        state.status = 'local';
        save();
        const seed = await localIdea();
        if (stopping) break;
        log(seed ? `round ${n}: local idea ${seed.name} · OOS ${seed.oos.netPct}% PF ${seed.oos.pf}` : `round ${n}: no local idea in ${L.localMinutes} min — asking Vela from scratch`);
        const round: LoopRound = {
            n,
            seed: seed ? { name: seed.name, symbol: seed.symbol, timeframe: seed.timeframe, oosNetPct: seed.oos.netPct, oosPf: seed.oos.pf, oosDDPct: seed.oos.maxDDPct, source: seed.source } : null,
            startedAt: new Date().toISOString(),
            vela: null,
            passed: false,
        };
        state.rounds.push(round);
        if (!cfg.vela.enabled) {
            // Local-only mode: a locally verified discovery ends the loop.
            if (seed) {
                round.passed = true;
                round.endedAt = new Date().toISOString();
                state.winner = { ...round, chatUrl: '' };
                state.status = 'found';
                state.message = `Found (local only): ${seed.name}`;
                save();
                return;
            }
            continue;
        }
        state.status = 'vela';
        save();
        round.passed = await velaRound(seed, round);
        round.endedAt = new Date().toISOString();
        save();
        if (round.passed) {
            await velaAddToChart(port).catch(() => false);
            state.winner = { ...round, chatUrl: round.vela?.url ?? '' };
            state.status = 'found';
            state.message = `Vela confirmed: ${round.vela?.best ?? seed?.name ?? 'strategy'} — added to your Vela chart`;
            log('FOUND ' + state.message);
            save();
            return;
        }
        log(`round ${n}: Vela did not confirm (${round.vela?.best ?? '—'} ${round.vela?.meets?.join('/') ?? ''})`);
    }
    state.status = stopping ? 'stopped' : 'exhausted';
    state.message = stopping ? 'Stopped' : `No strategy met every goal after ${L.maxRounds} rounds — loosen a goal or raise max rounds`;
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
