// Re-test leaderboard winners with the 1-minute bar magnifier on their out-of-sample window.
//   npm run magnify -- [topN]
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fetchBinanceBars, TIMEFRAMES } from '../src/bt/data';
import { runBacktest, toColumns } from '../src/bt/backtest';
import { getStrategy } from '../src/bt/strategies';
import type { Bar } from '../src/bt/types';

const N = +(process.argv[2] ?? 6);
mkdirSync('.cache/1m', { recursive: true });
const board = JSON.parse(readFileSync('public/leaderboard.json', 'utf8'));
const picks = board.entries.filter((e: any) => e.verified?.pass && e.timeframe !== '1D').slice(0, N);

async function minuteBars(symbol: string, from: number, to: number): Promise<Bar[]> {
    const f = `.cache/1m/${symbol}_${from}_${to}.json`;
    if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
    const count = Math.ceil((to - from) / 60e3) + 10;
    const bars = (await fetchBinanceBars(symbol, '1', count, { endTime: to })).filter((b) => b.time >= from && b.time <= to);
    writeFileSync(f, JSON.stringify(bars));
    return bars;
}

const out: any[] = [];
for (const e of picks) {
    const bars: Bar[] = JSON.parse(readFileSync(`.cache/data/${e.symbol}_${e.timeframe}.json`, 'utf8'));
    const d = toColumns(bars);
    const split = Math.floor(bars.length * 0.7);
    const from = bars[split].time;
    const tfMs = TIMEFRAMES[e.timeframe].ms;
    const to = bars[bars.length - 1].time + tfMs - 1;
    process.stdout.write(`${e.strategyName} ${e.symbol} ${e.timeframe}: fetching 1m… `);
    const m1 = await minuteBars(e.symbol, from, to);
    // index 1m bars by chart bar
    const byBar = new Map<number, Bar[]>();
    let j = 0;
    for (let i = split; i < bars.length; i++) {
        const t0 = bars[i].time, t1 = t0 + tfMs;
        const arr: Bar[] = [];
        while (j < m1.length && m1[j].time < t0) j++;
        while (j < m1.length && m1[j].time < t1) arr.push(m1[j++]);
        byBar.set(i, arr);
    }
    const mt = Math.pow(10, Math.floor(Math.log10(bars[bars.length - 1].close)) - 4);
    const base = { initialCapital: 10_000, orderSize: { type: 'percent' as const, value: 100 }, commission: { type: 'percent' as const, value: 0.075 }, slippageTicks: 2, mintick: mt, risk: e.risk, dateFrom: from };
    const def = getStrategy(e.strategyId)!;
    const run = (extra: object, mag: boolean) => runBacktest(def, d, { params: e.params, settings: { ...base, ...extra }, intrabar: mag ? (i) => byBar.get(i) : undefined, lean: true }).metrics;
    const s = (m: any) => ({ net: +m.all.netProfitPct.toFixed(1), trades: m.all.totalTrades, pf: +Math.min(99, m.all.profitFactor).toFixed(2), dd: +m.maxDrawdownPct.toFixed(1) });
    const row = { strategy: e.strategyName, market: `${e.symbol} ${e.timeframe}`, ohlcGuess: s(run({ conservativeFills: false }, false)), conservative: s(run({ conservativeFills: true }, false)), magnifier1m: s(run({ conservativeFills: false }, true)), m1bars: m1.length };
    out.push(row);
    console.log(JSON.stringify(row));
}
writeFileSync('public/magnifier.json', JSON.stringify({ at: new Date().toISOString(), rows: out }, null, 1));
