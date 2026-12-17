import { ranked, readStrategies, readTries, type BestTry, type FoundStrategy } from './strategies';
import { spawn } from 'node:child_process';
import { openSync, writeFileSync, rmSync } from 'node:fs';
import { BIN, HOME, LOOP_BIN, P, SEARCH_BIN, pidAlive, readConfig, readJson } from './paths';
import { velaConnected, velaSignedIn } from './vela';
import { tvConnected } from './tv';

export function startSearch(): number {
    const running = pidAlive(P.searchPid);
    if (running) return running;
    const cfg = readConfig();
    const out = openSync(P.log.replace('.log', '.out'), 'a');
    const child = spawn(process.execPath, [SEARCH_BIN], {
        detached: true,
        stdio: ['ignore', out, out],
        env: { ...process.env, VELA_HOME: HOME, ...(cfg.symbols ? { SYMBOLS: cfg.symbols } : {}) },
        windowsHide: true,
    });
    child.unref();
    writeFileSync(P.searchPid, String(child.pid));
    // Keep the Mac awake while the search runs.
    if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(child.pid)], { detached: true, stdio: 'ignore' }).unref();
    return child.pid!;
}

/** Start the Backtest Loop (local idea search → Vela Quant /loop) — stops by itself once a strategy passes. */
export function startLoop(): number {
    const running = pidAlive(P.loopPid);
    if (running) return running;
    const out = openSync(P.loopLog.replace('.log', '.out'), 'a');
    const child = spawn(process.execPath, [LOOP_BIN], { detached: true, stdio: ['ignore', out, out], env: { ...process.env, VELA_HOME: HOME }, windowsHide: true });
    child.unref();
    writeFileSync(P.loopPid, String(child.pid));
    if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(child.pid)], { detached: true, stdio: 'ignore' }).unref();
    return child.pid!;
}

export function startServer(): number {
    const running = pidAlive(P.serverPid);
    if (running) return running;
    const out = openSync(P.serverOut, 'a');
    const child = spawn(process.execPath, [BIN, '__serve'], { detached: true, stdio: ['ignore', out, out], env: { ...process.env, VELA_HOME: HOME }, windowsHide: true });
    child.unref();
    writeFileSync(P.serverPid, String(child.pid));
    return child.pid!;
}

export function stop(which: 'search' | 'server' | 'loop'): boolean {
    const file = which === 'search' ? P.searchPid : which === 'loop' ? P.loopPid : P.serverPid;
    const pid = pidAlive(file);
    rmSync(file, { force: true });
    if (!pid) return false;
    try {
        process.kill(pid);
    } catch {}
    return true;
}

export interface Status {
    searchRunning: boolean;
    serverRunning: boolean;
    url: string;
    progress: Record<string, unknown> | null;
    leaderboard: { updatedAt: string; evaluations: number; verifiedCount: number; entries: number } | null;
    tradingview: { enabled: boolean; connected: boolean; port: number };
    vela: { enabled: boolean; connected: boolean; signedIn: boolean; port: number };
    loopRunning: boolean;
    loop: Record<string, unknown> | null;
    strategies: FoundStrategy[];
    tries: BestTry[];
    home: string;
}
export async function status(): Promise<Status> {
    const cfg = readConfig();
    const lb = readJson<{ updatedAt: string; evaluations: number; verifiedCount: number; entries: unknown[] }>(P.leaderboard);
    return {
        searchRunning: !!pidAlive(P.searchPid),
        serverRunning: !!pidAlive(P.serverPid),
        url: `http://127.0.0.1:${serverPort()}`,
        progress: readJson(P.progress),
        leaderboard: lb ? { updatedAt: lb.updatedAt, evaluations: lb.evaluations, verifiedCount: lb.verifiedCount, entries: lb.entries.length } : null,
        tradingview: { enabled: cfg.tradingview.enabled, connected: cfg.tradingview.enabled ? await tvConnected(cfg.tradingview.port) : false, port: cfg.tradingview.port },
        vela: { enabled: cfg.vela.enabled, ...(await velaState(cfg.vela.port)), port: cfg.vela.port },
        loopRunning: !!pidAlive(P.loopPid),
        loop: readJson(P.loop),
        strategies: ranked(readStrategies()),
        tries: readTries(),
        home: HOME,
    };
}
export const serverPort = (): number => readJson<{ port: number }>(P.serverPid + '.json')?.port ?? readConfig().port;

async function velaState(port: number): Promise<{ connected: boolean; signedIn: boolean }> {
    const connected = await velaConnected(port);
    return { connected, signedIn: connected ? await velaSignedIn(port).catch(() => false) : false };
}
