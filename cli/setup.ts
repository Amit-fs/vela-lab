import { createInterface } from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { BIN, HOME, readConfig, writeConfig, type Config } from './paths';
import { tvAppPath, tvConnected, tvLaunch, tvQuit, tvRunning, waitFor } from './tv';
import { browserPath, importProfile, velaConnected, velaLaunch, velaSignedIn, PROFILE } from './vela';

const c = { b: (s: string) => `\x1b[1m${s}\x1b[0m`, g: (s: string) => `\x1b[32m${s}\x1b[0m`, y: (s: string) => `\x1b[33m${s}\x1b[0m`, d: (s: string) => `\x1b[2m${s}\x1b[0m`, r: (s: string) => `\x1b[31m${s}\x1b[0m` };
export const color = c;

const rl = () => createInterface({ input: process.stdin, output: process.stdout });
/** Ctrl+C at a prompt: exit quietly instead of dumping an AbortError stack. */
async function prompt(q: string): Promise<string> {
    const r = rl();
    try {
        return await r.question(q);
    } catch (e) {
        if ((e as { code?: string }).code === 'ABORT_ERR') {
            console.log(c.d('\n  Cancelled.'));
            process.exit(130);
        }
        throw e;
    } finally {
        r.close();
    }
}
async function ask(q: string, def = true): Promise<boolean> {
    if (!process.stdin.isTTY) return false; // never change Claude/TradingView without an explicit yes
    const a = (await prompt(`${q} ${c.d(def ? '[Y/n]' : '[y/N]')} `)).trim().toLowerCase();
    return a ? a.startsWith('y') : def;
}
async function askText(q: string, def: string): Promise<string> {
    if (!process.stdin.isTTY) return def;
    const a = (await prompt(`${q} ${c.d(`[${def}]`)} `)).trim();
    return a || def;
}

const MCP_CMD = [process.execPath, BIN, 'mcp'];

function claudeCodeCli(): string | null {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8' });
    return r.status === 0 ? r.stdout.split('\n')[0].trim() : null;
}
function desktopConfigPath(): string {
    if (process.platform === 'darwin') return join(homedir(), 'Library/Application Support/Claude/claude_desktop_config.json');
    if (process.platform === 'win32') return join(process.env.APPDATA ?? '', 'Claude', 'claude_desktop_config.json');
    return join(homedir(), '.config/Claude/claude_desktop_config.json');
}

export function connectClaudeCode(): boolean {
    const cli = claudeCodeCli();
    if (!cli) return false;
    spawnSync(cli, ['mcp', 'remove', '--scope', 'user', 'vela-lab'], { stdio: 'ignore' });
    const r = spawnSync(cli, ['mcp', 'add', '--scope', 'user', 'vela-lab', '--', ...MCP_CMD], { encoding: 'utf8' });
    return r.status === 0;
}
export function connectClaudeDesktop(): string {
    const file = desktopConfigPath();
    let cfg: { mcpServers?: Record<string, unknown> } = {};
    if (existsSync(file)) {
        cfg = JSON.parse(readFileSync(file, 'utf8') || '{}');
        copyFileSync(file, file + '.vela-lab.bak');
    } else mkdirSync(dirname(file), { recursive: true });
    cfg.mcpServers = { ...(cfg.mcpServers ?? {}), 'vela-lab': { command: MCP_CMD[0], args: MCP_CMD.slice(1) } };
    writeFileSync(file, JSON.stringify(cfg, null, 2));
    return file;
}

export async function connectTradingView(cfg: Config, interactive = true): Promise<boolean> {
    const port = cfg.tradingview.port;
    if (await tvConnected(port)) return true;
    if (!tvAppPath() && process.platform !== 'darwin') {
        console.log(c.y('  TradingView Desktop not found.') + ' Install it from https://www.tradingview.com/desktop/ then run ' + c.b('vela-lab tv'));
        return false;
    }
    if (tvRunning()) {
        if (interactive && !(await ask('  TradingView is open without the debugging port. Restart it now?'))) {
            console.log(`  Later: quit TradingView and run ${c.b('vela-lab tv')}`);
            return false;
        }
        tvQuit();
        await waitFor(async () => !tvRunning(), 15000);
    }
    if (!tvLaunch(port)) {
        console.log(c.y(`  Couldn't launch TradingView. Start it manually with --remote-debugging-port=${port}`));
        return false;
    }
    process.stdout.write('  Waiting for TradingView (open any chart)…');
    const ok = await waitFor(() => tvConnected(port), 60000);
    console.log(ok ? c.g(' connected') : c.y(' not detected yet (open a chart, then `vela-lab tv`)'));
    return ok;
}

/** `vela-lab vela --import [browser] [--profile name]`: copy an existing browser profile into the Vela Lab profile. */
export async function importVela(cfg: Config, browser?: string, profile?: string): Promise<boolean> {
    try {
        const r = await importProfile(cfg.vela.port, browser, profile);
        cfg.vela.browser = r.exe;
        console.log(c.g(`  ✓ Imported ${r.browser} profile "${r.profile}"`) + c.d(` → ${PROFILE} (old one kept as .bak)`));
        return true;
    } catch (e) {
        console.log(c.y('  ' + (e as Error).message));
        return false;
    }
}

