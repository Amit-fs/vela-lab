import { createInterface } from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { BIN, HOME, readConfig, writeConfig, type Config } from './paths';
import { tvAppPath, tvConnected, tvLaunch, tvQuit, tvRunning, waitFor } from './tv';

const c = { b: (s: string) => `\x1b[1m${s}\x1b[0m`, g: (s: string) => `\x1b[32m${s}\x1b[0m`, y: (s: string) => `\x1b[33m${s}\x1b[0m`, d: (s: string) => `\x1b[2m${s}\x1b[0m`, r: (s: string) => `\x1b[31m${s}\x1b[0m` };
export const color = c;

const rl = () => createInterface({ input: process.stdin, output: process.stdout });
async function ask(q: string, def = true): Promise<boolean> {
    if (!process.stdin.isTTY) return false; // never change Claude/TradingView without an explicit yes
    const r = rl();
    const a = (await r.question(`${q} ${c.d(def ? '[Y/n]' : '[y/N]')} `)).trim().toLowerCase();
    r.close();
    return a ? a.startsWith('y') : def;
}
async function askText(q: string, def: string): Promise<string> {
    if (!process.stdin.isTTY) return def;
    const r = rl();
    const a = (await r.question(`${q} ${c.d(`[${def}]`)} `)).trim();
    r.close();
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

export async function setup(): Promise<Config> {
    const cfg = readConfig();
    console.log(`\n${c.b('◆ Vela Lab setup')}  ${c.d('data: ' + HOME)}\n`);

    // 1. Claude
    console.log(c.b('1. Connect Claude') + c.d('  (lets Claude read the leaderboard, run backtests, drive TradingView)'));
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

    // 2. TradingView
    console.log('\n' + c.b('2. Connect TradingView Desktop') + c.d('  (one-click "TV" button on leaderboard rows)'));
    if (await ask('  Connect TradingView Desktop?', !!tvAppPath())) {
        cfg.tradingview.enabled = true;
        await connectTradingView(cfg);
    }

    // 3. Search options
    console.log('\n' + c.b('3. Search'));
    cfg.symbols = (await askText('  Binance symbols to search', cfg.symbols ?? 'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,DOGEUSDT,ADAUSDT,AVAXUSDT,LINKUSDT,LTCUSDT')).toUpperCase().replace(/\s/g, '');
    cfg.port = Number(await askText('  Local UI port', String(cfg.port))) || 5199;
    cfg.setupAt = new Date().toISOString();
    writeConfig(cfg);
    console.log(c.g('\n✓ Setup saved.') + c.d(` (${HOME}/config.json — re-run with \`vela-lab setup\`)`));
    return cfg;
}
export { ask };
