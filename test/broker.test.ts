import { describe, it, expect } from 'vitest';
import { runBacktest } from '../src/bt/backtest';
import type { StrategyDef } from '../src/bt/strategy';
import type { Bar } from '../src/bt/types';
import * as ta from '../src/bt/ta';
import { BUILTIN_STRATEGIES } from '../src/bt/strategies';
import { optimize, walkForward } from '../src/bt/optimize';
import { monteCarlo } from '../src/bt/montecarlo';
import { toColumns } from '../src/bt/backtest';

const H = 3600e3;
const mk = (rows: Array<[number, number, number, number]>): Bar[] => rows.map(([o, h, l, c], i) => ({ time: Date.UTC(2024, 0, 1) + i * H, open: o, high: h, low: l, close: c, volume: 1 }));
const flat = (n: number, p = 100): Array<[number, number, number, number]> => Array.from({ length: n }, () => [p, p, p, p]);

const noCost = { commission: { type: 'percent' as const, value: 0 }, orderSize: { type: 'fixed' as const, value: 1 } };

const scripted = (fn: StrategyDef['onBar']): StrategyDef => ({ id: 't', name: 't', params: [], onBar: fn });

describe('broker fills', () => {
    it('market entry fills at the next open; close fills at the next open', () => {
        const bars = mk([
            [100, 101, 99, 100],
            [102, 103, 101, 102],
            [104, 106, 103, 105],
            [110, 111, 109, 110],
        ]);
        const r = runBacktest(
            scripted((ctx) => {
                if (ctx.i === 0) ctx.entry('L', 'long');
                if (ctx.i === 2) ctx.close('L');
            }),
            bars,
            { settings: noCost },
        );
        expect(r.trades).toHaveLength(1);
        const t = r.trades[0];
        expect(t.entryPrice).toBe(102);
        expect(t.exitPrice).toBe(110);
        expect(t.pnl).toBeCloseTo(8);
        expect(r.metrics.all.netProfit).toBeCloseTo(8);
        expect(r.fills).toHaveLength(2);
    });

    it('processOrdersOnClose fills at the signal bar close', () => {
        const bars = mk([
            [100, 101, 99, 100],
            [102, 103, 101, 102],
            [104, 106, 103, 105],
        ]);
        const r = runBacktest(scripted((ctx) => ctx.i === 0 && ctx.entry('L', 'long')), bars, { settings: { ...noCost, processOrdersOnClose: true } });
        expect(r.trades[0].entryPrice).toBe(100);
        expect(r.trades[0].open).toBe(true);
    });

    it('stop-loss fills at the stop, a gap fills at the open', () => {
        const bars = mk([
            [100, 100, 100, 100],
            [100, 101, 99, 100], // entry @100
            [100, 100.5, 94, 95], // stop 96 hit intrabar
        ]);
        const r = runBacktest(
            scripted((ctx) => {
                if (ctx.i === 0) {
                    ctx.entry('L', 'long');
                    ctx.exit('SL', 'L', { stop: 96 });
                }
            }),
            bars,
            { settings: noCost },
        );
        expect(r.trades[0].exitPrice).toBe(96);
        const gap = runBacktest(
            scripted((ctx) => {
                if (ctx.i === 0) {
                    ctx.entry('L', 'long');
                    ctx.exit('SL', 'L', { stop: 96 });
                }
            }),
            mk([
                [100, 100, 100, 100],
                [100, 101, 99, 100],
                [90, 92, 89, 91],
            ]),
            { settings: noCost },
        );
        expect(gap.trades[0].exitPrice).toBe(90);
    });

    it('bracket: whichever level the intrabar path reaches first wins', () => {
        // open nearer the high → path O,H,L,C: TP (105) before SL (95)
        const r = runBacktest(
            scripted((ctx) => {
                if (ctx.i === 0) {
                    ctx.entry('L', 'long');
                    ctx.exit('B', 'L', { stop: 95, limit: 105 });
                }
            }),
            mk([
                [100, 100, 100, 100],
                [100, 100, 100, 100],
                [104, 106, 94, 100],
            ]),
            { settings: noCost },
        );
        expect(r.trades[0].exitPrice).toBe(105);
        // open nearer the low → path O,L,H,C: SL first
        const r2 = runBacktest(
            scripted((ctx) => {
                if (ctx.i === 0) {
                    ctx.entry('L', 'long');
                    ctx.exit('B', 'L', { stop: 95, limit: 105 });
                }
            }),
            mk([
                [100, 100, 100, 100],
                [100, 100, 100, 100],
                [96, 106, 94, 100],
            ]),
            { settings: noCost },
        );
        expect(r2.trades[0].exitPrice).toBe(95);
    });

    it('reversal closes the long and opens a short', () => {
        const r = runBacktest(
            scripted((ctx) => {
                if (ctx.i === 0) ctx.entry('L', 'long');
                if (ctx.i === 2) ctx.entry('S', 'short');
            }),
            mk([...flat(1), [100, 100, 100, 100], [100, 100, 100, 100], [110, 110, 110, 110], [100, 100, 100, 100]]),
            { settings: noCost },
        );
        expect(r.trades.filter((t) => !t.open)).toHaveLength(1);
        expect(r.trades[0].pnl).toBeCloseTo(10);
        const s = r.trades.find((t) => t.side === 'short')!;
        expect(s.entryPrice).toBe(110);
        expect(s.open).toBe(true);
        expect(s.pnl).toBeCloseTo(10);
    });

    it('pyramiding limits stacked entries', () => {
        const strat = scripted((ctx) => ctx.i < 5 && ctx.entry('L' + ctx.i, 'long'));
        const one = runBacktest(strat, mk(flat(8)), { settings: noCost });
        expect(one.trades).toHaveLength(1);
        const three = runBacktest(strat, mk(flat(8)), { settings: { ...noCost, pyramiding: 3 } });
        expect(three.trades).toHaveLength(3);
    });

    it('commission and slippage are charged', () => {
        const bars = mk([
            [100, 100, 100, 100],
            [100, 100, 100, 100],
            [100, 100, 100, 100],
            [100, 100, 100, 100],
        ]);
        const r = runBacktest(
            scripted((ctx) => {
                if (ctx.i === 0) ctx.entry('L', 'long');
                if (ctx.i === 1) ctx.close('L');
            }),
            bars,
            { settings: { orderSize: { type: 'fixed', value: 10 }, commission: { type: 'percent', value: 0.1 }, slippageTicks: 5, mintick: 0.01 } },
        );
        const t = r.trades[0];
        expect(t.entryPrice).toBeCloseTo(100.05);
        expect(t.exitPrice).toBeCloseTo(99.95);
        expect(t.commission).toBeCloseTo(10 * 100.05 * 0.001 + 10 * 99.95 * 0.001);
        expect(t.pnl).toBeCloseTo(-1 - t.commission);
    });

    it('percent-of-equity sizing compounds', () => {
        const r = runBacktest(
            scripted((ctx) => {
                if (ctx.i === 0) ctx.entry('L', 'long');
            }),
            mk([
                [100, 100, 100, 100],
                [100, 100, 100, 100],
                [200, 200, 200, 200],
            ]),
            { settings: { commission: { type: 'percent', value: 0 }, orderSize: { type: 'percent', value: 100 }, initialCapital: 1000 } },
        );
        expect(r.trades[0].qty).toBeCloseTo(10);
        expect(r.metrics.finalEquity).toBeCloseTo(2000);
    });

    it('global risk overlay: stop-loss % and trailing stop', () => {
        const r = runBacktest(
            scripted((ctx) => ctx.i === 0 && ctx.entry('L', 'long')),
            mk([
                [100, 100, 100, 100],
                [100, 100, 100, 100],
                [100, 120, 100, 120],
                [119, 119, 100, 101],
            ]),
            { settings: { ...noCost, risk: { trailingStopPct: 5 } } },
        );
        expect(r.trades[0].exitPrice).toBeCloseTo(114);
        expect(r.trades[0].exitComment).toBe('Trail');
    });

    it('date window: no trades before dateFrom', () => {
        const bars = mk(flat(20));
        const r = runBacktest(
            scripted((ctx) => ctx.entry('L', 'long')),
            bars,
            { settings: { ...noCost, dateFrom: bars[10].time } },
        );
        expect(r.trades[0].entryBar).toBe(11);
    });
});

