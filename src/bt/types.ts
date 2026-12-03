// Core backtest vocabulary. Pure data — shared by the browser app, the Web Worker and the Node search daemon.

export interface Bar {
    time: number; // bar open time, epoch ms
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

/** Column view of the bars — what indicators and strategies read. */
export interface Columns {
    time: Float64Array;
    open: Float64Array;
    high: Float64Array;
    low: Float64Array;
    close: Float64Array;
    volume: Float64Array;
    length: number;
}

export type Side = 'long' | 'short';
export type SizeType = 'fixed' | 'cash' | 'percent';
export type CommissionType = 'percent' | 'per_contract' | 'per_order';

export interface BacktestSettings {
    initialCapital: number;
    /** How an order without an explicit qty is sized. `percent` = % of current equity (>100 = leverage). */
    orderSize: { type: SizeType; value: number };
    /** Max number of same-direction entries stacked into one position. */
    pyramiding: number;
    commission: { type: CommissionType; value: number };
    /** Adverse slippage applied to market and stop fills, in ticks. */
    slippageTicks: number;
    mintick: number;
    /** Fill market orders on the signal bar's close instead of the next bar's open. */
    processOrdersOnClose: boolean;
    /** Limit orders need price to trade THROUGH the limit by this many ticks (0 = touch fills). */
    limitVerifyTicks: number;
    /** Worst-case intrabar path (adverse extreme first) and trailing stops that only ratchet
     *  on completed bars. Kills the classic "trailing stop on big candles" backtest artifact. */
    conservativeFills: boolean;
    /** Which side the strategy may trade; signals for the other side are ignored (or only close). */
    direction: 'both' | 'long' | 'short';
    /** Inclusive backtest window (epoch ms). Bars outside still warm indicators up. */
    dateFrom?: number;
    dateTo?: number;
    /** Annual risk-free rate (%), for Sharpe/Sortino. */
    riskFreeRate: number;
    /** Global risk overlay applied to every trade (percent of entry price). 0/undefined = off. */
    risk: {
        stopLossPct?: number;
        takeProfitPct?: number;
        trailingStopPct?: number;
        /** Close any trade open longer than this many bars. */
        maxBarsInTrade?: number;
    };
}

export const DEFAULT_SETTINGS: BacktestSettings = {
    initialCapital: 10_000,
    orderSize: { type: 'percent', value: 100 },
    pyramiding: 1,
    commission: { type: 'percent', value: 0.05 },
    slippageTicks: 0,
    mintick: 0.01,
    processOrdersOnClose: false,
    limitVerifyTicks: 0,
    conservativeFills: false,
    direction: 'both',
    riskFreeRate: 2,
    risk: {},
};

export function mergeSettings(base: BacktestSettings, over?: Partial<BacktestSettings>): BacktestSettings {
    if (!over) return { ...base, risk: { ...base.risk } };
    return {
        ...base,
        ...over,
        orderSize: { ...base.orderSize, ...(over.orderSize ?? {}) },
        commission: { ...base.commission, ...(over.commission ?? {}) },
        risk: { ...base.risk, ...(over.risk ?? {}) },
    };
}

export type ParamValue = number | boolean | string;
export type Params = Record<string, ParamValue>;

export interface ParamSpec {
    key: string;
    title?: string;
    type: 'int' | 'float' | 'bool' | 'enum';
    default: ParamValue;
    min?: number;
    max?: number;
    step?: number;
    options?: readonly string[];
    /** Excluded from optimisation (e.g. a cosmetic or source choice). */
    fixed?: boolean;
}

export interface Fill {
    time: number;
    bar: number;
    price: number;
    qty: number; // magnitude
    side: 'buy' | 'sell';
    kind: 'entry' | 'exit';
    orderId: string;
    tradeId: string;
    comment?: string;
}

export interface Trade {
    id: string;
    entryId: string;
    side: Side;
    qty: number;
    entryTime: number;
    entryBar: number;
    entryPrice: number;
    entryComment?: string;
    exitId?: string;
    exitTime?: number;
    exitBar?: number;
    exitPrice?: number;
    exitComment?: string;
    open: boolean;
    /** Net of all commissions; for an open trade, mark-to-market at the last close. */
    pnl: number;
    pnlPct: number;
    commission: number;
    /** Max adverse / favorable excursion, account currency, positive magnitudes. */
    maxDrawdown: number;
    maxRunup: number;
    bars: number;
    /** Cumulative realized net profit after this trade closed. */
    cumPnl?: number;
}

export interface SideStats {
    netProfit: number;
    netProfitPct: number;
    grossProfit: number;
    grossLoss: number;
    profitFactor: number;
    commissionPaid: number;
    totalTrades: number;
    winners: number;
    losers: number;
    even: number;
    percentProfitable: number;
    avgTrade: number;
    avgTradePct: number;
    avgWin: number;
    avgWinPct: number;
    avgLoss: number;
    avgLossPct: number;
    ratioAvgWinLoss: number;
    largestWin: number;
    largestWinPct: number;
    largestLoss: number;
    largestLossPct: number;
    avgBars: number;
    avgBarsWin: number;
    avgBarsLoss: number;
    maxConsecWins: number;
    maxConsecLosses: number;
    expectancy: number;
}

export interface Metrics {
    all: SideStats;
    long: SideStats;
    short: SideStats;
    initialCapital: number;
    finalEquity: number;
    openPnl: number;
    openTrades: number;
    maxDrawdown: number;
    maxDrawdownPct: number;
    maxRunup: number;
    maxRunupPct: number;
    buyHoldPnl: number;
    buyHoldPct: number;
    outperformance: number;
    sharpe: number;
    sortino: number;
    cagr: number;
    calmar: number;
    recoveryFactor: number;
    maxContractsHeld: number;
    exposurePct: number;
    /** Annualised volatility of per-bar equity returns, %. */
    volatilityPct: number;
    startTime: number;
    endTime: number;
    bars: number;
}

export interface PlotOutput {
    name: string;
    values: Float64Array;
    color?: string;
    overlay: boolean;
    style?: 'line' | 'histogram' | 'area' | 'step';
}

export interface BacktestResult {
    strategyId: string;
    strategyName: string;
    params: Params;
    settings: BacktestSettings;
    trades: Trade[];
    fills: Fill[];
    /** Per bar (aligned with input bars). NaN before the backtest window. */
    equity: Float64Array;
    drawdown: Float64Array;
    buyHold: Float64Array;
    position: Float64Array;
    times: Float64Array;
    metrics: Metrics;
    plots: PlotOutput[];
    warnings: string[];
    /** First / last bar inside the backtest window. */
    startBar: number;
    endBar: number;
    halted?: string;
}
