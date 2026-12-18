import { describe, it, expect } from 'vitest';
import { applyFilters, annualised, dropBadMetrics } from '../cli/filters';
import { parseSides, type VelaCriterion } from '../cli/vela';
import { DEFAULT_LOOP } from '../cli/paths';

const crit = (net: [string, string], pf: [string, string], dd: [string, string], tr: [string, string], pbo: [string, string], met = true): VelaCriterion[] => [
    { name: 'Net profit %', op: '≥', target: '20%', is: net[0], isMet: met, oos: net[1], oosMet: met },
    { name: 'Profit factor', op: '≥', target: '1.5', is: pf[0], isMet: met, oos: pf[1], oosMet: met },
    { name: 'Max drawdown %', op: '≤', target: '10%', is: dd[0], isMet: true, oos: dd[1], oosMet: true },
    { name: 'Closed trades', op: '≥', target: '80', is: tr[0], isMet: true, oos: tr[1], oosMet: true },
    { name: 'Overfitting prob. (PBO)', op: '≤', target: '30%', is: pbo[0], isMet: true, oos: pbo[1], oosMet: true },
];
const failed = (r: ReturnType<typeof applyFilters>) => r.checks.filter((c) => c.pass === false).map((c) => c.name);

describe('Phase 1 filters', () => {
    it('passes a clean candidate', () => {
        const r = applyFilters(crit(['30%', '12%'], ['1.8', '1.6'], ['5%', '4%'], ['120', '40'], ['10%', '12%']), DEFAULT_LOOP, null);
        expect(failed(r)).toEqual([]);
        expect(r.pass).toBe(true);
    });
    it('does not gate on Vela ❌ marks', () => {
        const r = applyFilters(crit(['30%', '12%'], ['1.8', '1.6'], ['5%', '4%'], ['120', '40'], ['10%', '12%'], false), DEFAULT_LOOP, null);
        expect(r.pass).toBe(true);
        expect(r.checks.find((c) => c.name === 'Vela’s own marks')?.pass).toBeNull();
    });
    it('rejects thin OOS sample, high PBO, deep drawdown and thin edge', () => {
        expect(failed(applyFilters(crit(['30%', '12%'], ['1.8', '1.6'], ['5%', '4%'], ['120', '22'], ['10%', '12%']), DEFAULT_LOOP, null))).toContain('Trades');
        expect(failed(applyFilters(crit(['30%', '12%'], ['1.8', '1.6'], ['5%', '4%'], ['120', '40'], ['10%', '45%']), DEFAULT_LOOP, null))).toContain('PBO');
        expect(failed(applyFilters(crit(['30%', '12%'], ['1.8', '1.6'], ['12%', '4%'], ['120', '40'], ['10%', '12%']), DEFAULT_LOOP, null))).toContain('Max drawdown');
        expect(failed(applyFilters(crit(['20%', '4%'], ['1.8', '1.6'], ['5%', '4%'], ['200', '40'], ['10%', '12%']), DEFAULT_LOOP, null))).toContain('Average trade');
    });
    it('switches off a losing side and gates on the largest trade', () => {
        const sides = {
            is: { long: { pf: 1.9, net: 25, trades: 70 }, short: { pf: 0.9, net: -3, trades: 50 }, largestShare: 20 },
            oos: { long: { pf: 1.6, net: 10, trades: 30 }, short: { pf: 1.3, net: 2, trades: 10 }, largestShare: 60 },
        };
        const r = applyFilters(crit(['30%', '12%'], ['1.8', '1.6'], ['5%', '4%'], ['120', '40'], ['10%', '12%']), DEFAULT_LOOP, sides);
        expect(r.sides).toEqual({ long: true, short: false });
        // OOS PF 1.6 × (1 − 60%) = 0.64 < 1.1
        expect(failed(r)).toEqual(['OOS PF without the best trade']);
        sides.is.largestShare = 40;
        sides.oos.largestShare = 25; // 1.6 × 0.75 = 1.2
        expect(failed(applyFilters(crit(['30%', '12%'], ['1.8', '1.6'], ['5%', '4%'], ['120', '40'], ['10%', '12%']), DEFAULT_LOOP, sides))).toEqual(['Largest trade share']);
    });
    it('average trade gate is 0.15% after costs', () => {
        expect(DEFAULT_LOOP.minAvgTradePct).toBe(0.15);
        expect(failed(applyFilters(crit(['32%', '12%'], ['1.8', '1.6'], ['5%', '4%'], ['200', '70'], ['10%', '12%']), DEFAULT_LOOP, null))).toEqual([]);
    });
    it('real annualised return; CAGR/Calmar dropped', () => {
        expect(annualised(10, 365)).toBeCloseTo(10);
        expect(annualised(21, 730)).toBeCloseTo(10);
        expect(dropBadMetrics([{ name: 'CAGR %' } as VelaCriterion, { name: 'Calmar' } as VelaCriterion, { name: 'Net profit %' } as VelaCriterion]).map((c) => c.name)).toEqual(['Net profit %']);
    });
});

describe('parseSides', () => {
    it('reads Long / Short columns per window', () => {
        const t = 'In-sample\nMetric\tAll\tLong\tShort\nNet profit %\t30%\t25%\t5%\nProfit factor\t1.8\t2.1\t1.1\nClosed trades\t120\t70\t50\nGross profit\t1000\t\t\nLargest win\t200\t\t\nOut-of-sample\nMetric\tAll\tLong\tShort\nProfit factor\t1.4\t1.6\t0.8\n';
        const s = parseSides(t)!;
        expect(s.is?.long).toEqual({ pf: 2.1, net: 25, trades: 70 });
        expect(s.is?.largestShare).toBeCloseTo(20);
        expect(s.oos?.short?.pf).toBe(0.8);
    });
    it('null when the card has no side columns', () => expect(parseSides('Backtest loop\nDone')).toBeNull());
});
