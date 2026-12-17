// Minimal MCP stdio server so Claude (Code / Desktop) can read results, run backtests and drive TradingView.
import { createInterface } from 'node:readline';
import { P, readConfig, readJson } from './paths';
import { startLoop, startSearch, startServer, status, stop } from './daemon';
import { writeConfig } from './paths';
import { tvShow } from './tv';
import { BUILTIN_STRATEGIES, getStrategy } from '../src/bt/strategies';
import { fetchBinanceBars } from '../src/bt/data';
import { runBacktest } from '../src/bt/backtest';
import type { Params } from '../src/bt/types';

const VERSION = '0.3.3';
type Args = Record<string, unknown>;
const tools: Array<{ name: string; description: string; inputSchema: object; run: (a: Args) => Promise<unknown> }> = [
    {
        name: 'vela_loop',
        description: 'Backtest loop: LuxAlgo Vela Quant /loop invents and backtests new strategies in the user\'s browser until one meets every goal, then stop. action=start (optionally with symbol e.g. ETHUSDT.P, timeframe 15/60/240/1D and goals), status, or stop.',
        inputSchema: { type: 'object', required: ['action'], properties: { action: { type: 'string', enum: ['start', 'status', 'stop'] }, symbol: { type: 'string' }, timeframe: { type: 'string' }, minNetPct: { type: 'number' }, minPf: { type: 'number' }, maxDdPct: { type: 'number' }, minTrades: { type: 'number' }, minTradesOos: { type: 'number' }, maxPbo: { type: 'number' }, direction: { type: 'string', enum: ['both', 'long', 'short'] }, target: { type: 'number' }, maxRounds: { type: 'number' } } },
        run: async (a) => {
            if (a.action === 'stop') return { stopped: stop('loop') };
            if (a.action === 'start') {
                const c = readConfig();
                for (const k of ['symbol', 'timeframe', 'minNetPct', 'minPf', 'maxDdPct', 'minTrades', 'minTradesOos', 'maxPbo', 'direction', 'target', 'maxRounds'] as const) if (a[k] != null) (c.loop as any)[k] = k === 'symbol' ? String(a[k]).toUpperCase() : a[k];
                writeConfig(c);
                stop('loop');
                await new Promise((r) => setTimeout(r, 400));
                startLoop();
                startServer();
            }
            const s = await status();
            const l = (s.loop ?? {}) as Record<string, any>;
            return { running: s.loopRunning, status: l.status, message: l.message, round: l.round, found: s.strategies.slice(0, 10), winner: l.winner ? { strategy: l.winner.vela?.best, criteria: l.winner.vela?.criteria, description: l.winner.vela?.description, velaChat: l.winner.chatUrl } : null, rounds: (l.rounds ?? []).map((r: any) => ({ n: r.n, idea: r.idea, velaBest: r.vela?.best, meets: r.vela?.meets, velaPassed: r.velaPassed, passed: r.passed, failedFilters: [...(r.filters?.checks ?? []), ...(r.phase2?.checks ?? [])].filter((x: any) => x.pass === false).map((x: any) => x.name) })), vela: s.vela, ui: s.url };
        },
    },
    { name: 'vela_status', description: 'Status of the strategy search (running?, progress, verified count) and the local UI URL.', inputSchema: { type: 'object', properties: {} }, run: async () => status() },
    {
        name: 'vela_leaderboard',
        description: 'Top strategies found by the search, scored on out-of-sample data. Verified = passed walk-forward + Monte Carlo + parameter-stability audit.',
        inputSchema: { type: 'object', properties: { limit: { type: 'number', default: 10 }, verifiedOnly: { type: 'boolean', default: true }, strategy: { type: 'string' }, symbol: { type: 'string' } } },
        run: async (a) => {
            const lb = readJson<{ evaluations: number; entries: Array<Record<string, any>> }>(P.leaderboard);
            if (!lb) return 'No leaderboard yet — the search has not finished its first batch. Use vela_search_control start.';
            const rows = lb.entries
                .filter((e) => (a.verifiedOnly === false || e.verified?.pass) && (!a.strategy || e.strategyId === a.strategy) && (!a.symbol || e.symbol === String(a.symbol).toUpperCase()))
                .slice(0, Number(a.limit ?? 10))
                .map(({ strategyId, strategyName, symbol, timeframe, params, risk, score, is, oos, verified }) => ({ strategyId, strategyName, symbol, timeframe, params, risk, score, is, oos, verified }));
            return { evaluations: lb.evaluations, count: rows.length, rows };
        },
    },
    { name: 'vela_strategies', description: 'List strategy families and their parameters.', inputSchema: { type: 'object', properties: {} }, run: async () => BUILTIN_STRATEGIES.map((s) => ({ id: s.id, name: s.name, description: s.description, params: s.params.map((p) => ({ key: p.key, type: p.type, default: p.default, min: (p as any).min, max: (p as any).max, options: (p as any).options })) })) },
    {
        name: 'vela_backtest',
        description: 'Backtest a strategy on Binance spot data (0.075% commission, 2 ticks slippage, conservative fills). Timeframe: 15, 60, 240, 1D, 1W.',
        inputSchema: { type: 'object', required: ['strategy', 'symbol', 'timeframe'], properties: { strategy: { type: 'string' }, symbol: { type: 'string' }, timeframe: { type: 'string' }, bars: { type: 'number', default: 5000 }, params: { type: 'object' }, risk: { type: 'object', description: 'stopLossPct / takeProfitPct / trailingStopPct' } } },
        run: async (a) => {
            const def = getStrategy(String(a.strategy));
            if (!def) throw new Error(`Unknown strategy. Options: ${BUILTIN_STRATEGIES.map((s) => s.id).join(', ')}`);
            const data = (await fetchBinanceBars(String(a.symbol).toUpperCase(), String(a.timeframe), Number(a.bars ?? 5000))).slice(0, -1);
            const r = runBacktest(def, data, { params: (a.params ?? {}) as Params, settings: { commission: { type: 'percent', value: 0.075 }, slippageTicks: 2, mintick: Math.pow(10, Math.floor(Math.log10(data.at(-1)!.close)) - 4), conservativeFills: true, risk: (a.risk ?? {}) as any } });
            const m = r.metrics;
            return { strategy: def.name, market: `${a.symbol} ${a.timeframe}`, from: new Date(m.startTime).toISOString().slice(0, 10), to: new Date(m.endTime).toISOString().slice(0, 10), netPct: +m.all.netProfitPct.toFixed(2), trades: m.all.totalTrades, winRate: +m.all.percentProfitable.toFixed(1), profitFactor: +m.all.profitFactor.toFixed(2), maxDDPct: +m.maxDrawdownPct.toFixed(2), sharpe: +m.sharpe.toFixed(3), buyHoldPct: +m.buyHoldPct.toFixed(2) };
        },
    },
    {
        name: 'vela_search_control',
        description: 'Start or stop the background strategy search (and the local UI).',
        inputSchema: { type: 'object', required: ['action'], properties: { action: { type: 'string', enum: ['start', 'stop'] } } },
        run: async (a) => {
            if (a.action === 'stop') return { stopped: stop('search') };
            startSearch();
            startServer();
            return status();
        },
    },
    {
        name: 'tradingview_show',
        description: 'Switch the TradingView Desktop chart to a symbol/timeframe (e.g. XRPUSDT, 60). Needs TradingView connected via `vela-lab tv`.',
        inputSchema: { type: 'object', required: ['symbol', 'timeframe'], properties: { symbol: { type: 'string' }, timeframe: { type: 'string' }, exchange: { type: 'string', default: 'BINANCE' } } },
        run: async (a) => {
            const c = readConfig();
            if (!c.tradingview.enabled) throw new Error('TradingView not connected. Ask the user to run `vela-lab tv`.');
            return { shown: await tvShow(c.tradingview.port, String(a.symbol), String(a.timeframe), String(a.exchange ?? 'BINANCE')) };
        },
    },
];

export function runMcp(): void {
    const send = (o: object) => process.stdout.write(JSON.stringify(o) + '\n');
    createInterface({ input: process.stdin }).on('line', async (line) => {
        let msg: { id?: number | string; method?: string; params?: any };
        try {
            msg = JSON.parse(line);
        } catch {
            return;
        }
        const { id, method, params } = msg;
        if (id === undefined) return; // notification
        const ok = (result: unknown) => send({ jsonrpc: '2.0', id, result });
        if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'vela-lab', version: VERSION } });
        if (method === 'ping') return ok({});
        if (method === 'tools/list') return ok({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
        if (method === 'tools/call') {
            const t = tools.find((x) => x.name === params?.name);
            if (!t) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown tool' } });
            try {
                const r = await t.run(params?.arguments ?? {});
                return ok({ content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r, null, 1) }] });
            } catch (e) {
                return ok({ content: [{ type: 'text', text: (e as Error).message }], isError: true });
            }
        }
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
    });
}
