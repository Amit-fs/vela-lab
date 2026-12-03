// TradingView Desktop bridge via the Chrome DevTools Protocol (app started with --remote-debugging-port).
import { spawn, execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import WebSocket from 'ws';

interface Target { type: string; url: string; title: string; webSocketDebuggerUrl?: string }

export async function tvTargets(port: number): Promise<Target[]> {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
    const list = (await r.json()) as Target[];
    return list.filter((t) => t.type === 'page' && /tradingview\.com/.test(t.url));
}
export async function tvConnected(port: number): Promise<boolean> {
    try {
        return (await tvTargets(port)).length > 0;
    } catch {
        return false;
    }
}

function evaluate(wsUrl: string, expression: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        const timer = setTimeout(() => (ws.terminate(), reject(new Error('CDP timeout'))), 8000);
        ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } })));
        ws.on('message', (m) => {
            const msg = JSON.parse(String(m));
            if (msg.id !== 1) return;
            clearTimeout(timer);
            ws.close();
            if (msg.result?.exceptionDetails) reject(new Error(msg.result.exceptionDetails.text ?? 'eval error'));
            else resolve(msg.result?.result?.value);
        });
        ws.on('error', (e) => (clearTimeout(timer), reject(e)));
    });
}

const TF: Record<string, string> = { '15': '15', '60': '60', '240': '240', '1D': '1D', '1W': '1W' };

/** Switch the active TradingView chart to symbol/timeframe. */
export async function tvShow(port: number, symbol: string, tf: string, exchange = 'BINANCE'): Promise<string> {
    const [t] = (await tvTargets(port)).sort((a, b) => Number(/\/chart/.test(b.url)) - Number(/\/chart/.test(a.url)));
    if (!t?.webSocketDebuggerUrl) throw new Error('No TradingView chart window found. Open a chart in TradingView Desktop.');
    const sym = symbol.includes(':') ? symbol : `${exchange}:${symbol}`;
    const res = TF[tf] ?? tf;
    const js = `(async () => {
        const api = window.TradingViewApi;
        if (!api) return 'TradingViewApi not available on this page';
        const w = api._activeChartWidgetWV?.value?.() ?? api.activeChart?.();
        if (!w) return 'no active chart';
        await new Promise((r) => w.setSymbol(${JSON.stringify(sym)}, r));
        await new Promise((r) => w.setResolution(${JSON.stringify(res)}, r));
        return 'ok';
    })()`;
    const out = String(await Promise.race([evaluate(t.webSocketDebuggerUrl, js), new Promise((r) => setTimeout(() => r('ok'), 6000))]));
    if (out !== 'ok') throw new Error(out);
    return `${sym} ${res}`;
}

export function tvAppPath(): string | null {
    const c =
        process.platform === 'darwin'
            ? ['/Applications/TradingView.app', join(homedir(), 'Applications/TradingView.app')]
            : process.platform === 'win32'
              ? [join(process.env.LOCALAPPDATA ?? '', 'Programs', 'TradingView', 'TradingView.exe'), 'C:\\Program Files\\TradingView\\TradingView.exe']
              : ['/usr/bin/tradingview', '/opt/TradingView/tradingview', '/snap/bin/tradingview'];
    return c.find((p) => existsSync(p)) ?? null;
}
export function tvRunning(): boolean {
    try {
        if (process.platform === 'win32') return /TradingView\.exe/i.test(execSync('tasklist', { encoding: 'utf8' }));
        execSync(process.platform === 'darwin' ? 'pgrep -x TradingView' : 'pgrep -fi tradingview', { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}
export function tvQuit(): void {
    try {
        if (process.platform === 'darwin') execSync(`osascript -e 'quit app "TradingView"'`);
        else if (process.platform === 'win32') execSync('taskkill /IM TradingView.exe', { stdio: 'ignore' });
        else execSync('pkill -fi tradingview', { stdio: 'ignore' });
    } catch {}
}
/** Launch TradingView Desktop with the debugging port open. */
export function tvLaunch(port: number): boolean {
    const app = tvAppPath();
    const arg = `--remote-debugging-port=${port}`;
    if (process.platform === 'darwin') spawn('open', ['-a', app ?? 'TradingView', '--args', arg], { detached: true, stdio: 'ignore' }).unref();
    else if (app) spawn(app, [arg], { detached: true, stdio: 'ignore' }).unref();
    else return false;
    return true;
}
export async function waitFor(fn: () => Promise<boolean>, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (await fn()) return true;
        await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
}