/** Open the Vela Lab Chrome window on vela.luxalgo.com and wait for the user to sign in. */
export async function connectVela(cfg: Config): Promise<boolean> {
    const port = cfg.vela.port;
    if (!(await velaLaunch(port, cfg.vela.browser))) {
        console.log(c.y('  No Chromium browser found (Chrome, Dia, Brave, Edge, Arc…). Set ') + c.b('VELA_BROWSER=/path/to/browser') + c.y(' and run ') + c.b('vela-lab vela'));
        return false;
    }
    process.stdout.write(`  Opening vela.luxalgo.com in a separate window ${c.d('(' + (browserPath(cfg.vela.browser) ?? 'browser') + ', profile ' + PROFILE + ')')}…`);
    if (!(await waitFor(() => velaConnected(port), 30000))) {
        console.log(c.y(' not detected'));
        console.log(c.d(`  Quit the browser fully (Cmd+Q) and run \`vela-lab vela\` again — it must start with --remote-debugging-port=${port}.`));
        return false;
    }
    console.log(c.g(' open'));
    const signed = async () => velaSignedIn(port).catch(() => false);
    if (!(await signed())) {
        console.log('  ' + c.b('Sign in to Vela in that window') + c.d(' (only needed once) — waiting up to 5 min…'));
        if (!(await waitFor(signed, 300000))) {
            console.log(c.y('  Not signed in yet. Run `vela-lab vela` again after signing in.'));
            return false;
        }
    }
    console.log(c.g('  ✓ Vela connected (signed in)'));
    return true;
}

export async function setup(): Promise<Config> {
    const cfg = readConfig();
    console.log(`\n${c.b('◆ Vela Lab setup')}  ${c.d('data: ' + HOME)}\n`);

    // 1. Claude
    console.log(c.b('1. Connect Claude') + c.d('  (lets Claude start/stop the loop, read results, run backtests)'));
    if (claudeCodeCli()) {
        if (await ask('  Add Vela Lab to Claude Code?')) {
            cfg.claude.code = connectClaudeCode();
            console.log(cfg.claude.code ? c.g('  ✓ Claude Code connected') + c.d(' (MCP server "vela-lab")') : c.r('  ✗ `claude mcp add` failed'));
        }
    } else console.log(c.d('  Claude Code CLI not found — skip (install: https://claude.com/claude-code)'));
    const desk = desktopConfigPath();
    if (existsSync(dirname(desk))) {
        if (await ask('  Add Vela Lab to Claude Desktop? (restart Claude Desktop afterwards)')) {
            const f = connectClaudeDesktop();
            cfg.claude.desktop = true;
            console.log(c.g('  ✓ Claude Desktop configured') + c.d(` (${f}, backup saved)`));
        }
    } else console.log(c.d('  Claude Desktop not found — skip'));

    // 2. LuxAlgo Vela (backtests run in Vela's Quant /loop, in your browser)
    console.log('\n' + c.b('2. Connect LuxAlgo Vela') + c.d('  (strategies are backtested by Vela Quant\'s Backtest loop in Chrome)'));
    if (await ask('  Connect vela.luxalgo.com?')) {
        if (await ask('  Copy your existing browser profile so Vela opens already signed in? (quit that browser first)', false)) await importVela(cfg);
        cfg.vela.enabled = await connectVela(cfg);
    }

    // 3. Loop goals
    console.log('\n' + c.b('3. Backtest loop') + c.d('  (runs until a strategy meets every goal, then stops)'));
    const L = cfg.loop;
    L.symbol = (await askText('  Market (Vela symbol)', L.symbol)).toUpperCase().trim();
    L.timeframe = (await askText('  Timeframe (15, 60, 240, 1D)', L.timeframe)).trim();
    L.minNetPct = Number(await askText('  Min net profit %', String(L.minNetPct))) || L.minNetPct;
    L.minPf = Number(await askText('  Min profit factor', String(L.minPf))) || L.minPf;
    L.maxDdPct = Number(await askText('  Max drawdown %', String(L.maxDdPct))) || L.maxDdPct;
    L.minTrades = Number(await askText('  Min closed trades', String(L.minTrades))) || L.minTrades;
    L.maxRounds = Number(await askText('  Max Vela rounds (each ≤30 min of Quant usage)', String(L.maxRounds))) || L.maxRounds;
    cfg.port = Number(await askText('  Local UI port', String(cfg.port))) || 5199;
    cfg.setupAt = new Date().toISOString();
    writeConfig(cfg);
    console.log(c.g('\n✓ Setup saved.') + c.d(` (${HOME}/config.json — re-run with \`vela-lab setup\`)`));
    return cfg;
}
export { ask };
