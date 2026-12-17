import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Package root (bin/ lives under it after bundling). */
export const PKG = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BIN = join(PKG, 'bin', 'vela-lab.mjs');
export const SEARCH_BIN = join(PKG, 'bin', 'search.mjs');
export const LOOP_BIN = join(PKG, 'bin', 'loop.mjs');
export const UI_DIR = join(PKG, 'dist');
export const HOME = process.env.VELA_HOME ?? join(homedir(), '.vela-lab');
mkdirSync(HOME, { recursive: true });
export const P = {
    config: join(HOME, 'config.json'),
    leaderboard: join(HOME, 'leaderboard.json'),
    progress: join(HOME, 'progress.json'),
    log: join(HOME, 'search.log'),
    searchPid: join(HOME, 'search.pid'),
    serverPid: join(HOME, 'server.pid'),
    serverOut: join(HOME, 'server.log'),
    loop: join(HOME, 'loop.json'),
    loopPid: join(HOME, 'loop.pid'),
    loopLog: join(HOME, 'loop.log'),
    strategies: join(HOME, 'strategies.json'),
    tries: join(HOME, 'tries.json'),
};

export interface Config {
    port: number;
    openBrowser: boolean;
    symbols?: string;
    tradingview: { enabled: boolean; port: number };
    vela: { enabled: boolean; port: number; /** browser executable saved by `vela-lab vela --import` */ browser?: string };
    loop: LoopConfig;
    claude: { code: boolean; desktop: boolean };
    setupAt?: string;
}
export interface LoopConfig {
    symbol: string;
    timeframe: string;
    /** Goals Vela must confirm (in-sample / out-of-sample). */
    minNetPct: number;
    minNetOosPct: number;
    minPf: number;
    minPfOos: number;
    maxDdPct: number;
    maxDdOosPct: number;
    minTrades: number;
    minTradesOos: number;
    maxPbo: number;
    commissionPct: number;
    slippageTicks: number;
    purgedCv: boolean;
    /** Vela loop rounds before giving up (each round = one Quant /loop, ≤30 min). */
    maxRounds: number;
    /** Strategies to find before the loop stops (each filtered and ranked by the wrapper). */
    target: number;
    /** Trade direction Vela may use. */
    direction: 'both' | 'long' | 'short';
    /** Wrapper filters (Phase 1), checked on in-sample and out-of-sample separately. */
    minSidePf: number;
    minAvgTradePct: number;
    maxLargestTradePct: number;
}
export const DEFAULT_LOOP: LoopConfig = {
    symbol: 'ETHUSDT.P',
    timeframe: '60',
    minNetPct: 20,
    minNetOosPct: 8,
    minPf: 1.5,
    minPfOos: 1.25,
    maxDdPct: 10,
    maxDdOosPct: 10,
    minTrades: 80,
    minTradesOos: 30,
    maxPbo: 30,
    commissionPct: 0.05,
    slippageTicks: 2,
    purgedCv: false,
    maxRounds: 8,
    target: 5,
    direction: 'both',
    minSidePf: 1.2,
    minAvgTradePct: 0.2,
    maxLargestTradePct: 35,
};
export const DEFAULT_CONFIG: Config = { port: 5199, openBrowser: true, tradingview: { enabled: false, port: 9222 }, vela: { enabled: false, port: 9333 }, loop: DEFAULT_LOOP, claude: { code: false, desktop: false } };
export const hasConfig = () => existsSync(P.config);
/** Pre-0.3.4 defaults: a saved value still equal to one of these moves to the new (Phase 1 review) default. */
const OLD_LOOP: Partial<LoopConfig> = { maxDdPct: 15, maxDdOosPct: 18, minTrades: 40, minTradesOos: 15, maxPbo: 50, commissionPct: 0.075, slippageTicks: 1, maxRounds: 6, target: 1 };
export function readConfig(): Config {
    try {
        const c = JSON.parse(readFileSync(P.config, 'utf8'));
        if (c.loop && c.loop.minSidePf == null) for (const [k, v] of Object.entries(OLD_LOOP)) if (c.loop[k] === v) delete c.loop[k];
        return { ...DEFAULT_CONFIG, ...c, tradingview: { ...DEFAULT_CONFIG.tradingview, ...c.tradingview }, vela: { ...DEFAULT_CONFIG.vela, ...c.vela }, loop: { ...DEFAULT_LOOP, ...c.loop }, claude: { ...DEFAULT_CONFIG.claude, ...c.claude } };
    } catch {
        return structuredClone(DEFAULT_CONFIG);
    }
}
export const writeConfig = (c: Config) => writeFileSync(P.config, JSON.stringify(c, null, 2));

export function readJson<T>(file: string): T | null {
    try {
        return JSON.parse(readFileSync(file, 'utf8')) as T;
    } catch {
        return null;
    }
}
export function pidAlive(file: string): number | null {
    const pid = Number(existsSync(file) ? readFileSync(file, 'utf8').trim() : NaN);
    if (!pid) return null;
    try {
        process.kill(pid, 0);
        return pid;
    } catch {
        return null;
    }
}
