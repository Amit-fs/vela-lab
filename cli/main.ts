import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, watchFile, writeFileSync } from 'node:fs';
import { HOME, P, hasConfig, readConfig, writeConfig } from './paths';
import { serverPort, startLoop, startSearch, startServer, status, stop } from './daemon';
import { serve } from './server';
import { runMcp } from './mcp';
import { color as c, connectClaudeCode, connectClaudeDesktop, connectTradingView, connectVela, importVela, setup } from './setup';
import { tvShow } from './tv';
import { readJson } from './paths';
import { applyFilters } from './filters';
import { parseEntriesCsv, type LineupStrategy } from './report';
import { readStrategies, readTries } from './strategies';
import { velaEval, velaReadLoop } from './vela';

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : 'dev';

const HELP = `${c.b('vela-lab')} — Backtest loop: invents new strategies and has LuxAlgo Vela test them until one meets your goals

  vela-lab              first run: setup wizard, then start
  vela-lab setup        connect Claude + Vela, set market and goals
  vela-lab start        start the Backtest loop + local UI (stops itself when a strategy passes)
  vela-lab stop         stop the loop (and the Vela run), then show stats  · --all also stops the UI
  vela-lab stats [-w]   rounds, attempts, best so far, strategies found  · -w live
  vela-lab status       loop progress, connections
  vela-lab open         open the UI in your browser
  vela-lab logs [-f]    loop log
  vela-lab vela         open / sign in to vela.luxalgo.com (separate browser profile)
  vela-lab vela --import [dia|chrome|brave…] [--profile "Profile 1"]
                        copy your existing browser profile so Vela opens signed in
  vela-lab loop ETHUSDT.P 60   start a loop for another market / timeframe
  vela-lab check [url]  re-run the filters on saved strategies and best tries, or on a Vela loop chat link
  vela-lab lineup add <name> <trades.csv> [--score x] | list | rm <name>
                        your live strategies (TradingView "List of trades" CSV) for the overlap check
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
    console.log(`\n${c.g('●')} Backtest loop running in the background on ${c.b(cfg.loop.symbol + ' ' + cfg.loop.timeframe)} ${c.d('(LuxAlgo Vela Quant /loop finds the strategies)')}`);
    console.log(`${c.g('●')} Local UI: ${c.b(url)}\n`);
    console.log(c.d('  It stops by itself once a strategy meets every goal.  vela-lab stats -w · vela-lab stop'));
    if (!noOpen && readConfig().openBrowser) openUrl(url);
}

async function printStatus(): Promise<void> {
    const s = await status();
    const lp = (s.loop ?? {}) as Record<string, any>;
    console.log(`${c.b('Loop')}     ${s.loopRunning ? c.g('running') : c.d(lp.status ?? 'not started')}${lp.round ? ` · round ${lp.round}` : ''}${lp.message ? ' · ' + lp.message : ''}`);
    if (lp.winner) console.log(`${c.b('Found')}    ${lp.winner.vela?.best}${lp.winner.chatUrl ? ' · ' + lp.winner.chatUrl : ''}`);
    if (s.searchRunning) console.log(`${c.b('Search')}   ${c.g('running')} (legacy)`);
    console.log(`${c.b('UI')}       ${s.serverRunning ? c.g(s.url) : c.r('stopped')}`);
    const cfg = readConfig();
    console.log(`${c.b('Claude')}   code ${cfg.claude.code ? c.g('✓') : c.d('–')} · desktop ${cfg.claude.desktop ? c.g('✓') : c.d('–')}`);
    console.log(`${c.b('Vela')}     ${!s.vela.enabled ? c.d('not set up (run `vela-lab vela`)') : !s.vela.connected ? c.y('Vela window closed (run `vela-lab vela`)') : s.vela.signedIn ? c.g('connected, signed in') : c.y('open, not signed in')}`);
    console.log(c.d(`data: ${s.home}`));
}

const TFL: Record<string, string> = { '15': '15m', '60': '1h', '240': '4h', '1D': '1D' };
const dur = (ms: number) => {
    const m = Math.round(ms / 60000);
    return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

/** Loop stats: market, goals, every Vela round, totals and the strategies Vela confirmed. */
async function printStats(): Promise<void> {
    const s = await status();
    const lp = (s.loop ?? null) as Record<string, any> | null;
    const cfg = readConfig();
    const L = lp?.config ?? cfg.loop;
    console.log(`\n${c.b('◆ Vela Lab')}  ${c.b(L.symbol + ' ' + (TFL[L.timeframe] ?? L.timeframe))}  ${c.d(`goals: net ≥ ${L.minNetPct}% · PF ≥ ${L.minPf} · DD ≤ ${L.maxDdPct}% · trades ≥ ${L.minTrades}/${L.minTradesOos ?? '—'} · PBO ≤ ${L.maxPbo}% · side PF ≥ ${L.minSidePf ?? '—'} · avg trade ≥ ${L.minAvgTradePct ?? '—'}% · ${L.direction ?? 'both'}`)}`);
    if (!lp) console.log(c.d('  Loop not started yet — run `vela-lab start`'));
    else {
        const end = s.loopRunning ? Date.now() : Date.parse(lp.updatedAt);
        const state = s.loopRunning ? c.g('● running') : lp.status === 'found' ? c.g('✓ found') : lp.status === 'error' ? c.r('✗ error') : c.d('■ ' + lp.status);
        console.log(`  ${state} · ${dur(end - Date.parse(lp.startedAt))} · ${lp.message ?? ''}`);
        const rounds = (lp.rounds ?? []) as any[];
        if (rounds.length) {
            console.log('\n  ' + c.d('#   idea                                   attempts  best so far                        goals   result'));
            for (const r of rounds) {
                const v = r.vela;
                const res = r.passed ? c.g('✓ found') : r.vela?.best && r.endedAt ? c.r('✗ filtered') : r.endedAt ? c.d('no') : c.y('running');
                console.log(`  ${String(r.n).padEnd(3)} ${String(r.idea ?? '').slice(0, 38).padEnd(38)} ${String(v?.attempts ?? 0).padStart(8)}  ${String(v?.best ?? '—').slice(0, 33).padEnd(33)} ${(v?.meets ? v.meets.join('/') : '—').padEnd(7)} ${res}`);
            }
            const attempts = rounds.reduce((a, r) => a + (r.vela?.attempts ?? 0), 0);
            console.log(c.d(`\n  ${rounds.length} rounds · ${attempts} strategies tested by Vela`));
        }
    }
    const found = s.strategies;
    console.log(`\n${c.b('Strategies found')} ${c.d(`(${found.length})`)}`);
    if (!found.length) console.log(c.d('  none yet'));
    for (const f of found.slice(0, 10)) {
        console.log(`  ${c.g('●')} ${c.b(f.name)}  ${c.d(`${f.symbol} ${TFL[f.timeframe] ?? f.timeframe}${f.attempts ? ` · attempt ${f.attempts}` : ''}${f.score != null ? ` · score ${f.score.toFixed(2)}` : ''} · ${new Date(f.foundAt).toLocaleString()}`)}`);
        if (f.description) console.log(c.d('    ' + f.description));
        if (f.criteria?.length) console.log('    ' + f.criteria.map((k) => `${k.name} ${k.isMet && k.oosMet ? c.g(k.oos || k.is) : c.r(k.oos || k.is)}`).join(' · '));
        if (f.sides) for (const sd of ['long', 'short'] as const) console.log(c.d(`    ${sd}${f.keptSides && !f.keptSides[sd] ? ' (off)' : ''}: IS PF ${f.sides.is?.[sd]?.pf ?? '—'} · OOS PF ${f.sides.oos?.[sd]?.pf ?? '—'}`));
        if (f.filters?.length) console.log('    ' + f.filters.map((k) => (k.pass === false ? c.r('✗ ') : k.pass ? c.g('✓ ') : c.d('– ')) + k.name).join(' · '));
        console.log(c.d('    ' + f.url));
    }
    console.log('');
}

/** Stop the loop (it also stops the Vela run in the browser), wait for it to exit, then show stats. */
async function stopAll(all: boolean): Promise<void> {
    const pid = Number(existsSync(P.loopPid) ? readFileSync(P.loopPid, 'utf8') : 0);
    const was = stop('loop');
    if (was && pid) {
        process.stdout.write(c.d('Stopping the loop and the Vela run…'));
        for (let k = 0; k < 40; k++) {
            try {
                process.kill(pid, 0);
            } catch {
                break;
            }
            await new Promise((r) => setTimeout(r, 500));
        }
        console.log('');
    }
    const srch = stop('search');
    const ui = all && stop('server');
    console.log(`loop ${was ? c.g('stopped') : c.d('not running')}${srch ? ' · search stopped' : ''}${all ? ` · UI ${ui ? 'stopped' : 'not running'}` : ''}`);
    await printStats();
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
        await stopAll(rest.includes('--all'));
        break;
    case 'stats':
        if (rest.includes('-w') || rest.includes('--watch')) {
            process.on('SIGINT', () => process.exit(0));
            for (;;) {
                process.stdout.write('\x1b[2J\x1b[H');
                await printStats();
                console.log(c.d('  refreshing every 5s · Ctrl+C to exit · `vela-lab stop` to stop the loop'));
                await new Promise((r) => setTimeout(r, 5000));
            }
        }
        await printStats();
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
    case 'check': {
        const L = readConfig().loop;
        const show = (name: string, crit: any[], sides: any) => {
            const f = applyFilters(crit, L, sides ?? null);
            console.log(`${f.pass ? c.g('✓ pass') : c.r('✗ fail')}  ${c.b(name)}${f.sides ? c.d(`  sides kept: ${[f.sides.long && 'long', f.sides.short && 'short'].filter(Boolean).join('+') || 'none'}`) : ''}`);
            for (const k of f.checks) console.log(`    ${k.pass === false ? c.r('✗') : k.pass ? c.g('✓') : c.d('–')} ${k.name.padEnd(24)} ${c.d(k.target.padEnd(28))} IS ${k.is}${k.oos ? `  OOS ${k.oos}` : ''}`);
        };
        if (rest[0]?.startsWith('http')) {
            const port = readConfig().vela.port;
            await velaEval(port, `location.href = ${JSON.stringify(rest[0])}`).catch(() => {});
            await new Promise((r) => setTimeout(r, 8000));
            const v = await velaReadLoop(port);
            if (!v) {
                console.log(c.r('No loop card found in that chat (is the Vela window open and signed in?)'));
                process.exit(1);
            }
            show(v.best ?? 'loop result', v.criteria, v.sides);
            break;
        }
        const st = readStrategies(),
            tr = readTries();
        if (!st.length && !tr.length) console.log(c.d('Nothing saved yet. Pass a Vela chat link: vela-lab check https://vela.luxalgo.com/chart/…?chat=…'));
        for (const x of st) show(x.name, x.criteria, x.sides);
        for (const x of tr) show(`${x.name} ${c.d('(best try)')}`, x.criteria, null);
        break;
    }
    case 'lineup': {
        const list = readJson<LineupStrategy[]>(P.lineup) ?? [];
        const save = (l: LineupStrategy[]) => writeFileSync(P.lineup, JSON.stringify(l));
        if (rest[0] === 'add' && rest[1] && rest[2]) {
            const entries = parseEntriesCsv(readFileSync(rest[2], 'utf8'));
            if (!entries.length) {
                console.log(c.r('No entries found in that CSV (export "List of trades" from TradingView Strategy Tester)'));
                process.exit(1);
            }
            const si = rest.indexOf('--score');
            save([...list.filter((x) => x.name !== rest[1]), { name: rest[1], entries, ...(si > 0 ? { score: Number(rest[si + 1]) } : {}) }]);
            console.log(c.g(`✓ ${rest[1]}: ${entries.length} entries`));
        } else if (rest[0] === 'rm' && rest[1]) {
            save(list.filter((x) => x.name !== rest[1]));
            console.log(c.g(`✓ removed ${rest[1]}`));
        } else {
            if (!list.length) console.log(c.d('Lineup empty. Add each live strategy: vela-lab lineup add APX apx-trades.csv'));
            for (const x of list) console.log(`  ${c.b(x.name)}  ${x.entries.length} entries${x.score != null ? ` · score ${x.score}` : ''}`);
        }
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
        console.log(VERSION);
        break;
    default:
        console.log(HELP);
}
