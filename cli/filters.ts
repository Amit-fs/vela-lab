// Phase 1 wrapper filters: checks Vela's own per-window results (in-sample and out-of-sample separately)
// before a strategy is posted. Vela's whole-result gates miss one-trade/one-side wins; these catch most of them.
import type { LoopConfig } from './paths';
import type { VelaCriterion, VelaSides } from './vela';
import { boundaryTrades, deflate, familyOf, overlap, pfWithoutBestDayCluster, pfWithoutBestDays, sideStats, type LineupStrategy, type Report } from './report';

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

    // Vela's own pass/fail marks: shown, not gated. Vela scores the short out-of-sample window against the
    // in-sample absolute goals (39 of 39 failed in the first v0.4 run); our own OOS filters cover it.
    const notMet = criteria.filter((c) => !c.isMet || !c.oosMet).map((c) => c.name);
    checks.push({ name: 'Vela’s own marks', target: 'info only', is: notMet.length ? `❌ ${notMet.join(', ')}` : 'all met', oos: '', pass: null });

    const pbo = find(criteria, /PBO|Overfitting/i);
    both('PBO', `≤ ${L.maxPbo}%`, num(pbo?.is), num(pbo?.oos), (v) => v <= L.maxPbo, true);

    const dd = find(criteria, /drawdown/i);
    both('Max drawdown', `≤ ${L.maxDdPct}%`, num(dd?.is), num(dd?.oos), (v) => Math.abs(v) <= L.maxDdPct, true);

    const tr = find(criteria, /trades/i);
    const tIs = num(tr?.is),
        tOos = num(tr?.oos);
    checks.push({ name: 'Trades', target: `≥ ${L.minTrades} IS, ≥ ${L.minTradesOos} OOS`, is: fmt(tIs), oos: fmt(tOos), pass: tIs == null || tOos == null ? null : tIs >= L.minTrades && tOos >= L.minTradesOos });

    // Per side: in-sample profit factor ≥ minSidePf, else that side is switched off. The side is chosen on
    // in-sample only (never after seeing out-of-sample); out-of-sample must then confirm every kept side.
    let kept: FilterResult['sides'] = null;
    if (sides) {
        const isOk = (s: 'long' | 'short') => (sides.is?.[s]?.pf ?? -1) >= L.minSidePf;
        kept = { long: L.direction !== 'short' && isOk('long'), short: L.direction !== 'long' && isOk('short') };
        const oosOk = (['long', 'short'] as const).filter((s) => kept![s]).every((s) => (sides.oos?.[s]?.pf ?? -1) >= L.minSidePf);
        const f = (w: 'is' | 'oos') => `L ${fmt(sides[w]?.long?.pf ?? null)} · S ${fmt(sides[w]?.short?.pf ?? null)}`;
        checks.push({ name: 'Profit factor per side', target: `≥ ${L.minSidePf}, else side off`, is: f('is'), oos: f('oos'), pass: (kept.long || kept.short) && oosOk });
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

    // Concentration, only if Vela returns the largest win. In-sample: largest winning trade ≤ maxLargestTradePct of
    // gross profit. Out-of-sample (~30 trades, where one trade dominates almost by default): profit factor without
    // the best trade = PF × (1 − share) ≥ minPfNoBestTradeOos.
    const share = (w: 'is' | 'oos') => sides?.[w]?.largestShare ?? null;
    const sIs = share('is');
    checks.push({ name: 'Largest trade share', target: `≤ ${L.maxLargestTradePct}% of gross profit (IS)`, is: fmt(sIs, true), oos: '', pass: sIs == null ? null : sIs <= L.maxLargestTradePct });
    const sOos = share('oos'),
        pfO = num(find(criteria, /profit factor/i)?.oos);
    const pfNoBest = sOos != null && pfO != null ? pfO * (1 - Math.min(100, sOos) / 100) : null;
    checks.push({ name: 'OOS PF without the best trade', target: `≥ ${L.minPfNoBestTradeOos}`, is: '', oos: fmt(pfNoBest), pass: pfNoBest == null ? null : pfNoBest >= L.minPfNoBestTradeOos });

    const pass = checks.every((c) => c.pass !== false);
    const pfOos = num(find(criteria, /profit factor/i)?.oos) ?? 0;
    const score = pfOos * (1 - Math.min(100, num(pbo?.is) ?? 0) / 100);
    return { pass, checks, sides: kept, score };
}

