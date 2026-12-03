import type { BacktestSettings, Columns, ParamSpec, Params, Side } from './types';
import * as ta from './ta';

export interface EntryOpts {
    qty?: number;
    limit?: number;
    stop?: number;
    comment?: string;
}

export interface ExitOpts {
    /** Absolute stop / limit prices. */
    stop?: number;
    limit?: number;
    /** Distances from each trade's entry price, in ticks (Pine `loss` / `profit`). */
    loss?: number;
    profit?: number;
    /** Distances from each trade's entry price, in percent. */
    lossPct?: number;
    profitPct?: number;
    /** Trailing stop: activates after `trailActivationPct` profit (0 = at once), trails by `trailOffsetPct`. */
    trailOffsetPct?: number;
    trailActivationPct?: number;
    /** Part of each matched trade to close (default 100). */
    qtyPercent?: number;
    comment?: string;
}

export interface PositionView {
    /** Signed size: + long, - short, 0 flat. */
    size: number;
    avgPrice: number;
    side: Side | null;
    openTrades: number;
    /** Bars since the oldest open trade entered (-1 when flat). */
    barsInTrade: number;
    openPnl: number;
}

export interface PlotOpts {
    color?: string;
    overlay?: boolean;
    style?: 'line' | 'histogram' | 'area' | 'step';
}

/** What a strategy's `onBar` sees. Order calls are queued and processed by the broker. */
export interface StrategyContext {
    /** Current bar index (bar close). */
    i: number;
    d: Columns;
    p: Params;
    settings: Readonly<BacktestSettings>;
    position: PositionView;
    equity: number;
    /** Indicator library with per-run memoisation, e.g. `ctx.ta.ema(ctx.d.close, 20)`. */
    ta: TaCache;
    entry(id: string, side: Side, opts?: EntryOpts): void;
    exit(id: string, fromEntry?: string, opts?: ExitOpts): void;
    close(entryId: string, comment?: string): void;
    closeAll(comment?: string): void;
    cancel(orderId: string): void;
    cancelAll(): void;
    plot(name: string, value: number, opts?: PlotOpts): void;
    crossover(a: ArrayLike<number>, b: ArrayLike<number> | number): boolean;
    crossunder(a: ArrayLike<number>, b: ArrayLike<number> | number): boolean;
    /** Per-run scratch storage the strategy may mutate freely. */
    state: Record<string, unknown>;
}

export interface StrategyDef {
    id: string;
    name: string;
    description?: string;
    /** Draw the strategy's plots on the price pane (default true). */
    overlay?: boolean;
    params: ParamSpec[];
    /** Settings this strategy prefers (merged over the user's base settings). */
    settings?: Partial<BacktestSettings>;
    onBar(ctx: StrategyContext): void;
}

export function defaultParams(def: StrategyDef): Params {
    return Object.fromEntries(def.params.map((p) => [p.key, p.default]));
}

/** Memoised wrapper around `ta.*` — identical calls within one run compute once. */
export class TaCache {
    private cache = new Map<string, unknown>();
    private ids = new WeakMap<object, number>();
    private nextId = 1;
    constructor(private readonly d: Columns) {}

    private key(name: string, args: unknown[]): string {
        return (
            name +
            '|' +
            args
                .map((a) => {
                    if (a && typeof a === 'object') {
                        let id = this.ids.get(a as object);
                        if (!id) {
                            id = this.nextId++;
                            this.ids.set(a as object, id);
                        }
                        return '#' + id;
                    }
                    return String(a);
                })
                .join(',')
        );
    }
    private memo<T>(name: string, args: unknown[], f: () => T): T {
        const k = this.key(name, args);
        let v = this.cache.get(k) as T | undefined;
        if (v === undefined) {
            v = f();
            this.cache.set(k, v);
        }
        return v;
    }

    sma = (s: ta.Src, n: number) => this.memo('sma', [s, n], () => ta.sma(s, n));
    ema = (s: ta.Src, n: number) => this.memo('ema', [s, n], () => ta.ema(s, n));
    rma = (s: ta.Src, n: number) => this.memo('rma', [s, n], () => ta.rma(s, n));
    wma = (s: ta.Src, n: number) => this.memo('wma', [s, n], () => ta.wma(s, n));
    hma = (s: ta.Src, n: number) => this.memo('hma', [s, n], () => ta.hma(s, n));
    ma = (kind: string, s: ta.Src, n: number) => this.memo('ma', [kind, s, n], () => ta.ma(kind, s, n));
    stdev = (s: ta.Src, n: number) => this.memo('stdev', [s, n], () => ta.stdev(s, n));
    highest = (s: ta.Src, n: number) => this.memo('highest', [s, n], () => ta.highest(s, n));
    lowest = (s: ta.Src, n: number) => this.memo('lowest', [s, n], () => ta.lowest(s, n));
    rsi = (s: ta.Src, n: number) => this.memo('rsi', [s, n], () => ta.rsi(s, n));
    roc = (s: ta.Src, n: number) => this.memo('roc', [s, n], () => ta.roc(s, n));
    cci = (s: ta.Src, n: number) => this.memo('cci', [s, n], () => ta.cci(s, n));
    zscore = (s: ta.Src, n: number) => this.memo('zscore', [s, n], () => ta.zscore(s, n));
    atr = (n: number) => this.memo('atr', [n], () => ta.atr(this.d.high, this.d.low, this.d.close, n));
    bb = (s: ta.Src, n: number, mult: number) => this.memo('bb', [s, n, mult], () => ta.bb(s, n, mult));
    keltner = (n: number, mult: number) => this.memo('kc', [n, mult], () => ta.keltner(this.d.high, this.d.low, this.d.close, n, mult));
    macd = (s: ta.Src, f: number, sl: number, sig: number) => this.memo('macd', [s, f, sl, sig], () => ta.macd(s, f, sl, sig));
    stoch = (n: number) => this.memo('stoch', [n], () => ta.stoch(this.d.close, this.d.high, this.d.low, n));
    dmi = (di: number, adx: number) => this.memo('dmi', [di, adx], () => ta.dmi(this.d.high, this.d.low, this.d.close, di, adx));
    supertrend = (factor: number, n: number) => this.memo('st', [factor, n], () => ta.supertrend(this.d.high, this.d.low, this.d.close, factor, n));
    donchian = (n: number) => this.memo('dc', [n], () => ta.donchian(this.d.high, this.d.low, n));
    vwma = (s: ta.Src, n: number) => this.memo('vwma', [s, n], () => ta.vwma(s, this.d.volume, n));
    /** Any derived series: memoised by `key`. */
    custom = (key: string, f: () => Float64Array) => this.memo('custom', [key], f);
}
