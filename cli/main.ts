import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, watchFile } from 'node:fs';
import { HOME, P, hasConfig, readConfig, writeConfig } from './paths';
import { serverPort, startLoop, startSearch, startServer, status, stop } from './daemon';
import { serve } from './server';
import { runMcp } from './mcp';
import { color as c, connectClaudeCode, connectClaudeDesktop, connectTradingView, connectVela, importVela, setup } from './setup';
import { tvShow } from './tv';

const HELP = `${c.b('vela-lab')} — Backtest loop: invents new strategies and has LuxAlgo Vela test them until one meets your goals

  vela-lab              first run: setup wizard, then start
  vela-lab setup        connect Claude + Vela, set market and goals
  vela-lab start        start the Backtest loop + local UI (stops itself when a strategy passes)
  vela-lab stop         stop everything
  vela-lab status       loop progress, connections
  vela-lab open         open the UI in your browser
  vela-lab logs [-f]    loop log
  vela-lab vela         open / sign in to vela.luxalgo.com (separate browser profile)
  vela-lab vela --import [dia|chrome|brave…] [--profile "Profile 1"]
                        copy your existing browser profile so Vela opens signed in
  vela-lab loop ETHUSDT.P 60   start a loop for another market / timeframe
  vela-lab search       legacy: always-on parameter search over the built-in strategies
  vela-lab tv           (re)connect TradingView Desktop (optional)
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
    startLoop();
    startServer();
    const url = await waitServer();
    const cfg = readConfig();
    console.log(`\n${c.g('●')} Backtest loop running in the background on ${c.b(cfg.loop.symbol + ' ' + cfg.loop.timeframe)} ${c.d(cfg.vela.enabled ? '(tested in Vela Quant /loop)' : '(local only — run `vela-lab vela` to test in Vela)')}`);
    console.log(`${c.g('●')} Local UI: ${c.b(url)}\n`);
    console.log(c.d('  It stops by itself once a strategy meets every goal.  vela-lab status · vela-lab logs -f · vela-lab stop'));
    if (!noOpen && readConfig().openBrowser) openUrl(url);
}

async function printStatus(): Promise<void> {
    const s = await status();
    const lp = (s.loop ?? {}) as Record<string, any>;
    console.log(`${c.b('Loop')}     ${s.loopRunning ? c.g('running') : c.d(lp.status ?? 'not started')}${lp.round ? ` · round ${lp.round}` : ''}${lp.message ? ' · ' + lp.message : ''}`);
    if (lp.winner) console.log(`${c.b('Found')}    ${lp.winner.vela?.best ?? lp.winner.seed?.name}${lp.winner.chatUrl ? ' · ' + lp.winner.chatUrl : ''}`);
    if (s.searchRunning) console.log(`${c.b('Search')}   ${c.g('running')} (legacy)`);
    console.log(`${c.b('UI')}       ${s.serverRunning ? c.g(s.url) : c.r('stopped')}`);
    const cfg = readConfig();
    console.log(`${c.b('Claude')}   code ${cfg.claude.code ? c.g('✓') : c.d('–')} · desktop ${cfg.claude.desktop ? c.g('✓') : c.d('–')}`);
    console.log(`${c.b('Vela')}     ${!s.vela.enabled ? c.d('not set up (run `vela-lab vela`)') : !s.vela.connected ? c.y('Vela window closed (run `vela-lab vela`)') : s.vela.signedIn ? c.g('connected, signed in') : c.y('open, not signed in')}`);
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
        console.log(`loop ${stop('loop') ? 'stopped' : 'not running'} · search ${stop('search') ? 'stopped' : 'not running'} · UI ${stop('server') ? 'stopped' : 'not running'}`);
        break;
    case 'vela': {
        const cfg = readConfig();
        const i = rest.indexOf('--import');
        if (i >= 0) {
            const p = rest.indexOf('--profile');
            const name = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[i + 1] : undefined;
            if (!(await importVela(cfg, name, p >= 0 ? rest[p + 1] : undefined))) process.exit(1);
            writeConfig(cfg);
        }
        cfg.vela.enabled = await connectVela(cfg);
        writeConfig(cfg);
        break;
    }
    case 'loop': {
        const cfg = readConfig();
        if (rest[0]) cfg.loop.symbol = rest[0].toUpperCase();
        if (rest[1]) cfg.loop.timeframe = rest[1];
        writeConfig(cfg);
        stop('loop');
        await new Promise((r) => setTimeout(r, 500));
        await start(true);
        break;
    }
    case 'search':
        startSearch();
        console.log('legacy search started (leaderboard in the UI)');
        break;
    case 'restart':
        stop('loop');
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
        const LOG = P.loopLog;
        const show = () => existsSync(LOG) && process.stdout.write(readFileSync(LOG, 'utf8').split('\n').slice(-30).join('\n') + '\n');
        show();
        if (rest.includes('-f')) {
            let size = existsSync(LOG) ? statSync(LOG).size : 0;
            watchFile(LOG, { interval: 1000 }, (cur) => {
                if (cur.size > size) process.stdout.write(readFileSync(LOG, 'utf8').slice(size));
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
        console.log('0.2.3');
        break;
    default:
        console.log(HELP);
}