describe('indicators', () => {
    it('sma / ema / rsi basics', () => {
        const x = [1, 2, 3, 4, 5, 6];
        expect([...ta.sma(x, 3)].slice(2)).toEqual([2, 3, 4, 5]);
        const e = ta.ema(x, 3);
        expect(e[2]).toBe(2);
        expect(e[3]).toBeCloseTo(3);
        const r = ta.rsi([1, 2, 3, 4, 5, 6, 7], 3);
        expect(r[6]).toBe(100);
        expect([...ta.highest([1, 3, 2, 5, 4], 2)].slice(1)).toEqual([3, 3, 5, 5]);
    });
});

describe('pipeline', () => {
    // A deterministic random walk with drift + cycles.
    const walk: Bar[] = [];
    let p = 100;
    let seed = 42;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 3000; i++) {
        const o = p;
        p = Math.max(1, p * (1 + (rnd() - 0.5) * 0.03 + Math.sin(i / 50) * 0.003));
        walk.push({ time: Date.UTC(2022, 0, 1) + i * H, open: o, high: Math.max(o, p) * (1 + rnd() * 0.005), low: Math.min(o, p) * (1 - rnd() * 0.005), close: p, volume: 1 });
    }
    it('every built-in strategy runs and produces consistent metrics', () => {
        for (const s of BUILTIN_STRATEGIES) {
            const r = runBacktest(s, walk);
            expect(r.warnings, s.id).toEqual([]);
            const closed = r.trades.filter((t) => !t.open);
            const sum = closed.reduce((a, t) => a + t.pnl, 0);
            expect(r.metrics.all.netProfit, s.id).toBeCloseTo(sum, 6);
            const eqEnd = r.equity[r.endBar];
            expect(eqEnd, s.id).toBeCloseTo(r.settings.initialCapital + sum + r.metrics.openPnl, 4);
        }
    });
    it('optimizer, walk-forward and Monte Carlo run', () => {
        const d = toColumns(walk);
        const s = BUILTIN_STRATEGIES[0];
        const rows = optimize(s, d, { keys: ['fast', 'slow'], objective: 'score', maxRuns: 60 });
        expect(rows.length).toBeGreaterThan(10);
        expect(rows[0].value).toBeGreaterThanOrEqual(rows[rows.length - 1].value);
        const wf = walkForward(s, d, { keys: ['fast', 'slow'], objective: 'score', maxRuns: 20, windows: 3, trainRatio: 0.6 });
        expect(wf.windows).toHaveLength(3);
        const r = runBacktest(s, walk);
        const mc = monteCarlo(r.trades, { runs: 200 });
        expect(mc.finalReturnPct.p5).toBeLessThanOrEqual(mc.finalReturnPct.p95);
    });
});

