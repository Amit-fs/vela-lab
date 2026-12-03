import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, watchFile } from 'node:fs';
import { HOME, P, hasConfig, readConfig, writeConfig } from './paths';
import { serverPort, startSearch, startServer, status, stop } from './daemon';
import { serve } from './server';
import { runMcp } from './mcp';
import { color as c, connectClaudeCode, connectClaudeDesktop, connectTradingView, setup } from './setup';
import { tvShow } from './tv';

const HELP = `${c.b('vela-lab')} — always-on crypto strategy search with a local UI

  vela-lab              first run: setup wizard, then start
  vela-lab setup        connect Claude + TradingView, choose symbols
  vela-lab start        start search + UI in the background, print local URL
  vela-lab stop         stop everything
  vela-lab status       progress, best strategy, connections
  vela-lab open         open the UI in your browser
  vela-lab logs [-f]    search log
  vela-lab tv           (re)connect TradingView Desktop
  vela-lab tv XRPUSDT 60   show a market on TradingView
  vela-lab claude       (re)connect Claude Code / Desktop
  vela-lab mcp          MCP stdio server (used by Claude)

  data: ${HOME}`;

const openUrl = (u: string) => spawn(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open', process.platform === 'win32' ? ['/c', 'start', '', u] : [u], { detached: true, stdio: 'ignore' }).unref();

async function waitServer(): Promise<string> {
    for (let k = 0; k < 40; k++) {
        try {
            const u = `http://127.0.0.1:${serverPort()}`;
            if ((await fetch(u + '/api/status', { signal: AbortSignal.timeout(500) })).ok) return u;
        } catch {}
        await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`UI server did not start — see ${P.serverOut}`);
}

async function start(noOpen = false): Promise<void> {
    startSearch();
    startServer();
    const url = await waitServer();
    console.log(`\n${c.g('●')} Search running in the background ${c.d('(survives closing this terminal)')}`);
    console.log(`${c.g('●')} Local UI: ${c.b(url)}\n`);
    console.log(c.d('  vela-lab status · vela-lab logs -f · vela-lab stop'));
    if (!noOpen && readConfig().openBrowser) openUrl(url);
}

async function printStatus(): Promise<void> {
    const s = await status();
    const p = (s.progress ?? {}) as Record<string, any>;
    console.log(`${c.b('Search')}   ${s.searchRunning ? c.g('running') : c.r('stopped')}${p.phase === 'data' ? ` · ${p.detail} (${p.done}/${p.total})` : p.batch ? ` · batch ${p.batch} · ${Number(p.evals).toLocaleString()} evals · ${p.verified} verified` : ''}`);
    if (p.best) console.log(`${c.b('Best')}     ${p.best.name} ${p.best.symbol} ${p.best.tf} · score ${p.best.score} · OOS ${p.best.oos}%`);
    console.log(`${c.b('UI')}       ${s.serverRunning ? c.g(s.url) : c.r('stopped')}`);
    const cfg = readConfig();
    console.log(`${c.b('Claude')}   code ${cfg.claude.code ? c.g('✓') : c.d('–')} · desktop ${cfg.claude.desktop ? c.g('✓') : c.d('–')}`);
    console.log(`${c.b('TradingView')} ${!s.tradingview.enabled ? c.d('not set up') : s.tradingview.connected ? c.g('connected') : c.y('offline (run `vela-lab tv`)')}`);
    console.log(c.d(`data: ${s.home}`));
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
    case undefined:
        if (!hasConfig()) await setup();
        await start();
        break;
    case 'setup':
        await setup();
        if (process.stdin.isTTY) await start();
        break;
    case 'start':
        await start(rest.includes('--no-open'));
        break;
    case 'stop':
        console.log(`search ${stop('search') ? 'stopped' : 'not running'} · UI ${stop('server') ? 'stopped' : 'not running'}`);
        break;
    case 'restart':
        stop('search');
        stop('server');
        await new Promise((r) => setTimeout(r, 800));
        await start(true);
        break;
    case 'status':
        await printStatus();
        break;
    case 'open':
        startServer();
        openUrl(await waitServer());
        break;
    case 'logs': {
        const show = () => existsSync(P.log) && process.stdout.write(readFileSync(P.log, 'utf8').split('\n').slice(-30).join('\n') + '\n');
        show();
        if (rest.includes('-f')) {
            let size = existsSync(P.log) ? statSync(P.log).size : 0;
            watchFile(P.log, { interval: 1000 }, (cur) => {
                if (cur.size > size) process.stdout.write(readFileSync(P.log, 'utf8').slice(size));
                size = cur.size;
            });
        }
        break;
    }
    case 'tv': {
        const cfg = readConfig();
        if (rest[0]) {
            console.log('Showing', await tvShow(cfg.tradingview.port, rest[0], rest[1] ?? '240'));
            break;
        }
        cfg.tradingview.enabled = true;
        writeConfig(cfg);
        console.log((await connectTradingView(cfg)) ? c.g('✓ TradingView connected') : c.y('TradingView not connected yet'));
        break;
    }
    case 'claude': {
        const cfg = readConfig();
        cfg.claude.code = connectClaudeCode();
        console.log(cfg.claude.code ? c.g('✓ Claude Code connected') : c.d('Claude Code CLI not found'));
        if (rest.includes('--desktop')) console.log(c.g('✓ Claude Desktop configured: ') + connectClaudeDesktop()), (cfg.claude.desktop = true);
        writeConfig(cfg);
        break;
    }
    case 'mcp':
        runMcp();
        break;
    case '__serve':
        serve();
        break;
    case '-v':
    case '--version':
        console.log('0.1.0');
        break;
    default:
        console.log(HELP);
}
