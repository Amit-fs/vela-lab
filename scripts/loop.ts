// Backtest Loop (CLI): generate + backtest NEW strategies until one passes every gate, then stop.
//   npm run loop                                   # defaults: 10 coins × 1h/4h, stop at 1 discovery
//   npm run loop -- --symbols ETHUSDT,BTCUSDT --tfs 60 --target 3 --minutes 60
// Discoveries are written to <cache>/loop/discoveries.json and as .js files (paste into the Code tab).

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchBinanceBars } from '../src/bt/data';
import { toColumns } from '../src/bt/backtest';
import { BacktestLoop, DEFAULT_CRITERIA, makeDataset, type LoopCriteria, type LoopDataset } from '../src/bt/loop';
import type { Bar } from '../src/bt/types';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = process.env.VELA_HOME ?? join(ROOT, '.cache');
const DATA = join(CACHE, 'data');
const OUT = join(CACHE, 'loop');
mkdirSync(DATA, { recursive: true });
mkdirSync(OUT, { recursive: true });

const arg = (k: string, d: string) => {
    const i = process.argv.indexOf('--' + k);
    return i > 0 ? process.argv[i + 1] : d;
};
const SYMBOLS = arg('symbols', 'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,DOGEUSDT,ADAUSDT,AVAXUSDT,LINKUSDT,LTCUSDT').split(',');
const TFS = arg('tfs', '60,240').split(',');
const BARS: Record<string, number> = { '15': 20000, '60': 12000, '240': 6000, '1D': 2500 };
const criteria: LoopCriteria = { ...DEFAULT_CRITERIA, target: +arg('target', '1'), maxMinutes: +arg('minutes', '0'), sides: arg('sides', 'long,short').split(',') as LoopCriteria['sides'] };

async function load(symbol: string, tf: string): Promise<LoopDataset | null> {
    const file = join(DATA, `${symbol}_${tf}.json`);
    let bars: Bar[] | null = null;
    if (existsSync(file) && Date.now() - statSync(file).mtimeMs < 6 * 3600e3) bars = JSON.parse(readFileSync(file, 'utf8'));
    if (!bars) {
        try {
            bars = (await fetchBinanceBars(symbol, tf, BARS[tf] ?? 5000)).slice(0, -1);
            writeFileSync(file, JSON.stringify(bars));
        } catch (e) {
            console.log(`data ${symbol} ${tf} failed: ${(e as Error).message}`);
            if (existsSync(file)) bars = JSON.parse(readFileSync(file, 'utf8'));
        }
    }
    return bars && bars.length > 500 ? makeDataset(symbol, tf, toColumns(bars)) : null;
}

async function main() {
    const ds: LoopDataset[] = [];
    for (const s of SYMBOLS) for (const tf of TFS) {
        const d = await load(s, tf);
        if (d) ds.push(d);
    }
    console.log(`Backtest Loop · ${ds.length} markets · target ${criteria.target} · gates: OOS ≥${criteria.minOosNetPct}% PF ≥${criteria.minOosPf} DD ≤${criteria.maxOosDDPct}% trades ≥${criteria.minOosTrades}, WF ≥${criteria.minWfWinShare * 100}% windows & eff ≥${criteria.minWfEfficiency}, MC p5 ≥${criteria.minMcP5}%, stability ≥${criteria.minStability}`);
    const loop = new BacktestLoop(ds, criteria, (e) => {
        if (e.type === 'log') console.log(e.msg);
        if (e.type === 'found') {
            const f = e.discovery;
            writeFileSync(join(OUT, `${f.id}.js`), f.source);
            const file = join(OUT, 'discoveries.json');
            const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
            all.push(f);
            writeFileSync(file, JSON.stringify(all, null, 1));
        }
    });
    process.on('SIGINT', () => loop.stop());
    let lastLog = 0;
    while (!loop.done) {
        loop.step(40);
        if (Date.now() - lastLog > 10_000) {
            lastLog = Date.now();
            const s = loop.stats;
            console.log(`· ${s.tested} tested · ${s.isPass} IS-ok · ${s.oosPass} OOS-ok · ${s.audited} audited · ${s.found} found · ${s.elapsedSec}s` + (s.closest ? ` · closest: ${s.closest.name} ${s.closest.symbol} ${s.closest.timeframe} OOS ${s.closest.oos.netPct}% (${s.closest.reason})` : ''));
        }
        await new Promise((r) => setImmediate(r));
    }
    console.log(`\n■ ${loop.reason} · ${loop.stats.tested} strategies tested in ${loop.stats.elapsedSec}s`);
    for (const f of loop.found) console.log(`  ${f.name} · ${f.symbol} ${f.timeframe} · OOS ${f.oos.netPct}% PF ${f.oos.pf} DD ${f.oos.maxDDPct}% · WF ${f.audit.wfWinWindows}/${f.audit.wfWindows} · MC p5 ${f.audit.mcP5}% · ${join(OUT, f.id + '.js')}`);
}
main();