export interface Phase2Context {
    /** Variants Vela tried in this run so far (for deflation). */
    trials: number;
    lineup: LineupStrategy[];
    /** Bar length of the candidate's timeframe, in ms. */
    barMs: number;
    /** Families already posted in this batch. */
    familiesFound: string[];
    /** Candidate's Phase 1 score (to beat an overlapping lineup strategy). */
    score: number;
}
export interface Phase2Result {
    checks: FilterCheck[];
    family: string;
    sides: VelaSides | null;
    deflated: ReturnType<typeof deflate>;
    annualised: { is: number | null; oos: number | null };
    overlap: { name: string; pct: number }[];
    topTrades: Report['trades'];
    boundary: number;
}

/** Phase 2 checks: window comparison, concentration, robustness runs, lineup fit. Needs Vela's report. */
export function applyPhase2(criteria: VelaCriterion[], cardSides: VelaSides | null, rep: Report | null, text: string, L: LoopConfig, ctx: Phase2Context): Phase2Result {
    const checks: FilterCheck[] = [];
    const add = (name: string, target: string, is: string, oos: string, pass: boolean | null) => checks.push({ name, target, is, oos, pass });
    const family = familyOf(`${text} ${rep?.params ?? ''} ${rep?.code?.slice(0, 4000) ?? ''}`);
    const trades = rep?.trades ?? [];
    const T = { is: trades.filter((t) => t.win === 'is'), oos: trades.filter((t) => t.win === 'oos') };
    // per-side figures: Vela's card, else the report, else computed from the trade list
    const sides: VelaSides | null = cardSides ?? rep?.sides ?? (trades.length ? { is: sideStats(T.is), oos: sideStats(T.oos) } : null);
    const keptSides = (['long', 'short'] as const).filter((s) => L.direction !== (s === 'long' ? 'short' : 'long') && (sides?.is?.[s]?.pf ?? -1) >= L.minSidePf);

    if (L.requireReport) add('Vela robustness report', 'received', rep ? `${trades.length} trades` : 'missing', '', !!rep);

    // --- compare in-sample and out-of-sample
    const pfc = criteria.find((c) => /profit factor/i.test(c.name));
    const pIs = num(pfc?.is),
        pOos = num(pfc?.oos);
    const ratio = pIs && pOos != null ? pOos / pIs : null;
    add('OOS ÷ IS profit factor', `${L.pfRatioMin} to ${L.pfRatioMax}`, fmt(ratio), '', ratio == null ? null : ratio >= L.pfRatioMin && ratio <= L.pfRatioMax);
    if (sides) {
        const bad = keptSides.filter((s) => !((sides.is?.[s]?.net ?? 0) > 0 && (sides.oos?.[s]?.net ?? 0) > 0));
        add('Side consistency', 'each kept side profitable in both windows', keptSides.join('+') || 'none', bad.length ? `${bad.join('+')} lost` : 'ok', keptSides.length ? !bad.length : false);
        const avg = (w: 'is' | 'oos') => {
            const n = keptSides.reduce((a, s) => a + (sides[w]?.[s]?.net ?? 0), 0),
                t = keptSides.reduce((a, s) => a + (sides[w]?.[s]?.trades ?? 0), 0);
            return t ? n / t : null;
        };
        const ai = avg('is'),
            ao = avg('oos');
        add('Edge decay', `OOS avg trade ≥ ${L.minEdgeKeepPct}% of IS`, fmt(ai, true), fmt(ao, true), ai == null || ao == null ? null : ai <= 0 ? false : ao >= (ai * L.minEdgeKeepPct) / 100);
    } else {
        add('Side consistency', 'each kept side profitable in both windows', '—', '—', null);
        add('Edge decay', `OOS avg trade ≥ ${L.minEdgeKeepPct}% of IS`, '—', '—', null);
    }
    add('Side chosen before testing', L.direction === 'both' ? 'sides switched on in-sample PF only' : `${L.direction} set before the run`, L.direction, '', true);

    // --- concentration (trade list)
    const has = trades.length > 0;
    const no2 = { is: pfWithoutBestDays(T.is, 2), oos: pfWithoutBestDays(T.oos, 2) };
    add('PF without the 2 best days', `≥ ${L.minPfNo2Days} each window`, fmt(no2.is), fmt(no2.oos), !has ? null : (no2.is ?? 0) >= L.minPfNo2Days && (no2.oos ?? 0) >= L.minPfNo2Days);
    const cl = pfWithoutBestDayCluster(trades, 2);
    add('PF without ±2 days of the best day', `≥ ${L.minPfNoBestDay}`, `${fmt(cl.pf)}${cl.day ? ` (best day ${cl.day})` : ''}`, '', !has ? null : (cl.pf ?? 0) >= L.minPfNoBestDay);
    const bt = has && rep ? boundaryTrades(trades, rep.windows) : 0;
    const bnd = rep?.boundary === true || bt > 0;
    add('No trade across a window boundary', 'none', rep ? (bnd ? `${bt || 'yes'}` : 'none') : '—', '', rep ? !bnd : null);

    // --- robustness runs
    const wf = rep?.wf ?? [];
    const wfPass = wf.length ? (wf.filter((x) => x >= L.wfMinPf).length / wf.length) * 100 : null;
    add('Walk-forward', `PF ≥ ${L.wfMinPf} in ≥ ${L.wfMinPassPct}% of ${L.wfWindows} windows`, wf.length ? wf.map((x) => fmt(x)).join(' ') : '—', fmt(wfPass, true), wfPass == null ? null : wf.length >= Math.min(4, L.wfWindows) && wfPass >= L.wfMinPassPct);
    const st = rep?.stress;
    add('Uptrend stress window', `${L.stressStart}..${L.stressEnd}: PF ≥ ${L.stressMinPf}, DD ≤ ${L.stressMaxDd}%`, st ? `PF ${fmt(st.pf)} · DD ${fmt(st.dd, true)}` : '—', '', st?.pf == null ? null : st.pf >= L.stressMinPf && (st.dd == null || Math.abs(st.dd) <= L.stressMaxDd));
    const cx = L.crossMarkets.map((m) => [m, rep?.cross[m.toUpperCase()] ?? null] as const);
    add('Cross-market', `PF ≥ ${L.crossMinPf} on at least one of ${L.crossMarkets.join(', ')}`, cx.map(([m, v]) => `${m.replace(/USDT.*$/, '')} ${fmt(v)}`).join(' · '), '', cx.every(([, v]) => v == null) ? null : cx.some(([, v]) => (v ?? 0) >= L.crossMinPf));
    add('Parameter stability', `±${L.paramShiftPct}%: PF ≥ ${L.paramMinPf} throughout`, fmt(rep?.paramMinPf ?? null), '', rep?.paramMinPf == null ? null : rep.paramMinPf >= L.paramMinPf);
    add('Realistic fills', 'stop + slippage, funding over 8 h', rep?.funding == null ? '—' : rep.funding ? 'funding charged' : 'no funding', '', rep?.funding == null ? null : rep.funding);

    // --- fit with the lineup
    const ov = overlap(trades, ctx.lineup, ctx.barMs, 3);
    const worst = ov.filter((o) => o.pct > L.maxOverlapPct && !(o.score != null && ctx.score > o.score));
    add('Overlap with lineup', `≤ ${L.maxOverlapPct}% of entries within ±3 bars`, ctx.lineup.length ? ov.map((o) => `${o.name} ${fmt(o.pct, true)}`).join(' · ') : 'no lineup', '', !ctx.lineup.length || !has ? null : !worst.length);
    const excluded = L.excludeFamilies.includes(family);
    const dup = L.onePerFamily && ctx.familiesFound.includes(family);
    add('Design family', `not ${L.excludeFamilies.join(', ') || '—'}; one per batch`, family, dup ? 'already found this batch' : '', !excluded && !dup);

    // --- attempt count
    const kept = trades.filter((t) => keptSides.includes(t.dir) || !sides);
    const deflated = deflate(kept.map((t) => t.pnl), ctx.trials);
    add('Deflated for attempts', `${ctx.trials} variants tried`, `DSR ${fmt(deflated.dsr)} · PF ${fmt(deflated.deflatedPf)}`, '', null);

    const net = criteria.find((c) => /net profit/i.test(c.name));
    const days = (w: [number, number] | null | undefined) => (w ? (w[1] - w[0]) / 864e5 : 0);
    const ann = { is: rep?.windows.is ? annualised(num(net?.is) ?? 0, days(rep.windows.is)) : null, oos: rep?.windows.oos ? annualised(num(net?.oos) ?? 0, days(rep.windows.oos)) : null };
    const topTrades = [...trades].sort((a, b) => b.pnl - a.pnl).slice(0, 5);
    return { checks, family, sides, deflated, annualised: ann, overlap: ov, topTrades, boundary: bt };
}
