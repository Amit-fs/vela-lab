import type { Metrics, SideStats, Trade } from './types';

export interface MetricsInput {
    trades: Trade[];
    equity: Float64Array;
    equityWorst: Float64Array;
    position: Float64Array;
    buyHold: Float64Array;
    times: Float64Array;
    startBar: number;
    endBar: number;
    initialCapital: number;
    commissionPaid: number;
    maxContracts: number;
    riskFreeRate: number;
}

const YEAR = 365.25 * 24 * 3600 * 1000;

export function sideStats(trades: Trade[], initialCapital: number): SideStats {
    const closed = trades.filter((t) => !t.open);
    const wins = closed.filter((t) => t.pnl > 0);
    const losses = closed.filter((t) => t.pnl < 0);
    const sum = (a: Trade[], f: (t: Trade) => number) => a.reduce((s, t) => s + f(t), 0);
    const grossProfit = sum(wins, (t) => t.pnl);
    const grossLoss = -sum(losses, (t) => t.pnl);
    const net = grossProfit - grossLoss;
    let cw = 0;
    let cl = 0;
    let mcw = 0;
    let mcl = 0;
    for (const t of closed) {
        if (t.pnl > 0) {
            cw++;
            cl = 0;
        } else if (t.pnl < 0) {
            cl++;
            cw = 0;
        } else {
            cw = 0;
            cl = 0;
        }
        mcw = Math.max(mcw, cw);
        mcl = Math.max(mcl, cl);
    }
    const avg = (a: Trade[], f: (t: Trade) => number) => (a.length ? sum(a, f) / a.length : 0);
    const avgWin = avg(wins, (t) => t.pnl);
    const avgLoss = -avg(losses, (t) => t.pnl);
    const pWin = closed.length ? wins.length / closed.length : 0;
    return {
        netProfit: net,
        netProfitPct: (net / initialCapital) * 100,
        grossProfit,
        grossLoss,
        profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
        commissionPaid: sum(trades, (t) => t.commission),
        totalTrades: closed.length,
        winners: wins.length,
        losers: losses.length,
        even: closed.length - wins.length - losses.length,
        percentProfitable: pWin * 100,
        avgTrade: avg(closed, (t) => t.pnl),
        avgTradePct: avg(closed, (t) => t.pnlPct),
        avgWin,
        avgWinPct: avg(wins, (t) => t.pnlPct),
        avgLoss,
        avgLossPct: -avg(losses, (t) => t.pnlPct),
        ratioAvgWinLoss: avgLoss > 0 ? avgWin / avgLoss : 0,
        largestWin: wins.length ? Math.max(...wins.map((t) => t.pnl)) : 0,
        largestWinPct: wins.length ? Math.max(...wins.map((t) => t.pnlPct)) : 0,
        largestLoss: losses.length ? -Math.min(...losses.map((t) => t.pnl)) : 0,
        largestLossPct: losses.length ? -Math.min(...losses.map((t) => t.pnlPct)) : 0,
        avgBars: avg(closed, (t) => t.bars),
        avgBarsWin: avg(wins, (t) => t.bars),
        avgBarsLoss: avg(losses, (t) => t.bars),
        maxConsecWins: mcw,
        maxConsecLosses: mcl,
        expectancy: pWin * avgWin - (1 - pWin) * avgLoss,
    };
}

/** Monthly returns of the equity curve (calendar months, UTC). */
export function periodReturns(equity: Float64Array, times: Float64Array, start: number, end: number): number[] {
    const out: number[] = [];
    let prevEq = NaN;
    let curKey = -1;
    let lastEq = NaN;
    for (let i = start; i <= end; i++) {
        const e = equity[i];
        if (Number.isNaN(e)) continue;
        const dt = new Date(times[i]);
        const key = dt.getUTCFullYear() * 12 + dt.getUTCMonth();
        if (curKey === -1) {
            curKey = key;
            prevEq = e;
        } else if (key !== curKey) {
            out.push(prevEq > 0 ? lastEq / prevEq - 1 : 0);
            prevEq = lastEq;
            curKey = key;
        }
        lastEq = e;
    }
    if (curKey !== -1 && !Number.isNaN(lastEq)) out.push(prevEq > 0 ? lastEq / prevEq - 1 : 0);
    return out;
}

