// CLI: npm run backtest -- <strategy-id|file.js> <SYMBOL> <TF> [bars] [key=value ...]
// e.g. npm run backtest -- donchian XRPUSDT 240 5000 entryLen=100 exitLen=5 stopLossPct=3
import { readFileSync } from 'node:fs';
import { fetchBinanceBars } from '../src/bt/data';
import { runBacktest } from '../src/bt/backtest';
import { getStrategy, BUILTIN_STRATEGIES } from '../src/bt/strategies';
import { compileStrategy } from '../src/bt/compile';
import type { BacktestSettings, Params } from '../src/bt/types';

const [sid = 'ma-cross', symbol = 'BTCUSDT', tf = '240', bars = '5000', ...kv] = process.argv.slice(2);
const def = sid.endsWith('.js') ? compileStrategy(readFileSync(sid, 'utf8')) : getStrategy(sid);
if (!def) throw new Error(`Unknown strategy. Built-ins: ${BUILTIN_STRATEGIES.map((s) => s.id).join(', ')}`);
const params: Params = {};
const risk: BacktestSettings['risk'] = {};
for (const a of kv) {
    const [k, v] = a.split('=');
    const val = v === 'true' ? true : v === 'false' ? false : isNaN(+v) ? v : +v;
    if (['stopLossPct', 'takeProfitPct', 'trailingStopPct', 'maxBarsInTrade'].includes(k)) (risk as Record<string, unknown>)[k] = val;
    else params[k] = val;
}
const data = (await fetchBinanceBars(symbol, tf, +bars)).slice(0, -1);
const r = runBacktest(def, data, { params, settings: { commission: { type: 'percent', value: 0.075 }, slippageTicks: 2, mintick: Math.pow(10, Math.floor(Math.log10(data.at(-1)!.close)) - 4), conservativeFills: true, risk } });
const m = r.metrics;
console.table({
    strategy: def.name, market: `${symbol} ${tf}`, period: `${new Date(m.startTime).toISOString().slice(0, 10)} → ${new Date(m.endTime).toISOString().slice(0, 10)}`,
    'net %': m.all.netProfitPct.toFixed(2), trades: m.all.totalTrades, 'win %': m.all.percentProfitable.toFixed(1), PF: m.all.profitFactor.toFixed(2),
    'max DD %': m.maxDrawdownPct.toFixed(2), sharpe: m.sharpe.toFixed(3), sortino: m.sortino.toFixed(3), 'CAGR %': m.cagr.toFixed(2), 'buy&hold %': m.buyHoldPct.toFixed(2),
});
