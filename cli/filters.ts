// Phase 1 wrapper filters: checks Vela's own per-window results (in-sample and out-of-sample separately)
// before a strategy is posted. Vela's whole-result gates miss one-trade/one-side wins; these catch most of them.
import type { LoopConfig } from './paths';
import type { VelaCriterion, VelaSides } from './vela';

export interface FilterCheck {
    name: string;
    target: string;
    is: string;
    oos: string;
    /** null = the data was not available, so the check did not gate */
    pass: boolean | null;
}
export interface FilterResult {
    pass: boolean;
    checks: FilterCheck[];
    /** Sides kept after the per-side profit-factor check. */
    sides: { long: boolean; short: boolean } | null;
    /** Ranking score (higher is better): out-of-sample PF, discounted by PBO. */
    score: number;
}

export const num = (s: string | undefined | null): number | null => {
    if (s == null) return null;
    const m = String(s).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : null;
};
const find = (cs: VelaCriterion[], re: RegExp) => cs.find((c) => re.test(c.name));
const fmt = (v: number | null, pct = false) => (v == null ? '—' : `${+v.toFixed(2)}${pct ? '%' : ''}`);

/** Vela's CAGR/Calmar are annualised wrongly: never use them. Real annualised return from net return and window length. */
export const annualised = (netPct: number, days: number) => (days > 0 ? (Math.pow(1 + netPct / 100, 365 / days) - 1) * 100 : null);
export const dropBadMetrics = (cs: VelaCriterion[]) => cs.filter((c) => !/CAGR|Calmar/i.test(c.name));

export function applyFilters(criteria: VelaCriterion[], L: LoopConfig, sides: VelaSides | null): FilterResult {
    const checks: FilterCheck[] = [];
    const both = (name: string, target: string, is: number | null, oos: number | null, ok: (v: number) => boolean, pct = false) =>
        checks.push({ name, target, is: fmt(is, pct), oos: fmt(oos, pct), pass: is == null || oos == null ? null : ok(is) && ok(oos) });

    // Vela's own pass/fail marks: any ❌ is a reject.
    const notMet = criteria.filter((c) => !c.isMet || !c.oosMet).map((c) => c.name);
    checks.push({ name: 'Vela’s own marks', target: 'no ❌', is: notMet.length ? `❌ ${notMet.join(', ')}` : 'all met', oos: '', pass: criteria.length ? !notMet.length : null });

    const pbo = find(criteria, /PBO|Overfitting/i);
    both('PBO', `≤ ${L.maxPbo}%`, num(pbo?.is), num(pbo?.oos), (v) => v <= L.maxPbo, true);

    const dd = find(criteria, /drawdown/i);
    both('Max drawdown', `≤ ${L.maxDdPct}%`, num(dd?.is), num(dd?.oos), (v) => Math.abs(v) <= L.maxDdPct, true);

    const tr = find(criteria, /trades/i);
    const tIs = num(tr?.is),
        tOos = num(tr?.oos);
    checks.push({ name: 'Trades', target: `≥ ${L.minTrades} IS, ≥ ${L.minTradesOos} OOS`, is: fmt(tIs), oos: fmt(tOos), pass: tIs == null || tOos == null ? null : tIs >= L.minTrades && tOos >= L.minTradesOos });

    // Per side: profit factor ≥ minSidePf, else that side is switched off (a side is never added back).
    let kept: FilterResult['sides'] = null;
    if (sides) {
        const ok = (s: 'long' | 'short') => {
            const pi = sides.is?.[s]?.pf,
                po = sides.oos?.[s]?.pf;
            return pi != null && po != null && pi >= L.minSidePf && po >= L.minSidePf;
        };
        kept = { long: L.direction !== 'short' && ok('long'), short: L.direction !== 'long' && ok('short') };
        const f = (w: 'is' | 'oos') => `L ${fmt(sides[w]?.long?.pf ?? null)} · S ${fmt(sides[w]?.short?.pf ?? null)}`;
        checks.push({ name: 'Profit factor per side', target: `≥ ${L.minSidePf}, else side off`, is: f('is'), oos: f('oos'), pass: kept.long || kept.short });
    } else checks.push({ name: 'Profit factor per side', target: `≥ ${L.minSidePf}`, is: '—', oos: '—', pass: null });

    // Average trade = net profit ÷ trades, per kept side when Vela gives sides, else the whole result.
    const net = find(criteria, /net profit/i);
    const avg = (w: 'is' | 'oos'): number | null => {
        if (sides && kept) {
            const vals = (['long', 'short'] as const).filter((s) => kept![s]).map((s) => {
                const x = sides[w]?.[s];
                return x?.net != null && x?.trades ? x.net / x.trades : null;
            });
            return vals.length && vals.every((v) => v != null) ? Math.min(...(vals as number[])) : null;
        }
        const n = num(w === 'is' ? net?.is : net?.oos),
            t = w === 'is' ? tIs : tOos;
        return n != null && t ? n / t : null;
    };
    both('Average trade', `≥ ${L.minAvgTradePct}%`, avg('is'), avg('oos'), (v) => v >= L.minAvgTradePct, true);

    // Largest winning trade ÷ gross profit, only if Vela returns it.
    const share = (w: 'is' | 'oos') => sides?.[w]?.largestShare ?? null;
    both('Largest trade share', `≤ ${L.maxLargestTradePct}% of gross profit`, share('is'), share('oos'), (v) => v <= L.maxLargestTradePct, true);

    const pass = checks.every((c) => c.pass !== false);
    const pfOos = num(find(criteria, /profit factor/i)?.oos) ?? 0;
    const score = pfOos * (1 - Math.min(100, num(pbo?.is) ?? 0) / 100);
    return { pass, checks, sides: kept, score };
}