export function computeMetrics(m: MetricsInput): Metrics {
    const { trades, equity, equityWorst, times, startBar, endBar, initialCapital } = m;
    const all = sideStats(trades, initialCapital);
    const long = sideStats(
        trades.filter((t) => t.side === 'long'),
        initialCapital,
    );
    const short = sideStats(
        trades.filter((t) => t.side === 'short'),
        initialCapital,
    );

    let peak = initialCapital;
    let trough = initialCapital;
    let maxDD = 0;
    let maxDDPct = 0;
    let maxRU = 0;
    let maxRUPct = 0;
    let inMarket = 0;
    let count = 0;
    const rets: number[] = [];
    let prev = NaN;
    for (let i = startBar; i <= endBar; i++) {
        const e = equity[i];
        if (Number.isNaN(e)) continue;
        count++;
        if (m.position[i] !== 0) inMarket++;
        const w = Math.min(e, equityWorst[i]);
        if (peak - w > maxDD) maxDD = peak - w;
        if (peak > 0 && (peak - w) / peak > maxDDPct) maxDDPct = (peak - w) / peak;
        if (e - trough > maxRU) maxRU = e - trough;
        if (trough > 0 && (e - trough) / trough > maxRUPct) maxRUPct = (e - trough) / trough;
        peak = Math.max(peak, e);
        trough = Math.min(trough, w);
        if (!Number.isNaN(prev) && prev > 0) rets.push(e / prev - 1);
        prev = e;
    }

    const finalEquity = Number.isNaN(equity[endBar]) ? initialCapital : equity[endBar];
    const openTrades = trades.filter((t) => t.open);
    const openPnl = openTrades.reduce((s, t) => s + t.pnl, 0);
    const t0 = times[startBar] ?? 0;
    const t1 = times[endBar] ?? 0;
    const years = (t1 - t0) / YEAR;
    const cagr = years > 0.05 && finalEquity > 0 ? (Math.pow(finalEquity / initialCapital, 1 / years) - 1) * 100 : 0;

    // Sharpe / Sortino on monthly returns (TradingView convention, not annualised).
    const monthly = periodReturns(equity, times, startBar, endBar);
    const rf = m.riskFreeRate / 100 / 12;
    const mean = monthly.length ? monthly.reduce((s, r) => s + r, 0) / monthly.length : 0;
    const sd = monthly.length > 1 ? Math.sqrt(monthly.reduce((s, r) => s + (r - mean) ** 2, 0) / monthly.length) : 0;
    const dsd = monthly.length > 1 ? Math.sqrt(monthly.reduce((s, r) => s + Math.min(0, r - rf) ** 2, 0) / monthly.length) : 0;
    const sharpe = sd > 0 ? (mean - rf) / sd : 0;
    const sortino = dsd > 0 ? (mean - rf) / dsd : 0;

    // Annualised per-bar volatility.
    const barMs = count > 1 ? (t1 - t0) / (count - 1) : 0;
    const rm = rets.length ? rets.reduce((s, r) => s + r, 0) / rets.length : 0;
    const rsd = rets.length > 1 ? Math.sqrt(rets.reduce((s, r) => s + (r - rm) ** 2, 0) / rets.length) : 0;
    const volatilityPct = barMs > 0 ? rsd * Math.sqrt(YEAR / barMs) * 100 : 0;

    const bhEnd = m.buyHold[endBar];
    const buyHoldPnl = Number.isNaN(bhEnd) ? 0 : bhEnd - initialCapital;
    const net = finalEquity - initialCapital;
    return {
        all,
        long,
        short,
        initialCapital,
        finalEquity,
        openPnl,
        openTrades: openTrades.length,
        maxDrawdown: maxDD,
        maxDrawdownPct: maxDDPct * 100,
        maxRunup: maxRU,
        maxRunupPct: maxRUPct * 100,
        buyHoldPnl,
        buyHoldPct: (buyHoldPnl / initialCapital) * 100,
        outperformance: all.netProfit - buyHoldPnl,
        sharpe,
        sortino,
        cagr,
        calmar: maxDDPct > 0 ? cagr / (maxDDPct * 100) : 0,
        recoveryFactor: maxDD > 0 ? net / maxDD : 0,
        maxContractsHeld: m.maxContracts,
        exposurePct: count ? (inMarket / count) * 100 : 0,
        volatilityPct,
        startTime: t0,
        endTime: t1,
        bars: count,
    };
}
