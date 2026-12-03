import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Package root (bin/ lives under it after bundling). */
export const PKG = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BIN = join(PKG, 'bin', 'vela-lab.mjs');
export const SEARCH_BIN = join(PKG, 'bin', 'search.mjs');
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
};

export interface Config {
    port: number;
    openBrowser: boolean;
    symbols?: string;
    tradingview: { enabled: boolean; port: number };
    claude: { code: boolean; desktop: boolean };
    setupAt?: string;
}
export const DEFAULT_CONFIG: Config = { port: 5199, openBrowser: true, tradingview: { enabled: false, port: 9222 }, claude: { code: false, desktop: false } };
export const hasConfig = () => existsSync(P.config);
export function readConfig(): Config {
    try {
        const c = JSON.parse(readFileSync(P.config, 'utf8'));
        return { ...DEFAULT_CONFIG, ...c, tradingview: { ...DEFAULT_CONFIG.tradingview, ...c.tradingview }, claude: { ...DEFAULT_CONFIG.claude, ...c.claude } };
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
