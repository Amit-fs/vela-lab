import { describe, it, expect } from 'vitest';
import { BEGIN, END, deflate, extractReport, familyOf, overlap, parseEntriesCsv, parseReport, pfWithoutBestDayCluster, pfWithoutBestDays, reportRequest, type Trade } from '../cli/report';
import { applyPhase2 } from '../cli/filters';
import { DEFAULT_LOOP } from '../cli/paths';
import type { VelaCriterion } from '../cli/vela';

const D = (s: string) => Date.parse(s + 'T00:00:00Z');
const trades = (): string => {
    const out: string[] = [];
    for (let i = 0; i < 60; i++) {
        const d = new Date(D('2025-01-01') + i * 5 * 864e5).toISOString();
        const e = new Date(D('2025-01-01') + (i * 5 + 1) * 864e5).toISOString();
        out.push(`${i % 3 ? 'long' : 'short'},${d},${e},${i % 3 === 2 ? -0.6 : 1.0},${i < 40 ? 'is' : 'oos'},${i % 3 === 2 ? 'stop' : 'target'}`);
    }
    return out.join('\n');
};
const raw = `
strategy: Test #1
window is: 2025-01-01..2025-07-19
window oos: 2025-07-20..2025-10-31
params: len=14; mult=2
side is long: pf=2.2 net=12.5 trades=27
side is short: pf=1.6 net=6 trades=13
side oos long: pf=1.9 net=5 trades=13
side oos short: pf=1.3 net=2 trades=7
largest is: win=1.0 gross=40
largest oos: win=1.0 gross=20
costs: with=18.5 without=24.1
exits: stop=33; target=67
boundary: no
funding: yes
wf: 1.4 1.3 1.1 1.6 1.25 1.5
stress 2023-10-01..2024-03-31: pf=1.05 dd=6.2
cross BTCUSDT.P: pf=1.2
cross SOLUSDT.P: pf=0.95
param: min_pf=1.31
trades:
${trades()}
code:
\`\`\`
//@version=6
strategy("x")
\`\`\`
`;
const crit: VelaCriterion[] = [
    { name: 'Net profit %', op: '≥', target: '20%', is: '24%', isMet: true, oos: '9%', oosMet: true },
    { name: 'Profit factor', op: '≥', target: '1.5', is: '1.9', isMet: true, oos: '1.6', oosMet: true },
];

describe('robustness report', () => {
    it('request lists every requested run and the markers', () => {
        const q = reportRequest(DEFAULT_LOOP, 'X', 'vl-1', '1h');
        for (const s of [BEGIN, END, 'wf:', 'stress 2023-10-01..2024-03-31', 'cross BTCUSDT.P', 'cross SOLUSDT.P', 'param:', 'trades:', 'code:', 'vl-1']) expect(q).toContain(s);
    });
    it('only extracts the reply after the request nonce', () => {
        const q = reportRequest(DEFAULT_LOOP, 'X', 'vl-9', '1h');
        expect(extractReport(`chat\n${q}`, 'vl-9')).toBeNull();
        expect(extractReport(`chat\n${q}\nQuant:\n${BEGIN}\n${raw}\n${END}`, 'vl-9')).toContain('strategy: Test #1');
    });
    it('parses every field', () => {
        const r = parseReport(raw);
        expect(r.trades.length).toBe(60);
        expect(r.wf).toEqual([1.4, 1.3, 1.1, 1.6, 1.25, 1.5]);
        expect(r.stress).toEqual({ pf: 1.05, dd: 6.2 });
        expect(r.cross).toEqual({ 'BTCUSDT.P': 1.2, 'SOLUSDT.P': 0.95 });
        expect(r.paramMinPf).toBe(1.31);
        expect(r.sides?.is?.long?.pf).toBe(2.2);
        expect(r.sides?.oos?.largestShare).toBeCloseTo(5);
        expect(r.exits).toEqual({ stop: 33, target: 67 });
        expect(r.funding).toBe(true);
        expect(r.boundary).toBe(false);
        expect(r.code).toContain('strategy("x")');
        expect(r.costs).toEqual({ withPct: 18.5, withoutPct: 24.1 });
    });
    it('Phase 2 passes a robust candidate and flags an excluded family', () => {
        const r = parseReport(raw);
        const p = applyPhase2(crit, null, r, 'Mean reversion snapback', DEFAULT_LOOP, { trials: 40, lineup: [], barMs: 36e5, familiesFound: [], score: 1.5 });
        expect(p.checks.filter((c) => c.pass === false).map((c) => c.name)).toEqual([]);
        expect(p.family).toBe('mean-reversion');
        expect(p.topTrades.length).toBe(5);
        const q = applyPhase2(crit, null, r, 'ADX filtered EMA cross trend', DEFAULT_LOOP, { trials: 40, lineup: [], barMs: 36e5, familiesFound: [], score: 1.5 });
        expect(q.checks.find((c) => c.name === 'Design family')?.pass).toBe(false);
        const m = applyPhase2(crit, null, null, 'x', DEFAULT_LOOP, { trials: 1, lineup: [], barMs: 36e5, familiesFound: [], score: 1 });
        expect(m.checks.find((c) => c.name === 'Vela robustness report')?.pass).toBe(false);
    });
});

describe('concentration, overlap, deflation', () => {
    const t = (d: string, pnl: number, dir: 'long' | 'short' = 'long'): Trade => ({ dir, entry: D(d), exit: D(d) + 36e5, pnl, win: 'is' });
    it('one big day carries the result', () => {
        const ts = [t('2026-08-29', 20), t('2026-08-30', 5), ...Array.from({ length: 10 }, (_, i) => t(`2026-03-${String(i + 1).padStart(2, '0')}`, i % 2 ? 1 : -1.2))];
        expect(pfWithoutBestDays(ts, 2)!).toBeLessThan(1);
        const c = pfWithoutBestDayCluster(ts, 2);
        expect(c.day).toBe('2026-08-29');
        expect(c.pf!).toBeLessThan(1);
    });
    it('overlap counts same-side entries within ±3 bars', () => {
        const ts = [t('2026-01-01', 1), t('2026-01-05', 1), t('2026-01-09', 1, 'short')];
        const o = overlap(ts, [{ name: 'APX', entries: [{ t: D('2026-01-01') + 2 * 36e5, dir: 'long' }, { t: D('2026-01-09'), dir: 'long' }] }], 36e5);
        expect(o[0].pct).toBeCloseTo(33.33, 1);
    });
    it('more variants tried → lower DSR and PF', () => {
        const p = Array.from({ length: 80 }, (_, i) => (i % 3 ? 1 : -1.4));
        const a = deflate(p, 1),
            b = deflate(p, 500);
        expect(b.dsr!).toBeLessThan(a.dsr!);
        expect(b.deflatedPf!).toBeLessThan(a.deflatedPf!);
    });
    it('TradingView trade list CSV', () => {
        const csv = 'Trade #,Type,Signal,Date/Time,Price USDT\n1,Exit Long,TP,2026-01-02 10:00,10\n1,Entry Long,L,2026-01-01 10:00,9\n2,Entry Short,S,2026-01-03 10:00,9';
        expect(parseEntriesCsv(csv).map((e) => e.dir)).toEqual(['long', 'short']);
    });
    it('families', () => {
        expect(familyOf('EMA crossover with ADX > 25 filter')).toBe('adx-ema-trend');
        expect(familyOf('London session opening range breakout')).toBe('session-breakout');
    });
});