describe('conservative fills', () => {
    it('trailing stop does not profit from the same bar high in conservative mode', () => {
        const bars = mk([
            [100, 100, 100, 100],
            [100, 100, 100, 100],
            [128, 130, 95, 96], // TV path: up to 130, trail to 126.1 → fake win; conservative: low first → stop at 97
        ]);
        const strat = scripted((ctx) => ctx.i === 0 && ctx.entry('L', 'long'));
        const tv = runBacktest(strat, bars, { settings: { ...noCost, risk: { trailingStopPct: 3 } } });
        expect(tv.trades[0].exitPrice).toBeCloseTo(126.1);
        const cons = runBacktest(strat, bars, { settings: { ...noCost, conservativeFills: true, risk: { trailingStopPct: 3 } } });
        expect(cons.trades[0].exitPrice).toBeCloseTo(97);
    });
});

describe('exit order lifecycle', () => {
    it('an exit stop from a closed trade does not leak into the next trade', () => {
        // Trade 1: entry @100, exit stop 98 placed while long; stopped out. Then a new pending
        // stop entry fills at 110 — the old 98 order must be gone (a sell stop below is harmless,
        // so use one ABOVE: exit stop placed at 105 after a run-up, i.e. a trailing-style stop).
        const bars = mk([
            [100, 100, 100, 100], // 0 signal
            [100, 108, 100, 108], // 1 entry @100
            [108, 108, 104, 104], // 2 stop 105 hit
            [104, 104, 104, 104], // 3
            [104, 112, 104, 111], // 4 new stop entry @110, stale 105 stop would fire on the way back
            [111, 111, 106, 107], // 5
        ]);
        const r = runBacktest(
            scripted((ctx) => {
                if (ctx.i === 0) ctx.entry('L', 'long');
                if (ctx.i === 1) ctx.exit('X', 'L', { stop: 105 });
                if (ctx.i >= 2 && ctx.position.size === 0) ctx.entry('L', 'long', { stop: 110 });
            }),
            bars,
            { settings: noCost },
        );
        expect(r.trades[0].exitPrice).toBe(105);
        expect(r.trades[1].entryPrice).toBe(110);
        expect(r.trades[1].open).toBe(true);
    });
});

describe('bar magnifier', () => {
    it('uses the real intrabar order instead of the OHLC guess', () => {
        // Chart bar 2: O=100 H=106 L=94 → OHLC guess (open nearer high? |0-6|=|0-6| → low first) hits SL 95.
        // Real 1m path: rallies to 106 first (TP 105), then dumps.
        const bars = mk([
            [100, 100, 100, 100],
            [100, 100, 100, 100],
            [100, 106, 94, 95],
        ]);
        const strat = scripted((ctx) => {
            if (ctx.i === 0) {
                ctx.entry('L', 'long');
                ctx.exit('B', 'L', { stop: 95, limit: 105 });
            }
        });
        const guess = runBacktest(strat, bars, { settings: noCost });
        expect(guess.trades[0].exitPrice).toBe(95);
        const sub = mk([
            [100, 103, 100, 103],
            [103, 106, 102, 105],
            [105, 105, 94, 95],
        ]);
        const real = runBacktest(strat, bars, { settings: noCost, intrabar: (i) => (i === 2 ? sub : undefined) });
        expect(real.trades[0].exitPrice).toBe(105);
    });
});
